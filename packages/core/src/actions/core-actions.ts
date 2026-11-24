import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  createEncryptedBackup,
  restoreEncryptedBackup,
  verifyBackupFile,
  type BackupRecordResult,
  type BackupType,
  type RestoreBackupResult,
  type VerifyBackupResult,
} from '../backup-engine.js';
import { defineAction } from '../define-action.js';
import {
  replayDeadLetterEvents,
  type ReplayDeadLetterResult,
} from '../outbox-recovery.js';
import {
  computeLockoutPolicy,
  hashPinOrPassword,
  sha256Hex,
  verifyPinOrPassword,
  type LockoutTier,
} from '../security.js';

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
  return val;
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new Error(`${field} must be a string`);
  }
  return val;
}

function requireInt(obj: Record<string, unknown>, field: string, actionName: string): number {
  const raw = obj[field];
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(parsed)) {
    throw new Error(`${actionName}.${field} must be an integer`);
  }
  return parsed;
}

function optionalInt(obj: Record<string, unknown>, field: string): number | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) {
    return undefined;
  }
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(parsed)) {
    throw new Error(`${field} must be an integer`);
  }
  return parsed;
}

function requireBoolOrBit(obj: Record<string, unknown>, field: string, actionName: string): 0 | 1 {
  const raw = obj[field];
  if (raw === true || raw === 1 || raw === '1' || raw === 'true') return 1;
  if (raw === false || raw === 0 || raw === '0' || raw === 'false') return 0;
  throw new Error(`${actionName}.${field} must be boolean or 0/1`);
}

function optionalBoolean(obj: Record<string, unknown>, field: string): boolean | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) return undefined;
  if (raw === true || raw === 'true' || raw === 1 || raw === '1') return true;
  if (raw === false || raw === 'false' || raw === 0 || raw === '0') return false;
  throw new Error(`${field} must be a boolean`);
}

// 2. core.org.setup
export interface OrgSetupInput {
  id?: string;
  name: string;
  default_currency: string;
}

export interface OrgSetupOutput {
  id: string;
  name: string;
  default_currency: string;
  created_at: string;
}

export const coreOrgSetupAction = defineAction<OrgSetupInput, OrgSetupOutput>({
  name: 'core.org.setup',
  module: 'core',
  permissionCode: 'core.org.manage',
  description: 'Creates or configures an organization.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'organizations',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.org.setup');
    return {
      id: optionalString(obj, 'id'),
      name: requireString(obj, 'name', 'core.org.setup'),
      default_currency: optionalString(obj, 'default_currency') ?? 'EGP',
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    const id = input.id ?? `org_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO organizations (id, name, default_currency, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, default_currency = excluded.default_currency`,
      )
      .run(id, input.name, input.default_currency, createdAt);
    return { id, name: input.name, default_currency: input.default_currency, created_at: createdAt };
  },
});

// 3. core.branch.create
export interface BranchCreateInput {
  id?: string;
  organization_id: string;
  code: string;
  name: string;
  is_local_server: 0 | 1;
}

export interface BranchCreateOutput {
  id: string;
  organization_id: string;
  code: string;
  name: string;
  is_local_server: 0 | 1;
  created_at: string;
}

export const coreBranchCreateAction = defineAction<BranchCreateInput, BranchCreateOutput>({
  name: 'core.branch.create',
  module: 'core',
  permissionCode: 'core.branch.manage',
  description: 'Creates a branch under an organization.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'branches',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.branch.create');
    return {
      id: optionalString(obj, 'id'),
      organization_id: requireString(obj, 'organization_id', 'core.branch.create'),
      code: requireString(obj, 'code', 'core.branch.create'),
      name: requireString(obj, 'name', 'core.branch.create'),
      is_local_server: requireBoolOrBit(obj, 'is_local_server', 'core.branch.create'),
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    const id = input.id ?? `branch_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO branches (id, organization_id, code, name, is_active, is_local_server, created_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(id, input.organization_id, input.code, input.name, input.is_local_server, createdAt);
    return {
      id,
      organization_id: input.organization_id,
      code: input.code,
      name: input.name,
      is_local_server: input.is_local_server,
      created_at: createdAt,
    };
  },
});

// 4. core.taxPolicy.create
export interface TaxPolicyCreateInput {
  id?: string;
  branch_id: string;
  policy_version: number;
  effective_from: string;
  tax_rate_bps: number;
  service_charge_bps: number;
  price_includes_tax: 0 | 1;
  service_charge_scope: 'dine_in' | 'none';
  service_base_config: 'net_after_discount' | 'gross';
  cash_rounding_step_piasters: number;
}

export interface TaxPolicyCreateOutput {
  id: string;
  branch_id: string;
  policy_version: number;
  tax_rate_bps: number;
  service_charge_bps: number;
  price_includes_tax: 0 | 1;
  effective_from: string;
  created_at: string;
}

export const coreTaxPolicyCreateAction = defineAction<TaxPolicyCreateInput, TaxPolicyCreateOutput>({
  name: 'core.taxPolicy.create',
  module: 'core',
  permissionCode: 'core.tax.manage',
  description: 'Appends a new immutable tax policy version for a branch.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'branch_tax_policies',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.taxPolicy.create');
    const scope = optionalString(obj, 'service_charge_scope') ?? 'dine_in';
    if (scope !== 'dine_in' && scope !== 'none') {
      throw new Error('service_charge_scope must be dine_in or none');
    }
    const baseCfg = optionalString(obj, 'service_base_config') ?? 'net_after_discount';
    if (baseCfg !== 'net_after_discount' && baseCfg !== 'gross') {
      throw new Error('service_base_config must be net_after_discount or gross');
    }
    return {
      id: optionalString(obj, 'id'),
      branch_id: requireString(obj, 'branch_id', 'core.taxPolicy.create'),
      policy_version: requireInt(obj, 'policy_version', 'core.taxPolicy.create'),
      effective_from: requireString(obj, 'effective_from', 'core.taxPolicy.create'),
      tax_rate_bps: requireInt(obj, 'tax_rate_bps', 'core.taxPolicy.create'),
      service_charge_bps: requireInt(obj, 'service_charge_bps', 'core.taxPolicy.create'),
      price_includes_tax: requireBoolOrBit(obj, 'price_includes_tax', 'core.taxPolicy.create'),
      service_charge_scope: scope,
      service_base_config: baseCfg,
      cash_rounding_step_piasters: optionalInt(obj, 'cash_rounding_step_piasters') ?? 5,
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    const id = input.id ?? `tax_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    const createdBy = ctx.actorId ?? ctx.actorType;
    ctx.db
      .prepare(
        `INSERT INTO branch_tax_policies (
          id, branch_id, policy_version, tax_rate_bps, service_charge_bps,
          service_charge_scope, service_base_config, price_includes_tax,
          cash_rounding_step_piasters, effective_from, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.branch_id,
        input.policy_version,
        input.tax_rate_bps,
        input.service_charge_bps,
        input.service_charge_scope,
        input.service_base_config,
        input.price_includes_tax,
        input.cash_rounding_step_piasters,
        input.effective_from,
        createdBy,
        createdAt,
      );
    return {
      id,
      branch_id: input.branch_id,
      policy_version: input.policy_version,
      tax_rate_bps: input.tax_rate_bps,
      service_charge_bps: input.service_charge_bps,
      price_includes_tax: input.price_includes_tax,
      effective_from: input.effective_from,
      created_at: createdAt,
    };
  },
});

// 5. core.device.register
export interface DeviceRegisterInput {
  id?: string;
  branch_id: string;
  code: string;
  name: string;
  device_type: 'server' | 'pos' | 'kds' | 'backoffice';
}

export interface DeviceRegisterOutput {
  id: string;
  branch_id: string;
  code: string;
  name: string;
  device_type: string;
  device_token: string;
  created_at: string;
}

export const coreDeviceRegisterAction = defineAction<DeviceRegisterInput, DeviceRegisterOutput>({
  name: 'core.device.register',
  module: 'core',
  permissionCode: 'core.device.manage',
  description: 'Registers a POS, KDS, server, or backoffice device with a hashed token.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'devices',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.device.register');
    const deviceType = requireString(obj, 'device_type', 'core.device.register');
    if (
      deviceType !== 'server' &&
      deviceType !== 'pos' &&
      deviceType !== 'kds' &&
      deviceType !== 'backoffice'
    ) {
      throw new Error('device_type must be server, pos, kds, or backoffice');
    }
    return {
      id: optionalString(obj, 'id'),
      branch_id: requireString(obj, 'branch_id', 'core.device.register'),
      code: requireString(obj, 'code', 'core.device.register'),
      name: requireString(obj, 'name', 'core.device.register'),
      device_type: deviceType,
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    const id = input.id ?? `dev_${crypto.randomUUID()}`;
    const rawToken = `nxd_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = sha256Hex(rawToken);
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO devices (
          id, branch_id, code, name, device_type, device_token_hash, last_sequence_number, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?)`,
      )
      .run(id, input.branch_id, input.code, input.name, input.device_type, tokenHash, createdAt);
    return {
      id,
      branch_id: input.branch_id,
      code: input.code,
      name: input.name,
      device_type: input.device_type,
      device_token: rawToken,
      created_at: createdAt,
    };
  },
});

// 6. core.user.create
export interface UserCreateInput {
  id?: string;
  organization_id: string;
  branch_id?: string;
  name: string;
  email?: string;
  password?: string;
  role_id: string;
  pin_code: string;
}

export interface UserCreateOutput {
  id: string;
  organization_id: string;
  branch_id: string | null;
  name: string;
  role_id: string;
  is_active: 1;
  created_at: string;
}

export const coreUserCreateAction = defineAction<UserCreateInput, UserCreateOutput>({
  name: 'core.user.create',
  module: 'core',
  permissionCode: 'core.user.manage',
  description: 'Creates a user with an Argon2id-hashed PIN (and optional password).',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'users',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.user.create');
    return {
      id: optionalString(obj, 'id'),
      organization_id: requireString(obj, 'organization_id', 'core.user.create'),
      branch_id: optionalString(obj, 'branch_id'),
      name: requireString(obj, 'name', 'core.user.create'),
      email: optionalString(obj, 'email'),
      password: optionalString(obj, 'password'),
      role_id: requireString(obj, 'role_id', 'core.user.create'),
      pin_code: requireString(obj, 'pin_code', 'core.user.create'),
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    const id = input.id ?? `usr_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    const pinHash = hashPinOrPassword(input.pin_code);
    const passwordHash = input.password ? hashPinOrPassword(input.password) : null;
    ctx.db
      .prepare(
        `INSERT INTO users (
          id, organization_id, branch_id, name, email, password_hash,
          pin_code_hash, pin_failed_attempts, pin_locked_until, role_id, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, 1, ?)`,
      )
      .run(
        id,
        input.organization_id,
        input.branch_id ?? null,
        input.name,
        input.email ?? null,
        passwordHash,
        pinHash,
        input.role_id,
        createdAt,
      );
    return {
      id,
      organization_id: input.organization_id,
      branch_id: input.branch_id ?? null,
      name: input.name,
      role_id: input.role_id,
      is_active: 1,
      created_at: createdAt,
    };
  },
});

// 7. core.auth.verifyPin
export interface VerifyPinInput {
  user_id: string;
  pin_code: string;
  device_id: string;
  now_ms?: number;
}

export interface VerifyPinOutput {
  authenticated: boolean;
  user_id: string;
  device_id: string;
  role_id: string;
  failed_attempts: number;
  locked: boolean;
  locked_until: string | null;
  lockout_tier: LockoutTier;
  reason: string;
}

export const coreAuthVerifyPinAction = defineAction<VerifyPinInput, VerifyPinOutput>({
  name: 'core.auth.verifyPin',
  module: 'core',
  permissionCode: 'core.auth.login',
  description: 'Verifies user PIN with Argon2id and enforces progressive lockout at 5, 10, and 15 failures.',
  supportsIdempotency: true,
  supportsDryRun: false,
  entityType: 'users',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.auth.verifyPin');
    return {
      user_id: requireString(obj, 'user_id', 'core.auth.verifyPin'),
      pin_code: requireString(obj, 'pin_code', 'core.auth.verifyPin'),
      device_id: requireString(obj, 'device_id', 'core.auth.verifyPin'),
      now_ms: optionalInt(obj, 'now_ms'),
    };
  },
  getEntityId: (input) => input.user_id,
  handler: (ctx, input) => {
    const user = ctx.db
      .prepare(
        `SELECT id, role_id, pin_code_hash, pin_failed_attempts, pin_locked_until, is_active
         FROM users
         WHERE id = ?`,
      )
      .get(input.user_id) as
      | {
          id: string;
          role_id: string;
          pin_code_hash: string;
          pin_failed_attempts: number;
          pin_locked_until: string | null;
          is_active: number;
        }
      | undefined;

    if (!user || user.is_active !== 1) {
      throw new Error(`User not found or inactive: ${input.user_id}`);
    }

    const device = ctx.db
      .prepare('SELECT id, is_active FROM devices WHERE id = ?')
      .get(input.device_id) as { id: string; is_active: number } | undefined;
    if (!device || device.is_active !== 1) {
      throw new Error(`Device not found or inactive: ${input.device_id}`);
    }

    const nowMs = input.now_ms ?? Date.now();
    if (user.pin_locked_until !== null) {
      const lockExpiryMs = Date.parse(user.pin_locked_until);
      if (Number.isFinite(lockExpiryMs) && lockExpiryMs > nowMs) {
        const currentPolicy = computeLockoutPolicy(user.pin_failed_attempts, nowMs);
        return {
          authenticated: false,
          user_id: user.id,
          device_id: input.device_id,
          role_id: user.role_id,
          failed_attempts: user.pin_failed_attempts,
          locked: true,
          locked_until: user.pin_locked_until,
          lockout_tier: currentPolicy.tier,
          reason: 'ACCOUNT_LOCKED',
        };
      }
    }

    const matched = verifyPinOrPassword(input.pin_code, user.pin_code_hash);
    if (matched) {
      ctx.db
        .prepare('UPDATE users SET pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = ?')
        .run(user.id);
      return {
        authenticated: true,
        user_id: user.id,
        device_id: input.device_id,
        role_id: user.role_id,
        failed_attempts: 0,
        locked: false,
        locked_until: null,
        lockout_tier: 'none',
        reason: 'OK',
      };
    }

    const nextAttempts = user.pin_failed_attempts + 1;
    const policy = computeLockoutPolicy(nextAttempts, nowMs);
    ctx.db
      .prepare('UPDATE users SET pin_failed_attempts = ?, pin_locked_until = ? WHERE id = ?')
      .run(nextAttempts, policy.lockedUntil, user.id);

    return {
      authenticated: false,
      user_id: user.id,
      device_id: input.device_id,
      role_id: user.role_id,
      failed_attempts: nextAttempts,
      locked: policy.locked,
      locked_until: policy.lockedUntil,
      lockout_tier: policy.tier,
      reason: policy.locked ? 'LOCKED_AFTER_FAILED_ATTEMPTS' : 'INVALID_PIN',
    };
  },
});

// 8. core.rbac.override
export interface RbacOverrideInput {
  manager_user_id: string;
  manager_pin: string;
  target_action: string;
  reason: string;
  target_user_id?: string;
}

export interface RbacOverrideOutput {
  approved: boolean;
  manager_user_id: string;
  target_action: string;
  unlocked_user_id: string | null;
  reason: string;
}

export const coreRbacOverrideAction = defineAction<RbacOverrideInput, RbacOverrideOutput>({
  name: 'core.rbac.override',
  module: 'core',
  permissionCode: 'core.rbac.override',
  description: 'Authorizes manager override via PIN verification and optionally unlocks a locked user.',
  supportsIdempotency: true,
  supportsDryRun: false,
  entityType: 'users',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.rbac.override');
    return {
      manager_user_id: requireString(obj, 'manager_user_id', 'core.rbac.override'),
      manager_pin: requireString(obj, 'manager_pin', 'core.rbac.override'),
      target_action: requireString(obj, 'target_action', 'core.rbac.override'),
      reason: requireString(obj, 'reason', 'core.rbac.override'),
      target_user_id: optionalString(obj, 'target_user_id'),
    };
  },
  getEntityId: (input) => input.target_user_id ?? input.manager_user_id,
  handler: (ctx, input) => {
    const manager = ctx.db
      .prepare(
        `SELECT u.id, u.pin_code_hash, u.is_active, rp.permission_code
         FROM users u
         LEFT JOIN role_permissions rp
           ON rp.role_id = u.role_id AND rp.permission_code = 'core.rbac.override'
         WHERE u.id = ?`,
      )
      .get(input.manager_user_id) as
      | {
          id: string;
          pin_code_hash: string;
          is_active: number;
          permission_code: string | null;
        }
      | undefined;

    if (!manager || manager.is_active !== 1 || manager.permission_code !== 'core.rbac.override') {
      throw new Error(`RBAC_OVERRIDE_DENIED: ${input.manager_user_id} lacks core.rbac.override`);
    }

    if (!verifyPinOrPassword(input.manager_pin, manager.pin_code_hash)) {
      throw new Error('RBAC_OVERRIDE_DENIED: invalid manager PIN');
    }

    if (input.target_user_id) {
      const target = ctx.db
        .prepare('SELECT id FROM users WHERE id = ?')
        .get(input.target_user_id) as { id: string } | undefined;
      if (!target) {
        throw new Error(`Target user not found: ${input.target_user_id}`);
      }
      ctx.db
        .prepare('UPDATE users SET pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = ?')
        .run(input.target_user_id);
    }

    return {
      approved: true,
      manager_user_id: input.manager_user_id,
      target_action: input.target_action,
      unlocked_user_id: input.target_user_id ?? null,
      reason: input.reason,
    };
  },
});

// 9. core.module.toggle
export interface ModuleToggleInput {
  branch_id: string;
  module_id: 'inventory' | 'accounting' | 'pos' | 'kds';
  is_enabled: 0 | 1;
  config_json: string;
}

export interface ModuleToggleOutput {
  branch_id: string;
  module_id: string;
  is_enabled: 0 | 1;
  updated_at: string;
}

export const coreModuleToggleAction = defineAction<ModuleToggleInput, ModuleToggleOutput>({
  name: 'core.module.toggle',
  module: 'core',
  permissionCode: 'core.module.manage',
  description: 'Enables or disables an ERP module for a branch.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'enabled_modules',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.module.toggle');
    const moduleId = requireString(obj, 'module_id', 'core.module.toggle');
    if (
      moduleId !== 'inventory' &&
      moduleId !== 'accounting' &&
      moduleId !== 'pos' &&
      moduleId !== 'kds'
    ) {
      throw new Error('module_id must be inventory, accounting, pos, or kds');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'core.module.toggle'),
      module_id: moduleId,
      is_enabled: requireBoolOrBit(obj, 'is_enabled', 'core.module.toggle'),
      config_json: optionalString(obj, 'config_json') ?? '{}',
    };
  },
  getEntityId: (input) => `${input.branch_id}:${input.module_id}`,
  handler: (ctx, input) => {
    const updatedAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO enabled_modules (module_id, branch_id, is_enabled, config_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(module_id, branch_id) DO UPDATE
           SET is_enabled = excluded.is_enabled,
               config_json = excluded.config_json,
               updated_at = excluded.updated_at`,
      )
      .run(input.module_id, input.branch_id, input.is_enabled, input.config_json, updatedAt);
    return {
      branch_id: input.branch_id,
      module_id: input.module_id,
      is_enabled: input.is_enabled,
      updated_at: updatedAt,
    };
  },
});

// 10. core.audit.list
export interface AuditListInput {
  branch_id?: string;
  from_date?: string;
  to_date?: string;
  limit: number;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor_type: string;
  actor_id: string | null;
  action_name: string;
  entity_type: string;
  entity_id: string;
  idempotency_key: string;
}

export interface AuditListOutput {
  count: number;
  entries: AuditLogEntry[];
}

export const coreAuditListAction = defineAction<AuditListInput, AuditListOutput>({
  name: 'core.audit.list',
  module: 'core',
  permissionCode: 'core.audit.read',
  description: 'Lists audit_logs entries filtered by optional date range.',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'audit_logs',
  validate: (raw) => {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.audit.list');
    const limit = optionalInt(obj, 'limit') ?? 100;
    return {
      branch_id: optionalString(obj, 'branch_id'),
      from_date: optionalString(obj, 'from_date'),
      to_date: optionalString(obj, 'to_date'),
      limit,
    };
  },
  getEntityId: () => 'audit_logs_query',
  handler: (ctx, input) => {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.from_date) {
      clauses.push('timestamp >= ?');
      params.push(input.from_date);
    }
    if (input.to_date) {
      clauses.push('timestamp <= ?');
      params.push(input.to_date);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(input.limit);
    const entries = ctx.db
      .prepare(
        `SELECT id, timestamp, actor_type, actor_id, action_name, entity_type, entity_id, idempotency_key
         FROM audit_logs
         ${whereSql}
         ORDER BY rowid DESC
         LIMIT ?`,
      )
      .all(...params) as unknown as AuditLogEntry[];
    return { count: entries.length, entries };
  },
});

// 11. core.outbox.replay
export interface OutboxReplayInput {
  event_id?: string;
  all?: boolean;
}

export const coreOutboxReplayAction = defineAction<OutboxReplayInput, ReplayDeadLetterResult>({
  name: 'core.outbox.replay',
  module: 'core',
  permissionCode: 'core.outbox.manage',
  description: 'Replays one or all dead_letter events in event_outbox back to pending.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'event_outbox',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.outbox.replay');
    const eventId = optionalString(obj, 'event_id');
    const all = optionalBoolean(obj, 'all');
    if (!eventId && !all) {
      throw new Error('core.outbox.replay requires event_id or all=true');
    }
    return { event_id: eventId, all };
  },
  getEntityId: (input) => input.event_id ?? 'all_dead_letter',
  handler: (ctx, input) =>
    replayDeadLetterEvents(ctx.db, {
      eventId: input.event_id,
      all: input.all,
      dryRun: ctx.dryRun,
    }),
});

// 12. core.mcpToken.issue
export interface McpTokenIssueInput {
  branch_id: string;
  ttl_hours: number;
  issued_by_user_id: string;
  all_branches?: boolean;
  label?: string;
}

export interface McpTokenIssueOutput {
  token_id: string;
  token: string;
  branch_id: string;
  all_branches: boolean;
  label: string | null;
  expires_at: string;
  created_at: string;
}

function resolveActorRoleAndBranch(
  db: DatabaseSync,
  actorId: string | null,
): { role_code: string; branch_id: string | null } | null {
  if (!actorId) return null;
  const row = db
    .prepare(
      `SELECT r.code AS role_code, u.branch_id AS branch_id
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?
       LIMIT 1`,
    )
    .get(actorId) as { role_code: string; branch_id: string | null } | undefined;
  return row ?? null;
}

export const coreMcpTokenIssueAction = defineAction<McpTokenIssueInput, McpTokenIssueOutput>({
  name: 'core.mcpToken.issue',
  module: 'core',
  permissionCode: 'core.mcp.manage',
  description: 'Issues a revocable hashed MCP bearer token with an expiration TTL and branch isolation scope.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'mcp_tokens',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.mcpToken.issue');
    const ttlHours = requireInt(obj, 'ttl_hours', 'core.mcpToken.issue');
    if (ttlHours <= 0) {
      throw new Error('ttl_hours must be > 0');
    }
    const rawAllBranches = obj['all_branches'];
    const allBranches =
      rawAllBranches === true || rawAllBranches === 1 || rawAllBranches === 'true';
    return {
      branch_id: requireString(obj, 'branch_id', 'core.mcpToken.issue'),
      ttl_hours: ttlHours,
      issued_by_user_id: optionalString(obj, 'issued_by_user_id') ?? 'user_owner_default',
      all_branches: allBranches,
      label: optionalString(obj, 'label'),
    };
  },
  getEntityId: (_input, output) => output.token_id,
  handler: (ctx, input) => {
    let effectiveIssuedBy = input.issued_by_user_id;
    if (ctx.actorType === 'user' && ctx.actorId) {
      const actor = resolveActorRoleAndBranch(ctx.db, ctx.actorId);
      if (!actor) {
        throw new Error('RBAC_DENIED: unknown issuing user');
      }
      if (input.all_branches && actor.role_code !== 'owner') {
        throw new Error('RBAC_DENIED: OWNER_ROLE_REQUIRED_FOR_ALL_BRANCHES');
      }
      if (actor.role_code !== 'owner' && actor.branch_id && input.branch_id !== actor.branch_id) {
        throw new Error('RBAC_DENIED: CROSS_BRANCH_TOKEN_DENIED');
      }
      effectiveIssuedBy = ctx.actorId;
    }

    const tokenId = `mcp_${crypto.randomUUID()}`;
    const rawToken = `nxm_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = sha256Hex(rawToken);
    const createdAtMs = Date.now();
    const createdAt = new Date(createdAtMs).toISOString();
    const expiresAt = new Date(createdAtMs + input.ttl_hours * 3600_000).toISOString();
    const allBranches = Boolean(input.all_branches);
    const label = input.label ?? null;

    ctx.db
      .prepare(
        `INSERT INTO mcp_tokens (
          id, token_hash, branch_id, issued_by_user_id, expires_at, revoked_at, revoke_reason, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(tokenId, tokenHash, input.branch_id, effectiveIssuedBy, expiresAt, createdAt);

    if (allBranches || label !== null) {
      ctx.db
        .prepare(
          `INSERT INTO settings (key, branch_id, value_json, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        )
        .run(
          `mcp_token_meta:${tokenId}`,
          input.branch_id,
          JSON.stringify({ all_branches: allBranches, label }),
          createdAt,
        );
    }

    return {
      token_id: tokenId,
      token: rawToken,
      branch_id: input.branch_id,
      all_branches: allBranches,
      label,
      expires_at: expiresAt,
      created_at: createdAt,
    };
  },
});

// 13b. core.mcpToken.list
export interface McpTokenSummary {
  id: string;
  branch_id: string;
  all_branches: boolean;
  label: string | null;
  issued_by_user_id: string;
  expires_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
  created_at: string;
}

export const coreMcpTokenListAction = defineAction<
  { branch_id?: string },
  { tokens: McpTokenSummary[] }
>({
  name: 'core.mcpToken.list',
  module: 'core',
  permissionCode: 'core.mcp.manage',
  description: 'Lists issued MCP tokens and their revocation/branch scopes without exposing token hashes.',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'mcp_tokens',
  validate: (raw) => {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.mcpToken.list');
    return {
      branch_id: optionalString(obj, 'branch_id'),
    };
  },
  getEntityId: () => 'mcp_tokens_list',
  handler: (ctx, input) => {
    let restrictedBranchId = input.branch_id;
    let excludeAllBranches = false;
    if (ctx.actorType === 'user' && ctx.actorId) {
      const actor = resolveActorRoleAndBranch(ctx.db, ctx.actorId);
      if (!actor) {
        throw new Error('RBAC_DENIED: unknown actor');
      }
      if (actor.role_code !== 'owner' && actor.branch_id) {
        if (input.branch_id && input.branch_id !== actor.branch_id) {
          throw new Error('RBAC_DENIED: CROSS_BRANCH_TOKEN_DENIED');
        }
        restrictedBranchId = actor.branch_id;
        excludeAllBranches = true;
      }
    }

    const rows = restrictedBranchId
      ? (ctx.db
          .prepare(
            `SELECT id, branch_id, issued_by_user_id, expires_at, revoked_at, revoke_reason, created_at
             FROM mcp_tokens
             WHERE branch_id = ?
             ORDER BY created_at DESC`,
          )
          .all(restrictedBranchId) as Array<{
          id: string;
          branch_id: string;
          issued_by_user_id: string;
          expires_at: string;
          revoked_at: string | null;
          revoke_reason: string | null;
          created_at: string;
        }>)
      : (ctx.db
          .prepare(
            `SELECT id, branch_id, issued_by_user_id, expires_at, revoked_at, revoke_reason, created_at
             FROM mcp_tokens
             ORDER BY created_at DESC`,
          )
          .all() as Array<{
          id: string;
          branch_id: string;
          issued_by_user_id: string;
          expires_at: string;
          revoked_at: string | null;
          revoke_reason: string | null;
          created_at: string;
        }>);

    const metaRows = ctx.db
      .prepare("SELECT key, value_json FROM settings WHERE key LIKE 'mcp_token_meta:%'")
      .all() as Array<{ key: string; value_json: string }>;
    const metaById = new Map<string, { all_branches?: boolean; label?: string | null }>();
    for (const m of metaRows) {
      const id = m.key.slice('mcp_token_meta:'.length);
      try {
        metaById.set(id, JSON.parse(m.value_json) as { all_branches?: boolean; label?: string | null });
      } catch {
        // ignore invalid metadata
      }
    }

    const tokens = rows
      .map((r) => {
        const meta = metaById.get(r.id);
        return {
          ...r,
          all_branches: Boolean(meta?.all_branches),
          label: meta?.label ?? null,
        };
      })
      .filter((t) => !(excludeAllBranches && t.all_branches));

    return { tokens };
  },
});

// 13. core.mcpToken.revoke
export interface McpTokenRevokeInput {
  token_id: string;
  reason: string;
}

export interface McpTokenRevokeOutput {
  token_id: string;
  revoked_at: string;
  reason: string;
}

export const coreMcpTokenRevokeAction = defineAction<McpTokenRevokeInput, McpTokenRevokeOutput>({
  name: 'core.mcpToken.revoke',
  module: 'core',
  permissionCode: 'core.mcp.manage',
  description: 'Revokes an issued MCP bearer token immediately.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'mcp_tokens',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.mcpToken.revoke');
    return {
      token_id: requireString(obj, 'token_id', 'core.mcpToken.revoke'),
      reason: requireString(obj, 'reason', 'core.mcpToken.revoke'),
    };
  },
  getEntityId: (input) => input.token_id,
  handler: (ctx, input) => {
    const existing = ctx.db
      .prepare('SELECT id, branch_id FROM mcp_tokens WHERE id = ?')
      .get(input.token_id) as { id: string; branch_id: string } | undefined;
    if (!existing) {
      throw new Error(`MCP token not found: ${input.token_id}`);
    }
    if (ctx.actorType === 'user' && ctx.actorId) {
      const actor = resolveActorRoleAndBranch(ctx.db, ctx.actorId);
      if (!actor) {
        throw new Error('RBAC_DENIED: unknown actor');
      }
      if (actor.role_code !== 'owner') {
        const metaRow = ctx.db
          .prepare('SELECT value_json FROM settings WHERE key = ? LIMIT 1')
          .get(`mcp_token_meta:${existing.id}`) as { value_json: string } | undefined;
        let allBranches = false;
        if (metaRow) {
          try {
            const parsed = JSON.parse(metaRow.value_json) as { all_branches?: boolean };
            allBranches = Boolean(parsed.all_branches);
          } catch {
            // ignore invalid metadata
          }
        }
        if (allBranches || (actor.branch_id && existing.branch_id !== actor.branch_id)) {
          throw new Error('RBAC_DENIED: CROSS_BRANCH_TOKEN_DENIED');
        }
      }
    }
    const revokedAt = new Date().toISOString();
    ctx.db
      .prepare('UPDATE mcp_tokens SET revoked_at = ?, revoke_reason = ? WHERE id = ?')
      .run(revokedAt, input.reason, input.token_id);
    return {
      token_id: input.token_id,
      revoked_at: revokedAt,
      reason: input.reason,
    };
  },
});

// 14, 15, 16. Backup run actions
export interface BackupRunInput {
  branch_id: string;
  backup_type: BackupType;
  output_dir?: string;
  passphrase?: string;
  retention_count?: number;
}

function parseBackupType(rawType: string): BackupType {
  if (
    rawType === 'quarter_hourly_local' ||
    rawType === 'hourly_encrypted' ||
    rawType === 'daily_encrypted' ||
    rawType === 'monthly_encrypted' ||
    rawType === 'pre_migration'
  ) {
    return rawType;
  }
  throw new Error(`Invalid backup_type: ${rawType}`);
}

export const coreBackupRunAction = defineAction<BackupRunInput, BackupRecordResult>({
  name: 'core.backup.run',
  module: 'core',
  permissionCode: 'core.backup.manage',
  description: 'Creates an AES-256-GCM encrypted backup with random salt and nonce.',
  supportsIdempotency: true,
  supportsDryRun: true,
  useTransaction: false,
  entityType: 'backups_log',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.backup.run');
    return {
      branch_id: requireString(obj, 'branch_id', 'core.backup.run'),
      backup_type: parseBackupType(requireString(obj, 'backup_type', 'core.backup.run')),
      output_dir: optionalString(obj, 'output_dir'),
      passphrase: optionalString(obj, 'passphrase'),
      retention_count: optionalInt(obj, 'retention_count'),
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    if (ctx.dryRun) {
      return {
        id: 'dry_run_backup',
        branchId: input.branch_id,
        backupType: input.backup_type,
        filePath: '',
        salt: '',
        nonce: '',
        keyFingerprint: '',
        sha256Checksum: '',
        encryptionVerified: true,
        rowCountSnapshot: {},
        prunedIds: [],
        createdAt: new Date().toISOString(),
      };
    }
    return createEncryptedBackup(ctx.db, {
      branchId: input.branch_id,
      backupType: input.backup_type,
      outputDir: input.output_dir,
      passphrase: input.passphrase,
      retentionCount: input.retention_count,
    });
  },
});

export interface ScheduledBackupInput {
  branch_id: string;
  output_dir?: string;
  passphrase?: string;
  retention_count?: number;
}

export const coreBackupRunDailyAction = defineAction<ScheduledBackupInput, BackupRecordResult>({
  name: 'core.backup.runDaily',
  module: 'core',
  permissionCode: 'core.backup.manage',
  description: 'Creates a daily_encrypted AES-256-GCM backup.',
  supportsIdempotency: true,
  supportsDryRun: true,
  useTransaction: false,
  entityType: 'backups_log',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.backup.runDaily');
    return {
      branch_id: requireString(obj, 'branch_id', 'core.backup.runDaily'),
      output_dir: optionalString(obj, 'output_dir'),
      passphrase: optionalString(obj, 'passphrase'),
      retention_count: optionalInt(obj, 'retention_count'),
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    if (ctx.dryRun) {
      return {
        id: 'dry_run_daily_backup',
        branchId: input.branch_id,
        backupType: 'daily_encrypted',
        filePath: '',
        salt: '',
        nonce: '',
        keyFingerprint: '',
        sha256Checksum: '',
        encryptionVerified: true,
        rowCountSnapshot: {},
        prunedIds: [],
        createdAt: new Date().toISOString(),
      };
    }
    return createEncryptedBackup(ctx.db, {
      branchId: input.branch_id,
      backupType: 'daily_encrypted',
      outputDir: input.output_dir,
      passphrase: input.passphrase,
      retentionCount: input.retention_count,
    });
  },
});

export const coreBackupRunMonthlyAction = defineAction<ScheduledBackupInput, BackupRecordResult>({
  name: 'core.backup.runMonthly',
  module: 'core',
  permissionCode: 'core.backup.manage',
  description: 'Creates a monthly_encrypted AES-256-GCM backup.',
  supportsIdempotency: true,
  supportsDryRun: true,
  useTransaction: false,
  entityType: 'backups_log',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.backup.runMonthly');
    return {
      branch_id: requireString(obj, 'branch_id', 'core.backup.runMonthly'),
      output_dir: optionalString(obj, 'output_dir'),
      passphrase: optionalString(obj, 'passphrase'),
      retention_count: optionalInt(obj, 'retention_count'),
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    if (ctx.dryRun) {
      return {
        id: 'dry_run_monthly_backup',
        branchId: input.branch_id,
        backupType: 'monthly_encrypted',
        filePath: '',
        salt: '',
        nonce: '',
        keyFingerprint: '',
        sha256Checksum: '',
        encryptionVerified: true,
        rowCountSnapshot: {},
        prunedIds: [],
        createdAt: new Date().toISOString(),
      };
    }
    return createEncryptedBackup(ctx.db, {
      branchId: input.branch_id,
      backupType: 'monthly_encrypted',
      outputDir: input.output_dir,
      passphrase: input.passphrase,
      retentionCount: input.retention_count,
    });
  },
});

// 17. core.backup.verify
export interface BackupVerifyInput {
  backup_id: string;
  passphrase?: string;
}

export const coreBackupVerifyAction = defineAction<BackupVerifyInput, VerifyBackupResult>({
  name: 'core.backup.verify',
  module: 'core',
  permissionCode: 'core.backup.read',
  description: 'Verifies checksum, non-plaintext header, and optional decryption of a backup file.',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  useTransaction: false,
  entityType: 'backups_log',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.backup.verify');
    return {
      backup_id: requireString(obj, 'backup_id', 'core.backup.verify'),
      passphrase: optionalString(obj, 'passphrase'),
    };
  },
  getEntityId: (input) => input.backup_id,
  handler: (ctx, input) => verifyBackupFile(ctx.db, input.backup_id, input.passphrase),
});

// 18. core.backup.restore
export interface BackupRestoreInput {
  backup_id: string;
  target_path: string;
  restore_device_id: string;
  passphrase?: string;
}

export const coreBackupRestoreAction = defineAction<BackupRestoreInput, RestoreBackupResult>({
  name: 'core.backup.restore',
  module: 'core',
  permissionCode: 'core.backup.restore',
  description: 'Decrypts and restores an encrypted backup file and validates integrity_check.',
  supportsIdempotency: true,
  supportsDryRun: true,
  useTransaction: false,
  entityType: 'backups_log',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.backup.restore');
    return {
      backup_id: requireString(obj, 'backup_id', 'core.backup.restore'),
      target_path: requireString(obj, 'target_path', 'core.backup.restore'),
      restore_device_id: requireString(obj, 'restore_device_id', 'core.backup.restore'),
      passphrase: optionalString(obj, 'passphrase'),
    };
  },
  getEntityId: (input) => input.backup_id,
  handler: (ctx, input) => {
    if (ctx.dryRun) {
      return {
        backupId: input.backup_id,
        targetPath: input.target_path,
        restoreDeviceId: input.restore_device_id,
        integrityCheck: 'dry_run',
        verifiedRestore: false,
        restoreDurationMs: 0,
      };
    }
    return restoreEncryptedBackup(ctx.db, {
      backupId: input.backup_id,
      targetPath: input.target_path,
      restoreDeviceId: input.restore_device_id,
      passphrase: input.passphrase,
    });
  },
});
