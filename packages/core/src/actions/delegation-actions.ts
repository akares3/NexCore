import crypto from 'node:crypto';
import { ensureV26Schema } from '@nexcore/database';
import {
  PHASE13_DELEGATABLE_CAPABILITIES,
  defineAction,
  type ActionTransactionContext,
} from '../define-action.js';

function asRecord(raw: unknown, actionName: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function requireString(obj: Record<string, unknown>, field: string, actionName: string): string {
  const val = obj[field];
  if (typeof val !== 'string' || val.trim() === '') {
    throw new Error(`${actionName}.${field} must be a non-empty string`);
  }
  return val.trim();
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new Error(`${field} must be a string`);
  }
  const trimmed = val.trim();
  return trimmed === '' ? undefined : trimmed;
}

function assertOwnerActor(ctx: ActionTransactionContext, actionName: string): string {
  if (ctx.actorType === 'system') {
    return ctx.actorId ?? 'user_owner_default';
  }
  if (ctx.actorType !== 'user' || !ctx.actorId) {
    throw new Error(`OWNER_ONLY: ${actionName} requires an authenticated owner`);
  }
  const row = ctx.db
    .prepare(
      `SELECT u.id, u.is_active, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(ctx.actorId) as { id: string; is_active: number; role_code: string } | undefined;
  if (!row || row.is_active !== 1 || row.role_code !== 'owner') {
    throw new Error(`OWNER_ONLY: only an active owner can execute ${actionName}`);
  }
  return row.id;
}

const VALID_PHASE13_CAPABILITY_SET = new Set<string>(PHASE13_DELEGATABLE_CAPABILITIES);

export interface PermissionGrantInput {
  user_id: string;
  permission_code: string;
  notes?: string;
}

export interface PermissionGrantOutput {
  delegation_id: string;
  user_id: string;
  permission_code: string;
  granted_by_user_id: string;
  granted_at: string;
  active: true;
}

export const corePermissionGrantAction = defineAction<PermissionGrantInput, PermissionGrantOutput>({
  name: 'core.permission.grant',
  module: 'core',
  permissionCode: 'core.user.manage',
  description: 'Owner-only: grant a delegatable ERP capability or permission to a specific active user',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'user_delegated_permission',
  validate(raw) {
    const obj = asRecord(raw, 'core.permission.grant');
    return {
      user_id: requireString(obj, 'user_id', 'core.permission.grant'),
      permission_code: requireString(obj, 'permission_code', 'core.permission.grant'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(_input, output) {
    return output.delegation_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const ownerUserId = assertOwnerActor(ctx, 'core.permission.grant');

    const targetUser = ctx.db
      .prepare(
        `SELECT u.id, u.is_active, r.code AS role_code
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ?`,
      )
      .get(input.user_id) as { id: string; is_active: number; role_code: string } | undefined;
    if (!targetUser || targetUser.is_active !== 1) {
      throw new Error(`USER_NOT_FOUND_OR_INACTIVE: '${input.user_id}'`);
    }
    if (targetUser.role_code === 'ai_agent') {
      throw new Error('CANNOT_DELEGATE_TO_AI_AGENT: ai_agent role cannot receive write delegations');
    }

    const basePerm = ctx.db
      .prepare('SELECT code FROM permissions WHERE code = ?')
      .get(input.permission_code) as { code: string } | undefined;
    if (!basePerm && !VALID_PHASE13_CAPABILITY_SET.has(input.permission_code)) {
      throw new Error(`UNKNOWN_PERMISSION_CODE: '${input.permission_code}'`);
    }

    const nowIso = new Date().toISOString();
    const existing = ctx.db
      .prepare(
        'SELECT id FROM user_delegated_permissions WHERE user_id = ? AND permission_code = ?',
      )
      .get(input.user_id, input.permission_code) as { id: string } | undefined;

    const delegationId = existing?.id ?? `delp_${crypto.randomUUID()}`;
    if (existing) {
      ctx.db
        .prepare(
          `UPDATE user_delegated_permissions
           SET granted_by_user_id = ?, granted_at = ?, revoked_at = NULL, revoked_by_user_id = NULL, notes = ?
           WHERE id = ?`,
        )
        .run(ownerUserId, nowIso, input.notes ?? null, delegationId);
    } else {
      ctx.db
        .prepare(
          `INSERT INTO user_delegated_permissions (
            id, user_id, permission_code, granted_by_user_id, granted_at, revoked_at, revoked_by_user_id, notes
          ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
        )
        .run(delegationId, input.user_id, input.permission_code, ownerUserId, nowIso, input.notes ?? null);
    }

    return {
      delegation_id: delegationId,
      user_id: input.user_id,
      permission_code: input.permission_code,
      granted_by_user_id: ownerUserId,
      granted_at: nowIso,
      active: true,
    };
  },
});

export interface PermissionRevokeInput {
  user_id: string;
  permission_code: string;
  notes?: string;
}

export interface PermissionRevokeOutput {
  delegation_id: string;
  user_id: string;
  permission_code: string;
  revoked_by_user_id: string;
  revoked_at: string;
  active: false;
}

export const corePermissionRevokeAction = defineAction<PermissionRevokeInput, PermissionRevokeOutput>({
  name: 'core.permission.revoke',
  module: 'core',
  permissionCode: 'core.user.manage',
  description: 'Owner-only: revoke a previously delegated capability or permission from a user',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'user_delegated_permission',
  validate(raw) {
    const obj = asRecord(raw, 'core.permission.revoke');
    return {
      user_id: requireString(obj, 'user_id', 'core.permission.revoke'),
      permission_code: requireString(obj, 'permission_code', 'core.permission.revoke'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(_input, output) {
    return output.delegation_id;
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const ownerUserId = assertOwnerActor(ctx, 'core.permission.revoke');

    const existing = ctx.db
      .prepare(
        `SELECT id, revoked_at
         FROM user_delegated_permissions
         WHERE user_id = ? AND permission_code = ?`,
      )
      .get(input.user_id, input.permission_code) as { id: string; revoked_at: string | null } | undefined;
    if (!existing) {
      throw new Error(
        `DELEGATION_NOT_FOUND: user '${input.user_id}' has no delegation for '${input.permission_code}'`,
      );
    }

    const nowIso = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE user_delegated_permissions
         SET revoked_at = ?, revoked_by_user_id = ?, notes = COALESCE(?, notes)
         WHERE id = ?`,
      )
      .run(nowIso, ownerUserId, input.notes ?? null, existing.id);

    return {
      delegation_id: existing.id,
      user_id: input.user_id,
      permission_code: input.permission_code,
      revoked_by_user_id: ownerUserId,
      revoked_at: nowIso,
      active: false,
    };
  },
});

export interface PermissionListDelegatedInput {
  user_id?: string;
  include_revoked?: boolean;
}

export interface DelegatedPermissionEntry {
  id: string;
  user_id: string;
  user_name: string;
  role_code: string;
  permission_code: string;
  granted_by_user_id: string;
  granted_at: string;
  revoked_at: string | null;
  notes: string | null;
  active: boolean;
}

export interface PermissionListDelegatedOutput {
  capabilities: readonly string[];
  delegations: DelegatedPermissionEntry[];
}

export const corePermissionListDelegatedAction = defineAction<
  PermissionListDelegatedInput,
  PermissionListDelegatedOutput
>({
  name: 'core.permission.listDelegated',
  module: 'core',
  permissionCode: 'core.user.manage',
  description: 'List Owner-delegated user permissions and available Phase 13 ERP capabilities',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'user_delegated_permission',
  validate(raw) {
    const obj =
      raw === undefined || raw === null
        ? {}
        : asRecord(raw, 'core.permission.listDelegated');
    return {
      user_id: optionalString(obj, 'user_id'),
      include_revoked:
        obj['include_revoked'] === true ||
        obj['include_revoked'] === 1 ||
        obj['include_revoked'] === 'true',
    };
  },
  handler(ctx, input) {
    ensureV26Schema(ctx.db);
    const clauses: string[] = [];
    const params: string[] = [];
    if (input.user_id) {
      clauses.push('d.user_id = ?');
      params.push(input.user_id);
    }
    if (!input.include_revoked) {
      clauses.push('d.revoked_at IS NULL');
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(
        `SELECT d.id, d.user_id, u.name AS user_name, r.code AS role_code,
                d.permission_code, d.granted_by_user_id, d.granted_at,
                d.revoked_at, d.notes
         FROM user_delegated_permissions d
         JOIN users u ON u.id = d.user_id
         JOIN roles r ON r.id = u.role_id
         ${whereSql}
         ORDER BY d.granted_at DESC`,
      )
      .all(...params) as Array<{
      id: string;
      user_id: string;
      user_name: string;
      role_code: string;
      permission_code: string;
      granted_by_user_id: string;
      granted_at: string;
      revoked_at: string | null;
      notes: string | null;
    }>;

    return {
      capabilities: PHASE13_DELEGATABLE_CAPABILITIES,
      delegations: rows.map((r) => ({
        ...r,
        active: r.revoked_at === null,
      })),
    };
  },
});
