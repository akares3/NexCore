import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  enqueueOutboxEvent,
  processPendingOutboxEvents,
  type OutboxEventHandler,
  type OutboxEventInput,
} from './outbox-recovery.js';

export type CrashPoint = 'before-commit' | 'after-commit-before-outbox' | 'none';

export class CrashInjectionError extends Error {
  public readonly crashPoint: CrashPoint;

  constructor(crashPoint: CrashPoint, message: string) {
    super(message);
    this.name = 'CrashInjectionError';
    this.crashPoint = crashPoint;
  }
}

export interface ActionTransactionContext {
  db: DatabaseSync;
  dryRun: boolean;
  actorType: 'user' | 'ai_agent' | 'system';
  actorId: string | null;
  deviceId: string | null;
  idempotencyKey: string;
}

export interface ActionDefinition<TInput, TOutput> {
  name: string;
  module: 'core' | 'inventory' | 'accounting' | 'pos' | 'kds';
  permissionCode: string;
  description: string;
  supportsIdempotency: boolean;
  supportsDryRun: boolean;
  entityType: string;
  validate: (rawInput: unknown) => TInput;
  getEntityId?: (input: TInput, output: TOutput) => string;
  buildOutboxEvent?: (input: TInput, output: TOutput) => OutboxEventInput | null;
  handler: (ctx: ActionTransactionContext, input: TInput) => TOutput;
}

export interface ActionExecutionOptions {
  db: DatabaseSync;
  actorType?: 'user' | 'ai_agent' | 'system';
  actorId?: string | null;
  deviceId?: string | null;
  idempotencyKey?: string;
  dryRun?: boolean;
  reason?: string | null;
  crashAt?: CrashPoint;
  outboxHandlers?: Record<string, OutboxEventHandler>;
}

export interface ActionExecutionResult<TOutput> {
  ok: true;
  action: string;
  dryRun: boolean;
  deduplicated: boolean;
  auditId: string | null;
  outboxEventId: string | null;
  data: TOutput;
}

export interface RegisteredActionMetadata {
  name: string;
  module: string;
  permission_code: string;
  description: string;
  supportsIdempotency: boolean;
  supportsDryRun: boolean;
}

type AnyActionExecutor = (
  rawInput: unknown,
  options: ActionExecutionOptions,
) => ActionExecutionResult<unknown>;

interface RegistryEntry {
  metadata: RegisteredActionMetadata;
  execute: AnyActionExecutor;
}

const actionRegistry = new Map<string, RegistryEntry>();

export function resolveCrashPointFromEnv(): CrashPoint {
  const raw = process.env['NEXCORE_CRASH_AT'];
  if (raw === 'before-commit' || raw === 'after-commit-before-outbox') {
    return raw;
  }
  return 'none';
}

export interface DefinedAction<TInput, TOutput> {
  readonly definition: ActionDefinition<TInput, TOutput>;
  execute: (rawInput: unknown, options: ActionExecutionOptions) => ActionExecutionResult<TOutput>;
}

/**
 * Defines and registers a NexCore action with validation, dry-run support,
 * idempotency deduplication, atomic audit_logs + event_outbox persistence,
 * and deterministic crash injection hooks.
 */
export function defineAction<TInput, TOutput>(
  definition: ActionDefinition<TInput, TOutput>,
): DefinedAction<TInput, TOutput> {
  const execute = (
    rawInput: unknown,
    options: ActionExecutionOptions,
  ): ActionExecutionResult<TOutput> => {
    const validatedInput = definition.validate(rawInput);
    const dryRun = options.dryRun ?? false;
    const actorType = options.actorType ?? 'system';
    const actorId = options.actorId ?? null;
    const deviceId = options.deviceId ?? null;
    const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
    const crashAt = options.crashAt ?? resolveCrashPointFromEnv();

    if (dryRun) {
      if (!definition.supportsDryRun) {
        throw new Error(`Action ${definition.name} does not support --dry-run`);
      }
      options.db.exec('BEGIN IMMEDIATE;');
      try {
        const data = definition.handler(
          {
            db: options.db,
            dryRun: true,
            actorType,
            actorId,
            deviceId,
            idempotencyKey,
          },
          validatedInput,
        );
        options.db.exec('ROLLBACK;');
        return {
          ok: true,
          action: definition.name,
          dryRun: true,
          deduplicated: false,
          auditId: null,
          outboxEventId: null,
          data,
        };
      } catch (err) {
        options.db.exec('ROLLBACK;');
        throw err;
      }
    }

    let outboxEventId: string | null = null;
    let auditId: string;
    let deduplicated = false;
    let outputData: TOutput;

    options.db.exec('BEGIN IMMEDIATE;');
    try {
      const existingAudit = definition.supportsIdempotency
        ? (options.db
            .prepare(
              `SELECT id, entity_id, after_json
               FROM audit_logs
               WHERE action_name = ?
                 AND idempotency_key = ?
                 AND deduplicated_of_audit_id IS NULL
               ORDER BY rowid ASC
               LIMIT 1`,
            )
            .get(definition.name, idempotencyKey) as
            | { id: string; entity_id: string; after_json: string | null }
            | undefined)
        : undefined;

      const timestamp = new Date().toISOString();
      auditId = `aud_${crypto.randomUUID()}`;

      if (existingAudit && existingAudit.after_json !== null) {
        deduplicated = true;
        outputData = JSON.parse(existingAudit.after_json) as TOutput;
        options.db
          .prepare(
            `INSERT INTO audit_logs (
              id, timestamp, actor_type, actor_id, device_id,
              action_name, entity_type, entity_id,
              before_json, after_json, reason, idempotency_key, deduplicated_of_audit_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
          )
          .run(
            auditId,
            timestamp,
            actorType,
            actorId,
            deviceId,
            definition.name,
            definition.entityType,
            existingAudit.entity_id,
            existingAudit.after_json,
            options.reason ?? null,
            idempotencyKey,
            existingAudit.id,
          );
      } else {
        outputData = definition.handler(
          {
            db: options.db,
            dryRun: false,
            actorType,
            actorId,
            deviceId,
            idempotencyKey,
          },
          validatedInput,
        );

        const entityId = definition.getEntityId
          ? definition.getEntityId(validatedInput, outputData)
          : idempotencyKey;

        const outboxSpec = definition.buildOutboxEvent
          ? definition.buildOutboxEvent(validatedInput, outputData)
          : null;

        if (outboxSpec) {
          outboxEventId = enqueueOutboxEvent(options.db, outboxSpec);
        }

        options.db
          .prepare(
            `INSERT INTO audit_logs (
              id, timestamp, actor_type, actor_id, device_id,
              action_name, entity_type, entity_id,
              before_json, after_json, reason, idempotency_key, deduplicated_of_audit_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL)`,
          )
          .run(
            auditId,
            timestamp,
            actorType,
            actorId,
            deviceId,
            definition.name,
            definition.entityType,
            entityId,
            JSON.stringify(outputData),
            options.reason ?? null,
            idempotencyKey,
          );

        if (crashAt === 'before-commit') {
          throw new CrashInjectionError(
            'before-commit',
            `Injected crash before COMMIT for action ${definition.name}`,
          );
        }
      }

      options.db.exec('COMMIT;');
    } catch (err) {
      options.db.exec('ROLLBACK;');
      throw err;
    }

    if (!deduplicated && outboxEventId !== null) {
      if (crashAt === 'after-commit-before-outbox') {
        throw new CrashInjectionError(
          'after-commit-before-outbox',
          `Injected crash after COMMIT and before outbox processing for action ${definition.name}`,
        );
      }
      processPendingOutboxEvents(options.db, options.outboxHandlers);
    }

    return {
      ok: true,
      action: definition.name,
      dryRun: false,
      deduplicated,
      auditId,
      outboxEventId,
      data: outputData,
    };
  };

  actionRegistry.set(definition.name, {
    metadata: {
      name: definition.name,
      module: definition.module,
      permission_code: definition.permissionCode,
      description: definition.description,
      supportsIdempotency: definition.supportsIdempotency,
      supportsDryRun: definition.supportsDryRun,
    },
    execute: (rawInput, options) => execute(rawInput, options),
  });

  return {
    definition,
    execute,
  };
}

export function listRegisteredActions(): RegisteredActionMetadata[] {
  return Array.from(actionRegistry.values()).map((entry) => entry.metadata);
}

export function executeRegisteredAction(
  actionName: string,
  rawInput: unknown,
  options: ActionExecutionOptions,
): ActionExecutionResult<unknown> {
  const entry = actionRegistry.get(actionName);
  if (!entry) {
    throw new Error(`Unknown action: ${actionName}`);
  }
  return entry.execute(rawInput, options);
}
