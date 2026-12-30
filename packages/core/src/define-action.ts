import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isV26SchemaApplied } from '@nexcore/database';
import { assertBranchExists } from './branch-resolver.js';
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
  subjectUserId?: string | null;
  deviceId: string | null;
  branchId?: string | null;
  idempotencyKey: string;
  overrideByUserId: string | null;
}

export interface ActionDefinition<TInput, TOutput> {
  name: string;
  module:
    | 'core'
    | 'inventory'
    | 'accounting'
    | 'pos'
    | 'kds'
    | 'crm'
    | 'custody'
    | 'pulse'
    | 'pilot'
    | 'reports';
  permissionCode: string;
  additionalPermissionCodes?: readonly string[];
  description: string;
  inputSchema?: Record<string, unknown>;
  supportsIdempotency: boolean;
  supportsDryRun: boolean;
  isWrite?: boolean;
  useTransaction?: boolean;
  entityType: string;
  validate: (rawInput: unknown) => TInput;
  getEntityId?: (input: TInput, output: TOutput) => string;
  buildOutboxEvent?: (input: TInput, output: TOutput) => OutboxEventInput | null;
  handler: (ctx: ActionTransactionContext, input: TInput) => TOutput;
}

export interface ActionPluginGuardContext {
  db: DatabaseSync;
  actionName: string;
  module: string;
  rawInput: unknown;
  branchId?: string | null;
  mode: 'strict' | 'explicit_only';
}

export type ActionPluginGuardFn = (ctx: ActionPluginGuardContext) => void;
export type ActionVisibilityFilterFn = (
  db: DatabaseSync,
  actionName: string,
  branchId: string,
) => boolean;

let registeredActionPluginGuard: ActionPluginGuardFn | null = null;
let registeredActionVisibilityFilter: ActionVisibilityFilterFn | null = null;

export function registerActionPluginGuard(guard: ActionPluginGuardFn | null): void {
  registeredActionPluginGuard = guard;
}

export function assertActionPluginEntitlement(ctx: ActionPluginGuardContext): void {
  if (registeredActionPluginGuard) {
    registeredActionPluginGuard(ctx);
  }
}

export function registerActionVisibilityFilter(filter: ActionVisibilityFilterFn | null): void {
  registeredActionVisibilityFilter = filter;
}

export function isActionVisibleForBranch(
  db: DatabaseSync,
  actionName: string,
  branchId: string | null | undefined,
): boolean {
  if (!registeredActionVisibilityFilter || !branchId) {
    return true;
  }
  return registeredActionVisibilityFilter(db, actionName, branchId);
}

export interface ActionExecutionOptions {
  db: DatabaseSync;
  actorType?: 'user' | 'ai_agent' | 'system';
  actorId?: string | null;
  subjectUserId?: string | null;
  deviceId?: string | null;
  idempotencyKey?: string;
  dryRun?: boolean;
  reason?: string | null;
  overrideByUserId?: string | null;
  crashAt?: CrashPoint;
  outboxHandlers?: Record<string, OutboxEventHandler>;
  enforcePluginEntitlements?: boolean | 'explicit_only';
  branchId?: string | null;
  onBeforeDryRunRollback?: (ctx: ActionTransactionContext, output: unknown) => void;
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
  inputSchema?: Record<string, unknown>;
  supportsIdempotency: boolean;
  supportsDryRun: boolean;
  isWrite: boolean;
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

function resolveSubjectUserIdFromMcpActor(
  db: DatabaseSync,
  actorId: string | null,
): string | null {
  if (!actorId || !actorId.startsWith('mcp_token:')) {
    return null;
  }
  const tokenId = actorId.slice('mcp_token:'.length);
  if (!tokenId || tokenId === 'static' || tokenId === 'local_stdio') {
    return null;
  }
  const metaRow = db
    .prepare('SELECT value_json FROM settings WHERE key = ? LIMIT 1')
    .get(`mcp_token_meta:${tokenId}`) as { value_json: string } | undefined;
  if (!metaRow) {
    return null;
  }
  try {
    const parsed = JSON.parse(metaRow.value_json) as { subject_user_id?: unknown };
    return typeof parsed.subject_user_id === 'string' && parsed.subject_user_id.trim().length > 0
      ? parsed.subject_user_id.trim()
      : null;
  } catch {
    return null;
  }
}

function enforceRbacPolicy(
  db: DatabaseSync,
  actorType: 'user' | 'ai_agent' | 'system',
  actorId: string | null,
  subjectUserId: string | null,
  permissionCode: string,
  additionalPermissionCodes: readonly string[] | undefined,
  isWrite: boolean,
  dryRun: boolean,
  overrideByUserId: string | null,
): void {
  const acceptedPermissions = additionalPermissionCodes?.length
    ? Array.from(new Set([permissionCode, ...additionalPermissionCodes]))
    : [permissionCode];
  const placeholders = acceptedPermissions.map(() => '?').join(', ');

  if (actorType === 'ai_agent') {
    if (isWrite && !dryRun) {
      throw new Error('RBAC_DENIED: ai_agent role is strictly read-only');
    }
    const perm = db
      .prepare(
        `SELECT 1 AS allowed FROM role_permissions WHERE role_id = ? AND permission_code IN (${placeholders}) LIMIT 1`,
      )
      .get('role_ai_agent', ...acceptedPermissions) as { allowed: number } | undefined;
    if (!perm) {
      throw new Error(`RBAC_DENIED: ai_agent lacks permission ${permissionCode}`);
    }
    const effectiveSubjectId = subjectUserId ?? resolveSubjectUserIdFromMcpActor(db, actorId);
    if (effectiveSubjectId) {
      const subjectRow = db
        .prepare(
          `SELECT u.id, u.role_id, u.is_active, r.code AS role_code
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ?`,
        )
        .get(effectiveSubjectId) as
        | { id: string; role_id: string; is_active: number; role_code: string }
        | undefined;
      if (!subjectRow || subjectRow.is_active !== 1) {
        throw new Error(`RBAC_DENIED: subject user ${effectiveSubjectId} not found or inactive`);
      }
      const subjectPerm = db
        .prepare(
          `SELECT 1 AS allowed FROM role_permissions WHERE role_id = ? AND permission_code IN (${placeholders}) LIMIT 1`,
        )
        .get(subjectRow.role_id, ...acceptedPermissions) as { allowed: number } | undefined;
      if (!subjectPerm) {
        throw new Error(
          `RBAC_DENIED: subject role ${subjectRow.role_code} lacks permission ${permissionCode}`,
        );
      }
    }
    return;
  }

  if (actorType === 'user' && actorId) {
    const userRow = db
      .prepare(
        `SELECT u.id, u.role_id, u.is_active, r.code AS role_code
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ?`,
      )
      .get(actorId) as
      | { id: string; role_id: string; is_active: number; role_code: string }
      | undefined;

    if (!userRow || userRow.is_active !== 1) {
      throw new Error(`RBAC_DENIED: user ${actorId} not found or inactive`);
    }

    if (userRow.role_code === 'ai_agent' && isWrite && !dryRun) {
      throw new Error('RBAC_DENIED: ai_agent role is strictly read-only');
    }

    const directPerm = db
      .prepare(
        `SELECT 1 AS allowed FROM role_permissions WHERE role_id = ? AND permission_code IN (${placeholders}) LIMIT 1`,
      )
      .get(userRow.role_id, ...acceptedPermissions) as { allowed: number } | undefined;

    let delegatedPerm: { allowed: number } | undefined;
    if (!directPerm && isV26SchemaApplied(db)) {
      delegatedPerm = db
        .prepare(
          `SELECT 1 AS allowed
           FROM user_delegated_permissions
           WHERE user_id = ?
             AND permission_code IN (${placeholders})
             AND revoked_at IS NULL
           LIMIT 1`,
        )
        .get(userRow.id, ...acceptedPermissions) as { allowed: number } | undefined;
    }

    if (!directPerm && !delegatedPerm) {
      if (overrideByUserId) {
        const overrideRow = db
          .prepare(
            `SELECT u.id
             FROM users u
             JOIN role_permissions rp ON rp.role_id = u.role_id
             WHERE u.id = ? AND u.is_active = 1 AND rp.permission_code = 'core.rbac.override'`,
          )
          .get(overrideByUserId) as { id: string } | undefined;
        if (overrideRow) {
          return;
        }
      }
      throw new Error(`RBAC_DENIED: role ${userRow.role_code} lacks permission ${permissionCode}`);
    }
  }
}

export const PHASE13_DELEGATABLE_CAPABILITIES = [
  'erp.document.cancel',
  'erp.document.amend',
  'erp.credit.sale',
  'erp.payment.entry',
  'erp.coa.manage',
  'erp.fiscal.manage',
  'erp.period.reopen',
  'nexpilot.proposal.approve',
  'erp.opening.balance',
  'erp.owner.financing',
] as const;

export type Phase13DelegatableCapability = (typeof PHASE13_DELEGATABLE_CAPABILITIES)[number];

/**
 * Returns true if the given active user holds an unrevoked Owner delegation
 * for `capabilityCode` in `user_delegated_permissions`.
 */
export function hasDelegatedCapability(
  db: DatabaseSync,
  userId: string,
  capabilityCode: Phase13DelegatableCapability,
): boolean {
  if (!userId || !isV26SchemaApplied(db)) {
    return false;
  }
  const delegated = db
    .prepare(
      `SELECT 1 AS allowed
       FROM user_delegated_permissions
       WHERE user_id = ? AND permission_code = ? AND revoked_at IS NULL
       LIMIT 1`,
    )
    .get(userId, capabilityCode) as { allowed: number } | undefined;
  return Boolean(delegated);
}

/**
 * Enforces Founder's Owner-First Delegation policy:
 * - `system` and active `owner` users are always allowed.
 * - `ai_agent` is always denied for sensitive write capabilities.
 * - Any other active user is denied by default unless the Owner explicitly granted `capabilityCode`
 *   in `user_delegated_permissions` (with `revoked_at IS NULL`).
 */
export function assertOwnerOrDelegatedCapability(
  ctx: ActionTransactionContext,
  capabilityCode: Phase13DelegatableCapability,
  actionName: string,
): void {
  if (ctx.actorType === 'system') {
    return;
  }
  if (ctx.actorType === 'ai_agent') {
    throw new Error(`RBAC_DENIED: ai_agent is not permitted to execute ${actionName} (${capabilityCode})`);
  }
  if (!ctx.actorId) {
    throw new Error(`RBAC_DENIED: authenticated user required for ${actionName} (${capabilityCode})`);
  }
  const userRow = ctx.db
    .prepare(
      `SELECT u.id, u.is_active, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(ctx.actorId) as { id: string; is_active: number; role_code: string } | undefined;

  if (!userRow || userRow.is_active !== 1) {
    throw new Error(`RBAC_DENIED: user '${ctx.actorId}' not found or inactive`);
  }
  if (userRow.role_code === 'owner') {
    return;
  }
  if (isV26SchemaApplied(ctx.db)) {
    const delegated = ctx.db
      .prepare(
        `SELECT 1 AS allowed
         FROM user_delegated_permissions
         WHERE user_id = ? AND permission_code = ? AND revoked_at IS NULL
         LIMIT 1`,
      )
      .get(userRow.id, capabilityCode) as { allowed: number } | undefined;
    if (delegated) {
      return;
    }
  }
  throw new Error(
    `OWNER_OR_DELEGATION_REQUIRED: capability '${capabilityCode}' for ${actionName} requires owner role or explicit owner delegation`,
  );
}

interface ExistingAuditRow {
  id: string;
  entity_id: string;
  after_json: string | null;
}

function findExistingAudit(
  db: DatabaseSync,
  supportsIdempotency: boolean,
  actionName: string,
  idempotencyKey: string,
): ExistingAuditRow | undefined {
  if (!supportsIdempotency) {
    return undefined;
  }
  return db
    .prepare(
      `SELECT id, entity_id, after_json
       FROM audit_logs
       WHERE action_name = ?
         AND idempotency_key = ?
         AND deduplicated_of_audit_id IS NULL
       ORDER BY rowid ASC
       LIMIT 1`,
    )
    .get(actionName, idempotencyKey) as ExistingAuditRow | undefined;
}

function insertAuditLogRow(params: {
  db: DatabaseSync;
  auditId: string;
  timestamp: string;
  actorType: 'user' | 'ai_agent' | 'system';
  actorId: string | null;
  deviceId: string | null;
  actionName: string;
  entityType: string;
  entityId: string;
  afterJson: string;
  reason: string | null;
  idempotencyKey: string;
  deduplicatedOfAuditId: string | null;
  overrideByUserId: string | null;
}): void {
  params.db
    .prepare(
      `INSERT INTO audit_logs (
        id, timestamp, actor_type, actor_id, device_id,
        action_name, entity_type, entity_id,
        before_json, after_json, reason, idempotency_key, deduplicated_of_audit_id, override_by_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.auditId,
      params.timestamp,
      params.actorType,
      params.actorId,
      params.deviceId,
      params.actionName,
      params.entityType,
      params.entityId,
      params.afterJson,
      params.reason,
      params.idempotencyKey,
      params.deduplicatedOfAuditId,
      params.overrideByUserId,
    );
}

export interface DefinedAction<TInput, TOutput> {
  readonly definition: ActionDefinition<TInput, TOutput>;
  execute: (rawInput: unknown, options: ActionExecutionOptions) => ActionExecutionResult<TOutput>;
}

/**
 * Defines and registers a NexCore action with validation, RBAC enforcement, dry-run support,
 * idempotency deduplication, atomic audit_logs + event_outbox persistence,
 * and deterministic crash injection hooks.
 */
function assertExplicitBranchesInRecord(
  db: DatabaseSync,
  obj: Record<string, unknown>,
  allowAllBranchId: boolean,
): void {
  const branchId = obj['branch_id'];
  if (typeof branchId === 'string' && branchId.trim().length > 0) {
    assertBranchExists(db, branchId, { allowAll: allowAllBranchId });
  }
  for (const field of ['from_branch_id', 'to_branch_id'] as const) {
    const val = obj[field];
    if (typeof val === 'string' && val.trim().length > 0) {
      assertBranchExists(db, val);
    }
  }
}

function assertExplicitBranchesExistInInput(
  db: DatabaseSync,
  rawInput: unknown,
  moduleName: ActionDefinition<unknown, unknown>['module'],
): void {
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    return;
  }
  const obj = rawInput as Record<string, unknown>;
  const allowAll = moduleName === 'reports';
  assertExplicitBranchesInRecord(db, obj, allowAll);

  const nestedFilters = obj['filters'];
  if (typeof nestedFilters === 'object' && nestedFilters !== null && !Array.isArray(nestedFilters)) {
    assertExplicitBranchesInRecord(db, nestedFilters as Record<string, unknown>, allowAll);
  }

  const nestedPayload = obj['payload'];
  if (typeof nestedPayload === 'object' && nestedPayload !== null && !Array.isArray(nestedPayload)) {
    assertExplicitBranchesInRecord(db, nestedPayload as Record<string, unknown>, false);
  }
}

export function defineAction<TInput, TOutput>(
  definition: ActionDefinition<TInput, TOutput>,
): DefinedAction<TInput, TOutput> {
  const isWrite = definition.isWrite ?? true;
  const useTransaction = definition.useTransaction ?? true;

  const execute = (
    rawInput: unknown,
    options: ActionExecutionOptions,
  ): ActionExecutionResult<TOutput> => {
    const dryRun = options.dryRun ?? false;
    const actorType = options.actorType ?? 'system';
    const actorId = options.actorId ?? null;
    const subjectUserId = options.subjectUserId ?? null;
    const deviceId = options.deviceId ?? null;
    const overrideByUserId = options.overrideByUserId ?? null;

    enforceRbacPolicy(
      options.db,
      actorType,
      actorId,
      subjectUserId,
      definition.permissionCode,
      definition.additionalPermissionCodes,
      isWrite,
      dryRun,
      overrideByUserId,
    );

    assertExplicitBranchesExistInInput(options.db, rawInput, definition.module);

    if (options.enforcePluginEntitlements) {
      assertActionPluginEntitlement({
        db: options.db,
        actionName: definition.name,
        module: definition.module,
        rawInput,
        branchId: options.branchId ?? null,
        mode: options.enforcePluginEntitlements === 'explicit_only' ? 'explicit_only' : 'strict',
      });
    }

    const validatedInput = definition.validate(rawInput);
    const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
    const crashAt = options.crashAt ?? resolveCrashPointFromEnv();
    const txContext: ActionTransactionContext = {
      db: options.db,
      dryRun,
      actorType,
      actorId,
      subjectUserId,
      deviceId,
      branchId: options.branchId ?? null,
      idempotencyKey,
      overrideByUserId,
    };

    if (dryRun) {
      if (!definition.supportsDryRun) {
        throw new Error(`Action ${definition.name} does not support --dry-run`);
      }
      if (!useTransaction) {
        const data = definition.handler(txContext, validatedInput);
        options.onBeforeDryRunRollback?.(txContext, data);
        return {
          ok: true,
          action: definition.name,
          dryRun: true,
          deduplicated: false,
          auditId: null,
          outboxEventId: null,
          data,
        };
      }
      if (options.db.isTransaction) {
        const sp = `sp_dry_${crypto.randomUUID().replace(/-/g, '')}`;
        options.db.exec(`SAVEPOINT "${sp}";`);
        try {
          const data = definition.handler(txContext, validatedInput);
          options.onBeforeDryRunRollback?.(txContext, data);
          options.db.exec(`ROLLBACK TO "${sp}"; RELEASE "${sp}";`);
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
          options.db.exec(`ROLLBACK TO "${sp}"; RELEASE "${sp}";`);
          throw err;
        }
      }
      options.db.exec('BEGIN IMMEDIATE;');
      try {
        const data = definition.handler(txContext, validatedInput);
        options.onBeforeDryRunRollback?.(txContext, data);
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
    const auditId = `aud_${crypto.randomUUID()}`;
    const timestamp = new Date().toISOString();
    let deduplicated = false;
    let outputData: TOutput;

    if (!useTransaction) {
      const existingAudit = findExistingAudit(
        options.db,
        definition.supportsIdempotency,
        definition.name,
        idempotencyKey,
      );
      if (existingAudit && existingAudit.after_json !== null) {
        deduplicated = true;
        outputData = JSON.parse(existingAudit.after_json) as TOutput;
        insertAuditLogRow({
          db: options.db,
          auditId,
          timestamp,
          actorType,
          actorId,
          deviceId,
          actionName: definition.name,
          entityType: definition.entityType,
          entityId: existingAudit.entity_id,
          afterJson: existingAudit.after_json,
          reason: options.reason ?? null,
          idempotencyKey,
          deduplicatedOfAuditId: existingAudit.id,
          overrideByUserId,
        });
      } else {
        outputData = definition.handler(txContext, validatedInput);
        const entityId = definition.getEntityId
          ? definition.getEntityId(validatedInput, outputData)
          : idempotencyKey;

        options.db.exec('BEGIN IMMEDIATE;');
        try {
          const outboxSpec = definition.buildOutboxEvent
            ? definition.buildOutboxEvent(validatedInput, outputData)
            : null;
          if (outboxSpec) {
            outboxEventId = enqueueOutboxEvent(options.db, outboxSpec);
          }
          insertAuditLogRow({
            db: options.db,
            auditId,
            timestamp,
            actorType,
            actorId,
            deviceId,
            actionName: definition.name,
            entityType: definition.entityType,
            entityId,
            afterJson: JSON.stringify(outputData),
            reason: options.reason ?? null,
            idempotencyKey,
            deduplicatedOfAuditId: null,
            overrideByUserId,
          });
          options.db.exec('COMMIT;');
        } catch (err) {
          options.db.exec('ROLLBACK;');
          throw err;
        }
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
    }

    const nestedSavepoint = options.db.isTransaction
      ? `sp_act_${crypto.randomUUID().replace(/-/g, '')}`
      : null;
    if (nestedSavepoint) {
      options.db.exec(`SAVEPOINT "${nestedSavepoint}";`);
    } else {
      options.db.exec('BEGIN IMMEDIATE;');
    }
    try {
      const existingAudit = findExistingAudit(
        options.db,
        definition.supportsIdempotency,
        definition.name,
        idempotencyKey,
      );

      if (existingAudit && existingAudit.after_json !== null) {
        deduplicated = true;
        outputData = JSON.parse(existingAudit.after_json) as TOutput;
        insertAuditLogRow({
          db: options.db,
          auditId,
          timestamp,
          actorType,
          actorId,
          deviceId,
          actionName: definition.name,
          entityType: definition.entityType,
          entityId: existingAudit.entity_id,
          afterJson: existingAudit.after_json,
          reason: options.reason ?? null,
          idempotencyKey,
          deduplicatedOfAuditId: existingAudit.id,
          overrideByUserId,
        });
      } else {
        outputData = definition.handler(txContext, validatedInput);
        const entityId = definition.getEntityId
          ? definition.getEntityId(validatedInput, outputData)
          : idempotencyKey;

        const outboxSpec = definition.buildOutboxEvent
          ? definition.buildOutboxEvent(validatedInput, outputData)
          : null;

        if (outboxSpec) {
          outboxEventId = enqueueOutboxEvent(options.db, outboxSpec);
        }

        insertAuditLogRow({
          db: options.db,
          auditId,
          timestamp,
          actorType,
          actorId,
          deviceId,
          actionName: definition.name,
          entityType: definition.entityType,
          entityId,
          afterJson: JSON.stringify(outputData),
          reason: options.reason ?? null,
          idempotencyKey,
          deduplicatedOfAuditId: null,
          overrideByUserId,
        });

        if (crashAt === 'before-commit') {
          throw new CrashInjectionError(
            'before-commit',
            `Injected crash before COMMIT for action ${definition.name}`,
          );
        }
      }

      if (nestedSavepoint) {
        options.db.exec(`RELEASE "${nestedSavepoint}";`);
      } else {
        options.db.exec('COMMIT;');
      }
    } catch (err) {
      if (nestedSavepoint) {
        options.db.exec(`ROLLBACK TO "${nestedSavepoint}"; RELEASE "${nestedSavepoint}";`);
      } else {
        options.db.exec('ROLLBACK;');
      }
      throw err;
    }

    if (!deduplicated && outboxEventId !== null && nestedSavepoint === null) {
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
      ...(definition.inputSchema ? { inputSchema: definition.inputSchema } : {}),
      supportsIdempotency: definition.supportsIdempotency,
      supportsDryRun: definition.supportsDryRun,
      isWrite,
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
