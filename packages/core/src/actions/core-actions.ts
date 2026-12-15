import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  createEncryptedBackup,
  restoreEncryptedBackup,
  verifyBackupDeep,
  verifyBackupFile,
  type BackupRecordResult,
  type BackupType,
  type DeepVerifyBackupResult,
  type RestoreBackupResult,
  type VerifyBackupResult,
} from '../backup-engine.js';
import {
  getBackupSchedulerStatus,
  readBackupScheduleConfig,
  saveBackupScheduleConfig,
  type BackupScheduleConfig,
  type BackupSchedulerRuntimeStatus,
} from '../backup-scheduler.js';
import { defineAction } from '../define-action.js';
import {
  replayDeadLetterEvents,
  type ReplayDeadLetterResult,
} from '../outbox-recovery.js';
import {
  clearUserPinLockoutMirror,
  computeLockoutPolicy,
  getEffectiveUserLockoutState,
  hashPinOrPassword,
  sha256Hex,
  verifyDbUserPinWithLockout,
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
    const pinCode = requireString(obj, 'pin_code', 'core.user.create');
    if (pinCode.length < 4 || pinCode.length > 16) {
      throw new Error('core.user.create.pin_code must be between 4 and 16 characters');
    }
    return {
      id: optionalString(obj, 'id'),
      organization_id: requireString(obj, 'organization_id', 'core.user.create'),
      branch_id: optionalString(obj, 'branch_id'),
      name: requireString(obj, 'name', 'core.user.create'),
      email: optionalString(obj, 'email'),
      password: optionalString(obj, 'password'),
      role_id: requireString(obj, 'role_id', 'core.user.create'),
      pin_code: pinCode,
    };
  },
  getEntityId: (_input, output) => output.id,
  handler: (ctx, input) => {
    if (ctx.actorType === 'user') {
      const actor = resolveActorRoleAndBranch(ctx.db, ctx.actorId);
      if (!actor) {
        throw new Error('RBAC_DENIED: unknown actor');
      }
      if (input.role_id === 'role_ai_agent') {
        throw new Error('INVALID_ROLE_ASSIGNMENT: cannot assign role_ai_agent to human staff');
      }
      if (input.role_id === 'role_owner' && actor.role_code !== 'owner') {
        throw new Error('RBAC_DENIED: OWNER_ROLE_REQUIRED to create an owner user');
      }
      if (actor.role_code !== 'owner' && actor.branch_id) {
        if (!input.branch_id || input.branch_id !== actor.branch_id) {
          throw new Error('RBAC_DENIED: CROSS_BRANCH_USER_MANAGE_DENIED');
        }
      }
    }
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
    if (user.role_id === 'role_ai_agent') {
      throw new Error('RBAC_DENIED: ai_agent service accounts cannot authenticate via PIN');
    }

    const device = ctx.db
      .prepare('SELECT id, is_active FROM devices WHERE id = ?')
      .get(input.device_id) as { id: string; is_active: number } | undefined;
    if (!device || device.is_active !== 1) {
      throw new Error(`Device not found or inactive: ${input.device_id}`);
    }

    const nowMs = input.now_ms ?? Date.now();
    const effectiveLockout = getEffectiveUserLockoutState(
      ctx.db,
      user.id,
      user.pin_failed_attempts,
      user.pin_locked_until,
    );
    if (effectiveLockout.lockedUntilMs !== null && effectiveLockout.lockedUntilMs > nowMs) {
      const currentPolicy = computeLockoutPolicy(effectiveLockout.failedAttempts, nowMs);
      return {
        authenticated: false,
        user_id: user.id,
        device_id: input.device_id,
        role_id: user.role_id,
        failed_attempts: effectiveLockout.failedAttempts,
        locked: true,
        locked_until: new Date(effectiveLockout.lockedUntilMs).toISOString(),
        lockout_tier: currentPolicy.tier,
        reason: 'ACCOUNT_LOCKED',
      };
    }

    const matched = verifyPinOrPassword(input.pin_code, user.pin_code_hash);
    if (matched) {
      clearUserPinLockoutMirror(ctx.db, user.id);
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

    verifyDbUserPinWithLockout(ctx.db, {
      userId: input.manager_user_id,
      rawPin: input.manager_pin,
      errorPrefix: 'RBAC_OVERRIDE_DENIED',
    });

    if (input.target_user_id) {
      const target = ctx.db
        .prepare('SELECT id FROM users WHERE id = ?')
        .get(input.target_user_id) as { id: string } | undefined;
      if (!target) {
        throw new Error(`Target user not found: ${input.target_user_id}`);
      }
      clearUserPinLockoutMirror(ctx.db, input.target_user_id);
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
  action_name?: string;
  actor_type?: 'user' | 'ai_agent' | 'system';
  actor_id?: string;
  entity_type?: string;
  limit: number;
  offset: number;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor_type: string;
  actor_id: string | null;
  action_name: string;
  entity_type: string;
  entity_id: string;
  reason: string | null;
  override_by_user_id: string | null;
  idempotency_key: string;
}

export interface AuditListOutput {
  count: number;
  total_count: number;
  limit: number;
  offset: number;
  entries: AuditLogEntry[];
}

export const coreAuditListAction = defineAction<AuditListInput, AuditListOutput>({
  name: 'core.audit.list',
  module: 'core',
  permissionCode: 'core.audit.read',
  description: 'Lists audit_logs entries with pagination and optional date/action/actor filters.',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'audit_logs',
  validate: (raw) => {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.audit.list');
    const rawLimit = optionalInt(obj, 'limit') ?? 100;
    const rawOffset = optionalInt(obj, 'offset') ?? 0;
    const rawActorType = optionalString(obj, 'actor_type');
    let actorType: 'user' | 'ai_agent' | 'system' | undefined;
    if (rawActorType !== undefined) {
      if (rawActorType !== 'user' && rawActorType !== 'ai_agent' && rawActorType !== 'system') {
        throw new Error('actor_type must be user, ai_agent, or system');
      }
      actorType = rawActorType;
    }
    return {
      branch_id: optionalString(obj, 'branch_id'),
      from_date: optionalString(obj, 'from_date'),
      to_date: optionalString(obj, 'to_date'),
      action_name: optionalString(obj, 'action_name'),
      actor_type: actorType,
      actor_id: optionalString(obj, 'actor_id'),
      entity_type: optionalString(obj, 'entity_type'),
      limit: Math.max(1, Math.min(500, rawLimit)),
      offset: Math.max(0, rawOffset),
    };
  },
  getEntityId: () => 'audit_logs_query',
  handler: (ctx, input) => {
    let effectiveBranchId = input.branch_id;
    if (ctx.actorType === 'user') {
      const actor = resolveActorRoleAndBranch(ctx.db, ctx.actorId ?? null);
      if (!actor) {
        throw new Error('RBAC_DENIED: active user required for core.audit.list');
      }
      if (actor.role_code !== 'owner' && actor.role_code !== 'accountant') {
        if (!actor.branch_id) {
          throw new Error(
            `RBAC_DENIED: role '${actor.role_code}' without branch scope cannot list company-wide audit logs`,
          );
        }
        if (input.branch_id && input.branch_id !== actor.branch_id) {
          throw new Error(
            `CROSS_BRANCH_DENIED: role '${actor.role_code}' cannot read audit logs for branch '${input.branch_id}'`,
          );
        }
        effectiveBranchId = actor.branch_id;
      }
    }

    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (effectiveBranchId) {
      clauses.push('COALESCE(d.branch_id, u.branch_id) = ?');
      params.push(effectiveBranchId);
    }
    if (input.from_date) {
      clauses.push('audit_logs.timestamp >= ?');
      params.push(input.from_date);
    }
    if (input.to_date) {
      clauses.push('audit_logs.timestamp <= ?');
      params.push(input.to_date);
    }
    if (input.action_name) {
      clauses.push('audit_logs.action_name = ?');
      params.push(input.action_name);
    }
    if (input.actor_type) {
      clauses.push('audit_logs.actor_type = ?');
      params.push(input.actor_type);
    }
    if (input.actor_id) {
      clauses.push('audit_logs.actor_id = ?');
      params.push(input.actor_id);
    }
    if (input.entity_type) {
      clauses.push('audit_logs.entity_type = ?');
      params.push(input.entity_type);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const joinSql = effectiveBranchId
      ? 'LEFT JOIN devices d ON d.id = audit_logs.device_id LEFT JOIN users u ON u.id = audit_logs.actor_id'
      : '';
    const countRow = ctx.db
      .prepare(`SELECT COUNT(*) AS cnt FROM audit_logs ${joinSql} ${whereSql}`)
      .get(...params) as { cnt: number } | undefined;
    const totalCount = Number(countRow?.cnt ?? 0);

    const entries = ctx.db
      .prepare(
        `SELECT audit_logs.id, audit_logs.timestamp, audit_logs.actor_type, audit_logs.actor_id,
                audit_logs.action_name, audit_logs.entity_type, audit_logs.entity_id,
                audit_logs.reason, audit_logs.override_by_user_id, audit_logs.idempotency_key
         FROM audit_logs
         ${joinSql}
         ${whereSql}
         ORDER BY audit_logs.rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, input.limit, input.offset) as unknown as AuditLogEntry[];
    return {
      count: entries.length,
      total_count: totalCount,
      limit: input.limit,
      offset: input.offset,
      entries,
    };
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
  subject_user_id?: string | null;
  auth_session_id?: string | null;
  deployment_mode?: 'hub' | 'terminal';
}

export interface McpTokenIssueOutput {
  token_id: string;
  token: string;
  branch_id: string;
  all_branches: boolean;
  label: string | null;
  subject_user_id: string | null;
  deployment_mode: 'hub' | 'terminal';
  expires_at: string;
  created_at: string;
}

/**
 * Revokes all active MCP bearer tokens bound to a web session (`auth_session_id`)
 * or a human user (`subject_user_id`), and disables their service accounts immediately.
 */
export function revokeMcpTokensForSessionOrUser(
  db: DatabaseSync,
  options: {
    authSessionId?: string | null;
    subjectUserId?: string | null;
    reason?: string;
  },
): number {
  const targetSession = options.authSessionId?.trim() || null;
  const targetUser = options.subjectUserId?.trim() || null;
  if (!targetSession && !targetUser) {
    return 0;
  }

  const activeRows = db
    .prepare(
      `SELECT id, issued_by_user_id
       FROM mcp_tokens
       WHERE revoked_at IS NULL`,
    )
    .all() as Array<{ id: string; issued_by_user_id: string }>;

  if (activeRows.length === 0) {
    return 0;
  }

  const metaRows = db
    .prepare("SELECT key, value_json FROM settings WHERE key LIKE 'mcp_token_meta:%'")
    .all() as Array<{ key: string; value_json: string }>;
  const metaMap = new Map<
    string,
    { subject_user_id?: string | null; auth_session_id?: string | null }
  >();
  for (const m of metaRows) {
    const id = m.key.slice('mcp_token_meta:'.length);
    try {
      metaMap.set(
        id,
        JSON.parse(m.value_json) as {
          subject_user_id?: string | null;
          auth_session_id?: string | null;
        },
      );
    } catch {
      // ignore invalid JSON
    }
  }

  const nowIso = new Date().toISOString();
  const reason = options.reason ?? 'session_or_user_revoked';
  const revokeStmt = db.prepare(
    'UPDATE mcp_tokens SET revoked_at = ?, revoke_reason = ? WHERE id = ? AND revoked_at IS NULL',
  );
  const disableSvcStmt = db.prepare(
    "UPDATE users SET is_active = 0 WHERE id = ? AND role_id = 'role_ai_agent'",
  );

  let revokedCount = 0;
  for (const row of activeRows) {
    const meta = metaMap.get(row.id);
    const metaSession =
      typeof meta?.auth_session_id === 'string' ? meta.auth_session_id.trim() : null;
    const metaUser =
      typeof meta?.subject_user_id === 'string' ? meta.subject_user_id.trim() : null;
    const sessionMatch = targetSession !== null && metaSession === targetSession;
    const userMatch =
      targetUser !== null &&
      (metaUser === targetUser || (metaUser === null && row.issued_by_user_id === targetUser));
    if (sessionMatch || userMatch) {
      const res = revokeStmt.run(nowIso, reason, row.id);
      if (Number(res.changes) > 0) {
        revokedCount += 1;
      }
      disableSvcStmt.run(`mcp_token:${row.id}`);
    }
  }

  return revokedCount;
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

/**
 * Ensures a non-login `role_ai_agent` service-account row exists in `users` so `audit_logs.actor_id`
 * records real MCP token identities (`mcp_token:<id>`) while strictly satisfying SQLite foreign keys
 * without touching the 61-table DDL.
 */
export function ensureAiAgentServiceAccount(
  db: DatabaseSync,
  params: { actorId: string; branchId?: string | null; label?: string | null },
): string {
  const existing = db
    .prepare('SELECT id FROM users WHERE id = ?')
    .get(params.actorId) as { id: string } | undefined;
  if (existing) {
    return existing.id;
  }

  let orgId = 'org_default';
  if (params.branchId) {
    const br = db
      .prepare('SELECT organization_id FROM branches WHERE id = ?')
      .get(params.branchId) as { organization_id: string } | undefined;
    if (br?.organization_id) {
      orgId = br.organization_id;
    }
  } else {
    const org = db.prepare('SELECT id FROM organizations LIMIT 1').get() as { id: string } | undefined;
    if (org?.id) {
      orgId = org.id;
    }
  }

  const displayName = params.label?.trim()
    ? `AI Agent (${params.label.trim()})`
    : `AI Agent (${params.actorId})`;
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT OR IGNORE INTO users (
       id, organization_id, branch_id, name, email, password_hash,
       pin_code_hash, pin_failed_attempts, pin_locked_until, role_id, is_active, created_at
     ) VALUES (?, ?, ?, ?, NULL, NULL, '!disabled_ai_agent_service_account!', 0, NULL, 'role_ai_agent', 1, ?)`,
  ).run(params.actorId, orgId, params.branchId ?? null, displayName, nowIso);

  return params.actorId;
}

export const coreMcpTokenIssueAction = defineAction<McpTokenIssueInput, McpTokenIssueOutput>({
  name: 'core.mcpToken.issue',
  module: 'core',
  permissionCode: 'core.mcp.manage',
  description: 'Issues a revocable hashed MCP bearer token with an expiration TTL and branch isolation scope.',
  inputSchema: {
    type: 'object',
    properties: {
      branch_id: { type: 'string' },
      ttl_hours: { type: 'integer' },
      all_branches: { type: 'boolean' },
      label: { type: 'string' },
      subject_user_id: { type: 'string' },
      auth_session_id: { type: 'string' },
      deployment_mode: { type: 'string', enum: ['hub', 'terminal'] },
    },
    required: ['branch_id', 'ttl_hours'],
    additionalProperties: true,
  },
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
    const rawDeploy = optionalString(obj, 'deployment_mode');
    const deploymentMode: 'hub' | 'terminal' = rawDeploy === 'terminal' ? 'terminal' : 'hub';
    return {
      branch_id: requireString(obj, 'branch_id', 'core.mcpToken.issue'),
      ttl_hours: ttlHours,
      issued_by_user_id: optionalString(obj, 'issued_by_user_id') ?? 'user_owner_default',
      all_branches: allBranches,
      label: optionalString(obj, 'label'),
      subject_user_id: optionalString(obj, 'subject_user_id') ?? null,
      auth_session_id: optionalString(obj, 'auth_session_id') ?? null,
      deployment_mode: deploymentMode,
    };
  },
  getEntityId: (_input, output) => output.token_id,
  handler: (ctx, input) => {
    let effectiveIssuedBy = input.issued_by_user_id;
    let effectiveSubjectUserId = input.subject_user_id ?? null;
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
      if (
        actor.role_code !== 'owner' &&
        effectiveSubjectUserId &&
        effectiveSubjectUserId !== ctx.actorId
      ) {
        throw new Error('RBAC_DENIED: cannot issue MCP token on behalf of another user');
      }
      effectiveIssuedBy = ctx.actorId;
      effectiveSubjectUserId = effectiveSubjectUserId ?? ctx.actorId;
    }

    const tokenId = `mcp_${crypto.randomUUID()}`;
    const rawToken = `nxm_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = sha256Hex(rawToken);
    const createdAtMs = Date.now();
    const createdAt = new Date(createdAtMs).toISOString();
    const expiresAt = new Date(createdAtMs + input.ttl_hours * 3600_000).toISOString();
    const allBranches = Boolean(input.all_branches);
    const label = input.label ?? null;
    const deploymentMode: 'hub' | 'terminal' = input.deployment_mode ?? 'hub';
    const authSessionId = input.auth_session_id ?? null;

    ctx.db
      .prepare(
        `INSERT INTO mcp_tokens (
          id, token_hash, branch_id, issued_by_user_id, expires_at, revoked_at, revoke_reason, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(tokenId, tokenHash, input.branch_id, effectiveIssuedBy, expiresAt, createdAt);

    ensureAiAgentServiceAccount(ctx.db, {
      actorId: `mcp_token:${tokenId}`,
      branchId: input.branch_id,
      label,
    });

    if (
      allBranches ||
      label !== null ||
      effectiveSubjectUserId !== null ||
      authSessionId !== null ||
      deploymentMode !== 'hub'
    ) {
      ctx.db
        .prepare(
          `INSERT INTO settings (key, branch_id, value_json, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        )
        .run(
          `mcp_token_meta:${tokenId}`,
          input.branch_id,
          JSON.stringify({
            all_branches: allBranches,
            label,
            subject_user_id: effectiveSubjectUserId,
            auth_session_id: authSessionId,
            deployment_mode: deploymentMode,
          }),
          createdAt,
        );
    }

    return {
      token_id: tokenId,
      token: rawToken,
      branch_id: input.branch_id,
      all_branches: allBranches,
      label,
      subject_user_id: effectiveSubjectUserId,
      deployment_mode: deploymentMode,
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
    let selfUserOnlyId: string | null = null;
    if (ctx.actorType === 'user' && ctx.actorId) {
      const actor = resolveActorRoleAndBranch(ctx.db, ctx.actorId);
      if (!actor) {
        throw new Error('RBAC_DENIED: unknown actor');
      }
      if (actor.role_code !== 'owner') {
        excludeAllBranches = true;
        if (actor.branch_id) {
          if (input.branch_id && input.branch_id !== actor.branch_id) {
            throw new Error('RBAC_DENIED: CROSS_BRANCH_TOKEN_DENIED');
          }
          restrictedBranchId = actor.branch_id;
        } else {
          if (input.branch_id) {
            throw new Error('RBAC_DENIED: CROSS_BRANCH_TOKEN_DENIED');
          }
          selfUserOnlyId = ctx.actorId;
        }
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
      .filter((t) => !(excludeAllBranches && t.all_branches))
      .filter((t) => !selfUserOnlyId || t.issued_by_user_id === selfUserOnlyId);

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
    ctx.db
      .prepare("UPDATE users SET is_active = 0 WHERE id = ? AND role_id = 'role_ai_agent'")
      .run(`mcp_token:${input.token_id}`);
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
  deep?: boolean;
}

export const coreBackupVerifyAction = defineAction<
  BackupVerifyInput,
  VerifyBackupResult | DeepVerifyBackupResult
>({
  name: 'core.backup.verify',
  module: 'core',
  permissionCode: 'core.backup.read',
  additionalPermissionCodes: ['accounting.reports.read'],
  description: 'Verifies checksum, non-plaintext header, decryption, and optional isolated SQLite integrity of a backup file.',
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
      deep: optionalBoolean(obj, 'deep'),
    };
  },
  getEntityId: (input) => input.backup_id,
  handler: (ctx, input) => {
    if (ctx.actorType === 'user') {
      const actor = resolveActorRoleAndBranch(ctx.db, ctx.actorId ?? null);
      if (!actor) {
        throw new Error('RBAC_DENIED: active user required for core.backup.verify');
      }
      if (actor.role_code !== 'owner' && actor.role_code !== 'accountant') {
        const bkpRow = ctx.db
          .prepare('SELECT branch_id FROM backups_log WHERE id = ?')
          .get(input.backup_id) as { branch_id: string } | undefined;
        if (!bkpRow) {
          throw new Error(`BACKUP_NOT_FOUND: '${input.backup_id}'`);
        }
        if (!actor.branch_id || bkpRow.branch_id !== actor.branch_id) {
          throw new Error(
            `CROSS_BRANCH_DENIED: backup '${input.backup_id}' belongs to branch '${bkpRow.branch_id}'`,
          );
        }
      }
    }
    return input.deep
      ? verifyBackupDeep(ctx.db, input.backup_id, input.passphrase)
      : verifyBackupFile(ctx.db, input.backup_id, input.passphrase);
  },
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

// ============================================================
// 19. core.branch.update (Audited Branch Edit + Last-Branch Protection)
// ============================================================
export interface BranchUpdateInput {
  branch_id: string;
  name?: string;
  address?: string | null;
  phone?: string | null;
  drawer_expense_max_piasters?: number;
  cashier_max_shift_discount_piasters?: number;
  shift_shortage_tolerance_piasters?: number;
  is_active?: 0 | 1;
}

export interface BranchUpdateOutput {
  id: string;
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  drawer_expense_max_piasters: number;
  cashier_max_shift_discount_piasters: number;
  shift_shortage_tolerance_piasters: number;
  is_active: number;
}

export const coreBranchUpdateAction = defineAction<BranchUpdateInput, BranchUpdateOutput>({
  name: 'core.branch.update',
  module: 'core',
  permissionCode: 'core.branch.manage',
  description: 'Updates branch profile, operational limits, or active status with last-branch protection.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'branches',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.branch.update');
    const branchId = requireString(obj, 'branch_id', 'core.branch.update');
    const isActiveRaw = obj['is_active'];
    let isActive: 0 | 1 | undefined;
    if (isActiveRaw !== undefined && isActiveRaw !== null) {
      isActive =
        isActiveRaw === true || isActiveRaw === 1 || isActiveRaw === '1' ? 1 : 0;
    }
    const addressRaw = obj['address'];
    const phoneRaw = obj['phone'];
    return {
      branch_id: branchId,
      name: optionalString(obj, 'name'),
      address:
        addressRaw === null
          ? null
          : typeof addressRaw === 'string'
            ? addressRaw.trim() || null
            : undefined,
      phone:
        phoneRaw === null
          ? null
          : typeof phoneRaw === 'string'
            ? phoneRaw.trim() || null
            : undefined,
      drawer_expense_max_piasters: optionalInt(obj, 'drawer_expense_max_piasters'),
      cashier_max_shift_discount_piasters: optionalInt(obj, 'cashier_max_shift_discount_piasters'),
      shift_shortage_tolerance_piasters: optionalInt(obj, 'shift_shortage_tolerance_piasters'),
      is_active: isActive,
    };
  },
  getEntityId: (input) => input.branch_id,
  handler: (ctx, input) => {
    const current = ctx.db
      .prepare(
        `SELECT id, code, name, address, phone, drawer_expense_max_piasters,
                cashier_max_shift_discount_piasters, shift_shortage_tolerance_piasters, is_active
         FROM branches WHERE id = ?`,
      )
      .get(input.branch_id) as unknown as BranchUpdateOutput | undefined;
    if (!current) {
      throw new Error(`BRANCH_NOT_FOUND: '${input.branch_id}'`);
    }

    const nextActive = input.is_active !== undefined ? input.is_active : current.is_active;
    if (current.is_active === 1 && nextActive === 0) {
      const cntRow = ctx.db
        .prepare('SELECT COUNT(*) AS cnt FROM branches WHERE is_active = 1')
        .get() as { cnt: number } | undefined;
      if (Number(cntRow?.cnt ?? 0) <= 1) {
        throw new Error('LAST_ACTIVE_BRANCH_PROTECTED: cannot deactivate the last active branch');
      }
    }

    const nextName = input.name ?? current.name;
    const nextAddress = input.address !== undefined ? input.address : current.address;
    const nextPhone = input.phone !== undefined ? input.phone : current.phone;
    const nextDrawerMax = Math.max(
      0,
      input.drawer_expense_max_piasters ?? current.drawer_expense_max_piasters,
    );
    const nextDiscountMax = Math.max(
      0,
      input.cashier_max_shift_discount_piasters ?? current.cashier_max_shift_discount_piasters,
    );
    const nextTolerance = Math.max(
      0,
      input.shift_shortage_tolerance_piasters ?? current.shift_shortage_tolerance_piasters,
    );

    ctx.db
      .prepare(
        `UPDATE branches
         SET name = ?, address = ?, phone = ?,
             drawer_expense_max_piasters = ?,
             cashier_max_shift_discount_piasters = ?,
             shift_shortage_tolerance_piasters = ?,
             is_active = ?
         WHERE id = ?`,
      )
      .run(
        nextName,
        nextAddress,
        nextPhone,
        nextDrawerMax,
        nextDiscountMax,
        nextTolerance,
        nextActive,
        input.branch_id,
      );

    return {
      id: current.id,
      code: current.code,
      name: nextName,
      address: nextAddress,
      phone: nextPhone,
      drawer_expense_max_piasters: nextDrawerMax,
      cashier_max_shift_discount_piasters: nextDiscountMax,
      shift_shortage_tolerance_piasters: nextTolerance,
      is_active: nextActive,
    };
  },
});

// ============================================================
// 20. core.user.update (Audited Staff Edit + PIN Reset + Last-Owner Guard)
// ============================================================
export interface UserUpdateInput {
  user_id: string;
  name?: string;
  role_id?: string;
  branch_id?: string | null;
  pin_code?: string;
  is_active?: 0 | 1;
}

export interface UserUpdateOutput {
  id: string;
  name: string;
  role_id: string;
  branch_id: string | null;
  is_active: number;
  pin_updated: boolean;
}

export const coreUserUpdateAction = defineAction<UserUpdateInput, UserUpdateOutput>({
  name: 'core.user.update',
  module: 'core',
  permissionCode: 'core.user.manage',
  description:
    'Updates staff profile, role, branch assignment, active status, or Argon2id PIN with last-owner protection.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'users',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.user.update');
    const userId = requireString(obj, 'user_id', 'core.user.update');
    const isActiveRaw = obj['is_active'];
    let isActive: 0 | 1 | undefined;
    if (isActiveRaw !== undefined && isActiveRaw !== null) {
      isActive =
        isActiveRaw === true || isActiveRaw === 1 || isActiveRaw === '1' ? 1 : 0;
    }
    const pinRaw = optionalString(obj, 'pin_code');
    if (pinRaw !== undefined && (pinRaw.length < 4 || pinRaw.length > 16)) {
      throw new Error('core.user.update.pin_code must be between 4 and 16 characters');
    }
    const branchRaw = obj['branch_id'];
    return {
      user_id: userId,
      name: optionalString(obj, 'name'),
      role_id: optionalString(obj, 'role_id'),
      branch_id:
        branchRaw === null
          ? null
          : typeof branchRaw === 'string'
            ? branchRaw.trim() || null
            : undefined,
      pin_code: pinRaw,
      is_active: isActive,
    };
  },
  getEntityId: (input) => input.user_id,
  handler: (ctx, input) => {
    const current = ctx.db
      .prepare('SELECT id, name, role_id, branch_id, is_active FROM users WHERE id = ?')
      .get(input.user_id) as unknown as
      | { id: string; name: string; role_id: string; branch_id: string | null; is_active: number }
      | undefined;
    if (!current) {
      throw new Error(`USER_NOT_FOUND: '${input.user_id}'`);
    }
    if (current.role_id === 'role_ai_agent') {
      throw new Error('AI_SERVICE_ACCOUNT_IMMUTABLE: cannot edit service account via core.user.update');
    }

    const nextRoleId = input.role_id ?? current.role_id;
    if (nextRoleId === 'role_ai_agent') {
      throw new Error('INVALID_ROLE_ASSIGNMENT: cannot assign role_ai_agent to human staff');
    }
    const roleExists = ctx.db.prepare('SELECT id FROM roles WHERE id = ?').get(nextRoleId);
    if (!roleExists) {
      throw new Error(`ROLE_NOT_FOUND: '${nextRoleId}'`);
    }

    const nextActive = input.is_active !== undefined ? input.is_active : current.is_active;
    const nextBranchId = input.branch_id !== undefined ? input.branch_id : current.branch_id;

    if (ctx.actorType === 'user') {
      const actor = resolveActorRoleAndBranch(ctx.db, ctx.actorId);
      if (!actor) {
        throw new Error('RBAC_DENIED: unknown actor');
      }
      if (actor.role_code !== 'owner') {
        if (current.role_id === 'role_owner') {
          throw new Error('RBAC_DENIED: OWNER_ROLE_REQUIRED to modify an owner account');
        }
        if (nextRoleId === 'role_owner') {
          throw new Error('RBAC_DENIED: OWNER_ROLE_REQUIRED to assign owner role');
        }
        if (
          actor.branch_id &&
          (current.branch_id !== actor.branch_id || nextBranchId !== actor.branch_id)
        ) {
          throw new Error('RBAC_DENIED: CROSS_BRANCH_USER_MANAGE_DENIED');
        }
      }
    }

    const wasActiveOwner = current.role_id === 'role_owner' && current.is_active === 1;
    const willBeActiveOwner = nextRoleId === 'role_owner' && nextActive === 1;
    if (wasActiveOwner && !willBeActiveOwner) {
      const ownerCnt = ctx.db
        .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role_id = 'role_owner' AND is_active = 1")
        .get() as { cnt: number } | undefined;
      if (Number(ownerCnt?.cnt ?? 0) <= 1) {
        throw new Error(
          'LAST_ACTIVE_OWNER_PROTECTED: cannot deactivate or demote the last active owner',
        );
      }
    }

    const nextName = input.name ?? current.name;
    const pinUpdated = Boolean(input.pin_code);

    if (input.pin_code) {
      clearUserPinLockoutMirror(ctx.db, input.user_id);
      const nextHash = hashPinOrPassword(input.pin_code);
      ctx.db
        .prepare(
          `UPDATE users
           SET name = ?, role_id = ?, branch_id = ?, is_active = ?,
               pin_code_hash = ?, pin_failed_attempts = 0, pin_locked_until = NULL
           WHERE id = ?`,
        )
        .run(nextName, nextRoleId, nextBranchId, nextActive, nextHash, input.user_id);
    } else {
      ctx.db
        .prepare(
          `UPDATE users
           SET name = ?, role_id = ?, branch_id = ?, is_active = ?
           WHERE id = ?`,
        )
        .run(nextName, nextRoleId, nextBranchId, nextActive, input.user_id);
    }

    if (nextActive === 0) {
      revokeMcpTokensForSessionOrUser(ctx.db, {
        subjectUserId: input.user_id,
        reason: 'user_deactivated',
      });
    }

    return {
      id: current.id,
      name: nextName,
      role_id: nextRoleId,
      branch_id: nextBranchId,
      is_active: nextActive,
      pin_updated: pinUpdated,
    };
  },
});

// ============================================================
// 21 & 22. Extensible Print Template Engine & Branch Letterhead
// ============================================================
export type PrintPaperWidth = '80mm' | '58mm' | 'A4';
export type PrintTemplateKind =
  | 'customer_receipt'
  | 'delivery_receipt'
  | 'kitchen_ticket'
  | 'daily_close'
  | 'a4_invoice';

export interface BranchLetterheadConfig {
  branch_id: string;
  display_name: string;
  logo_url: string;
  show_logo: boolean;
  phone: string;
  address: string;
  tax_id: string;
  footer_note: string;
  default_paper_width: PrintPaperWidth;
  default_delivery_fee_piasters?: number;
}

export interface ReceiptTemplateDefinition {
  id: string;
  name_ar: string;
  kind: PrintTemplateKind;
  paper_width: PrintPaperWidth;
  header_title_ar: string;
  return_title_ar: string;
  show_logo: boolean;
  show_prices: boolean;
  show_customer: boolean;
  show_vat: boolean;
  show_cashier: boolean;
  footer_text: string;
  is_builtin: boolean;
  is_default: boolean;
}

export const DEFAULT_ARABIC_PRINT_TEMPLATES: readonly ReceiptTemplateDefinition[] = [
  {
    id: 'thermal_80_customer',
    name_ar: 'إيصال عميل حراري 80mm',
    kind: 'customer_receipt',
    paper_width: '80mm',
    header_title_ar: 'إيصال مبيعات',
    return_title_ar: 'إشعار مرتجع',
    show_logo: true,
    show_prices: true,
    show_customer: true,
    show_vat: true,
    show_cashier: true,
    footer_text: 'شكراً لزيارتكم — Powered by ©Nex Solutions',
    is_builtin: true,
    is_default: true,
  },
  {
    id: 'thermal_80_delivery',
    name_ar: 'إيصال دليفري حراري 80mm',
    kind: 'delivery_receipt',
    paper_width: '80mm',
    header_title_ar: 'طلب توصيل (دليفري)',
    return_title_ar: 'إشعار مرتجع دليفري',
    show_logo: true,
    show_prices: true,
    show_customer: true,
    show_vat: true,
    show_cashier: true,
    footer_text: 'يرجى مراجعة الطلب عند الاستلام — Powered by ©Nex Solutions',
    is_builtin: true,
    is_default: true,
  },
  {
    id: 'thermal_80_kitchen',
    name_ar: 'بون تحضير مطبخ / بار 80mm',
    kind: 'kitchen_ticket',
    paper_width: '80mm',
    header_title_ar: 'بون تحضير',
    return_title_ar: 'إلغاء تحضير',
    show_logo: false,
    show_prices: false,
    show_customer: false,
    show_vat: false,
    show_cashier: true,
    footer_text: 'NexKitchen — Powered by ©Nex Solutions',
    is_builtin: true,
    is_default: true,
  },
  {
    id: 'thermal_80_daily_close',
    name_ar: 'تقرير إغلاق وردية / يوم 80mm',
    kind: 'daily_close',
    paper_width: '80mm',
    header_title_ar: 'تقرير إغلاق الوردية',
    return_title_ar: 'تقرير إغلاق الوردية',
    show_logo: true,
    show_prices: true,
    show_customer: false,
    show_vat: true,
    show_cashier: true,
    footer_text: 'معتمد محاسبياً — Powered by ©Nex Solutions',
    is_builtin: true,
    is_default: true,
  },
  {
    id: 'a4_invoice',
    name_ar: 'فاتورة رسمية A4',
    kind: 'a4_invoice',
    paper_width: 'A4',
    header_title_ar: 'فاتورة ضريبية مبسطة',
    return_title_ar: 'إشعار دائن / مرتجع',
    show_logo: true,
    show_prices: true,
    show_customer: true,
    show_vat: true,
    show_cashier: true,
    footer_text: 'Powered by ©Nex Solutions',
    is_builtin: true,
    is_default: true,
  },
];

export interface PrintTemplateListOutput {
  branch_id: string;
  letterhead: BranchLetterheadConfig;
  templates: ReceiptTemplateDefinition[];
}

function loadPrintConfigForBranch(db: DatabaseSync, branchId: string): PrintTemplateListOutput {
  const org = db
    .prepare('SELECT name FROM organizations LIMIT 1')
    .get() as { name: string } | undefined;
  const branch = db
    .prepare('SELECT id, name, address, phone FROM branches WHERE id = ?')
    .get(branchId) as
    | { id: string; name: string; address: string | null; phone: string | null }
    | undefined;

  const defaultLetterhead: BranchLetterheadConfig = {
    branch_id: branchId,
    display_name: branch?.name ? `${org?.name ?? 'NexCore'} — ${branch.name}` : (org?.name ?? 'NexCore'),
    logo_url: '/brand/nc-logo-dark.png',
    show_logo: true,
    phone: branch?.phone ?? '',
    address: branch?.address ?? '',
    tax_id: '',
    footer_note: 'شكراً لتعاملكم معنا',
    default_paper_width: '80mm',
    default_delivery_fee_piasters: 0,
  };

  const lhRow = db
    .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
    .get(`print_letterhead:${branchId}`, branchId) as { value_json: string } | undefined;

  let letterhead = defaultLetterhead;
  if (lhRow) {
    try {
      const parsed = JSON.parse(lhRow.value_json) as Partial<BranchLetterheadConfig>;
      letterhead = { ...defaultLetterhead, ...parsed, branch_id: branchId };
    } catch {
      // Fallback to default letterhead
    }
  }

  const tplMap = new Map<string, ReceiptTemplateDefinition>();
  for (const builtin of DEFAULT_ARABIC_PRINT_TEMPLATES) {
    tplMap.set(builtin.id, { ...builtin });
  }

  const customRow = db
    .prepare("SELECT value_json FROM settings WHERE key = 'print_templates:registry' AND branch_id = 'GLOBAL'")
    .get() as { value_json: string } | undefined;

  if (customRow) {
    try {
      const parsed = JSON.parse(customRow.value_json) as ReceiptTemplateDefinition[];
      if (Array.isArray(parsed)) {
        for (const tpl of parsed) {
          if (tpl && typeof tpl.id === 'string' && tpl.id.trim()) {
            const base = tplMap.get(tpl.id);
            tplMap.set(tpl.id, base ? { ...base, ...tpl, is_builtin: base.is_builtin } : { ...tpl, is_builtin: false });
          }
        }
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  return {
    branch_id: branchId,
    letterhead,
    templates: Array.from(tplMap.values()),
  };
}

export const corePrintTemplateListAction = defineAction<
  { branch_id?: string },
  PrintTemplateListOutput
>({
  name: 'core.printTemplate.list',
  module: 'core',
  permissionCode: 'pos.order.read',
  description: 'Returns branch print letterhead configuration and all built-in + custom Arabic print templates.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'settings',
  validate: (raw) => {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.printTemplate.list');
    return {
      branch_id: optionalString(obj, 'branch_id'),
    };
  },
  getEntityId: (input) => input.branch_id ?? 'GLOBAL',
  handler: (ctx, input) => {
    const branchRow =
      input.branch_id
        ? { id: input.branch_id }
        : ((ctx.db.prepare('SELECT id FROM branches WHERE is_active = 1 ORDER BY created_at ASC LIMIT 1').get() as
            | { id: string }
            | undefined) ?? { id: 'branch_br1' });
    return loadPrintConfigForBranch(ctx.db, branchRow.id);
  },
});

export interface PrintTemplateSaveInput {
  branch_id: string;
  letterhead?: Partial<BranchLetterheadConfig>;
  template?: Partial<ReceiptTemplateDefinition> & { id: string };
}

export const corePrintTemplateSaveAction = defineAction<
  PrintTemplateSaveInput,
  PrintTemplateListOutput
>({
  name: 'core.printTemplate.save',
  module: 'core',
  permissionCode: 'core.branch.manage',
  description:
    'Saves branch letterhead settings and/or upserts a customized or newly created Arabic print template.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'settings',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.printTemplate.save');
    const branchId = requireString(obj, 'branch_id', 'core.printTemplate.save');
    const lh =
      obj['letterhead'] && typeof obj['letterhead'] === 'object' && !Array.isArray(obj['letterhead'])
        ? (obj['letterhead'] as Partial<BranchLetterheadConfig>)
        : undefined;
    const tplRaw =
      obj['template'] && typeof obj['template'] === 'object' && !Array.isArray(obj['template'])
        ? (obj['template'] as Record<string, unknown>)
        : undefined;
    let tpl: (Partial<ReceiptTemplateDefinition> & { id: string }) | undefined;
    if (tplRaw) {
      const id = requireString(tplRaw, 'id', 'core.printTemplate.save.template');
      tpl = {
        ...(tplRaw as Partial<ReceiptTemplateDefinition>),
        id,
      };
    }
    if (!lh && !tpl) {
      throw new Error('core.printTemplate.save requires letterhead or template');
    }
    return { branch_id: branchId, letterhead: lh, template: tpl };
  },
  getEntityId: (input) => input.template?.id ?? `print_letterhead:${input.branch_id}`,
  handler: (ctx, input) => {
    const nowIso = new Date().toISOString();
    const current = loadPrintConfigForBranch(ctx.db, input.branch_id);

    if (input.letterhead) {
      const rawFee = input.letterhead.default_delivery_fee_piasters;
      const sanitizedFee =
        typeof rawFee === 'number' && Number.isInteger(rawFee) && rawFee >= 0
          ? rawFee
          : (current.letterhead.default_delivery_fee_piasters ?? 0);
      const nextLh: BranchLetterheadConfig = {
        ...current.letterhead,
        ...input.letterhead,
        default_delivery_fee_piasters: sanitizedFee,
        branch_id: input.branch_id,
      };
      ctx.db
        .prepare(
          `INSERT INTO settings (key, branch_id, value_json, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        )
        .run(`print_letterhead:${input.branch_id}`, input.branch_id, JSON.stringify(nextLh), nowIso);
    }

    if (input.template) {
      const byId = new Map(current.templates.map((t) => [t.id, t]));
      const existing = byId.get(input.template.id);
      const merged: ReceiptTemplateDefinition = existing
        ? { ...existing, ...input.template, is_builtin: existing.is_builtin }
        : {
            id: input.template.id,
            name_ar: input.template.name_ar?.trim() || input.template.id,
            kind: input.template.kind ?? 'customer_receipt',
            paper_width: input.template.paper_width ?? '80mm',
            header_title_ar: input.template.header_title_ar?.trim() || 'إيصال مبيعات',
            return_title_ar: input.template.return_title_ar?.trim() || 'إشعار مرتجع',
            show_logo: input.template.show_logo ?? true,
            show_prices: input.template.show_prices ?? true,
            show_customer: input.template.show_customer ?? true,
            show_vat: input.template.show_vat ?? true,
            show_cashier: input.template.show_cashier ?? true,
            footer_text: input.template.footer_text?.trim() || 'Powered by ©Nex Solutions',
            is_builtin: false,
            is_default: input.template.is_default ?? false,
          };
      byId.set(merged.id, merged);
      ctx.db
        .prepare(
          `INSERT INTO settings (key, branch_id, value_json, updated_at)
           VALUES ('print_templates:registry', 'GLOBAL', ?, ?)
           ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        )
        .run(JSON.stringify(Array.from(byId.values())), nowIso);
    }

    return loadPrintConfigForBranch(ctx.db, input.branch_id);
  },
});

export interface BackupListInput {
  branch_id?: string;
  limit: number;
}

export interface BackupListEntry {
  id: string;
  branch_id: string;
  backup_type: string;
  file_path: string;
  key_fingerprint: string;
  sha256_checksum: string;
  encryption_verified: number;
  verified_restore: number;
  created_at: string;
}

export interface BackupListOutput {
  backups: BackupListEntry[];
}

export const coreBackupListAction = defineAction<BackupListInput, BackupListOutput>({
  name: 'core.backup.list',
  module: 'core',
  permissionCode: 'core.backup.read',
  additionalPermissionCodes: ['core.backup.manage'],
  description: 'Lists encrypted database backup records filtered optionally by branch_id.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'backups_log',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.backup.list');
    const rawLimit = optionalInt(obj, 'limit') ?? 30;
    return {
      branch_id: optionalString(obj, 'branch_id'),
      limit: Math.max(1, Math.min(200, rawLimit)),
    };
  },
  getEntityId: (input) => input.branch_id ?? 'backups_list',
  handler: (ctx, input) => {
    const backups = (
      input.branch_id
        ? ctx.db
            .prepare(
              `SELECT id, branch_id, backup_type, file_path, key_fingerprint,
                      sha256_checksum, encryption_verified, verified_restore, created_at
               FROM backups_log
               WHERE branch_id = ?
               ORDER BY created_at DESC, rowid DESC
               LIMIT ?`,
            )
            .all(input.branch_id, input.limit)
        : ctx.db
            .prepare(
              `SELECT id, branch_id, backup_type, file_path, key_fingerprint,
                      sha256_checksum, encryption_verified, verified_restore, created_at
               FROM backups_log
               ORDER BY created_at DESC, rowid DESC
               LIMIT ?`,
            )
            .all(input.limit)
    ) as unknown as BackupListEntry[];

    return { backups };
  },
});

// ============================================================
// 23. Configurable Backup Schedule, Auto-Lock, Shift Controls & Self PIN Change (Phase 12)
// ============================================================

export interface BackupScheduleOutput {
  schedule: BackupScheduleConfig;
  status: BackupSchedulerRuntimeStatus;
}

export const coreBackupGetScheduleAction = defineAction<
  Record<string, never>,
  BackupScheduleOutput
>({
  name: 'core.backup.getSchedule',
  module: 'core',
  permissionCode: 'core.backup.read',
  additionalPermissionCodes: ['core.backup.manage'],
  description: 'Reads the configurable daily backup schedule and verification/staleness status.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'settings',
  validate: () => ({}),
  getEntityId: () => 'backup_schedule:GLOBAL',
  handler: (ctx) => ({
    schedule: readBackupScheduleConfig(ctx.db),
    status: getBackupSchedulerStatus(ctx.db),
  }),
});

export interface BackupScheduleSaveInput {
  enabled?: boolean;
  hour?: number;
  minute?: number;
  catch_up_after_hours?: number;
  retain_daily?: number;
  retain_weekly?: number;
  retain_monthly?: number;
  secondary_dir?: string | null;
}

export const coreBackupSaveScheduleAction = defineAction<
  BackupScheduleSaveInput,
  BackupScheduleOutput
>({
  name: 'core.backup.saveSchedule',
  module: 'core',
  permissionCode: 'core.backup.manage',
  description: 'Updates the daily backup scheduler configuration (enabled, time, catch-up, retention, secondary directory).',
  inputSchema: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean' },
      hour: { type: 'integer' },
      minute: { type: 'integer' },
      catch_up_after_hours: { type: 'integer' },
      retain_daily: { type: 'integer' },
      retain_weekly: { type: 'integer' },
      retain_monthly: { type: 'integer' },
      secondary_dir: { type: ['string', 'null'] },
    },
    additionalProperties: false,
  },
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'settings',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.backup.saveSchedule');
    const secRaw = obj['secondary_dir'];
    const secondaryDir =
      secRaw === null
        ? null
        : typeof secRaw === 'string'
          ? secRaw.trim() || null
          : undefined;
    return {
      enabled: optionalBoolean(obj, 'enabled'),
      hour: optionalInt(obj, 'hour'),
      minute: optionalInt(obj, 'minute'),
      catch_up_after_hours: optionalInt(obj, 'catch_up_after_hours'),
      retain_daily: optionalInt(obj, 'retain_daily'),
      retain_weekly: optionalInt(obj, 'retain_weekly'),
      retain_monthly: optionalInt(obj, 'retain_monthly'),
      secondary_dir: secondaryDir,
    };
  },
  getEntityId: () => 'backup_schedule:GLOBAL',
  handler: (ctx, input) => {
    const schedule = saveBackupScheduleConfig(ctx.db, input);
    return {
      schedule,
      status: getBackupSchedulerStatus(ctx.db),
    };
  },
});

export interface SecurityAutoLockConfig {
  branch_id: string;
  enabled: boolean;
  idle_minutes: number;
  updated_at: string;
}

export function readSecurityAutoLockConfig(
  db: DatabaseSync,
  branchId: string,
): SecurityAutoLockConfig {
  const row = db
    .prepare('SELECT value_json, updated_at FROM settings WHERE key = ? AND branch_id = ?')
    .get(`security_autolock:${branchId}`, branchId) as
    | { value_json: string; updated_at: string }
    | undefined;
  if (!row) {
    return { branch_id: branchId, enabled: true, idle_minutes: 5, updated_at: new Date(0).toISOString() };
  }
  try {
    const parsed = JSON.parse(row.value_json) as Partial<SecurityAutoLockConfig>;
    const idleMinutes =
      typeof parsed.idle_minutes === 'number' && Number.isInteger(parsed.idle_minutes)
        ? Math.max(1, Math.min(240, parsed.idle_minutes))
        : 5;
    return {
      branch_id: branchId,
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      idle_minutes: idleMinutes,
      updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : row.updated_at,
    };
  } catch {
    return { branch_id: branchId, enabled: true, idle_minutes: 5, updated_at: row.updated_at };
  }
}

export const coreSecurityGetAutoLockAction = defineAction<
  { branch_id?: string },
  SecurityAutoLockConfig
>({
  name: 'core.security.getAutoLock',
  module: 'core',
  permissionCode: 'core.auth.login',
  description: 'Reads shared-screen Auto-Lock idle timeout configuration for a branch.',
  inputSchema: {
    type: 'object',
    properties: { branch_id: { type: 'string' } },
    additionalProperties: false,
  },
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'settings',
  validate: (raw) => {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.security.getAutoLock');
    return { branch_id: optionalString(obj, 'branch_id') };
  },
  getEntityId: (input) => `security_autolock:${input.branch_id ?? 'branch_br1'}`,
  handler: (ctx, input) => {
    const branchId = input.branch_id ?? 'branch_br1';
    return readSecurityAutoLockConfig(ctx.db, branchId);
  },
});

export const coreSecuritySaveAutoLockAction = defineAction<
  { branch_id?: string; enabled?: boolean; idle_minutes?: number },
  SecurityAutoLockConfig
>({
  name: 'core.security.saveAutoLock',
  module: 'core',
  permissionCode: 'core.branch.manage',
  description: 'Saves shared-screen Auto-Lock idle timeout configuration for a branch.',
  inputSchema: {
    type: 'object',
    properties: {
      branch_id: { type: 'string' },
      enabled: { type: 'boolean' },
      idle_minutes: { type: 'integer' },
    },
    additionalProperties: false,
  },
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'settings',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.security.saveAutoLock');
    const idleMinutes = optionalInt(obj, 'idle_minutes');
    if (idleMinutes !== undefined && (idleMinutes < 1 || idleMinutes > 240)) {
      throw new Error('idle_minutes must be between 1 and 240');
    }
    return {
      branch_id: optionalString(obj, 'branch_id'),
      enabled: optionalBoolean(obj, 'enabled'),
      idle_minutes: idleMinutes,
    };
  },
  getEntityId: (_input, output) => `security_autolock:${output.branch_id}`,
  handler: (ctx, input) => {
    const branchId = input.branch_id ?? 'branch_br1';
    const current = readSecurityAutoLockConfig(ctx.db, branchId);
    const nowIso = new Date().toISOString();
    const next: SecurityAutoLockConfig = {
      branch_id: branchId,
      enabled: input.enabled ?? current.enabled,
      idle_minutes: input.idle_minutes ?? current.idle_minutes,
      updated_at: nowIso,
    };
    ctx.db
      .prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(`security_autolock:${branchId}`, branchId, JSON.stringify(next), nowIso);
    return next;
  },
});

export interface BranchShiftControlsConfig {
  branch_id: string;
  write_off_approval_cap_piasters: number;
  drawer_cash_alert_piasters: number;
  kds_auto_fire_on_pay: boolean;
  updated_at: string;
}

export function readBranchShiftControls(
  db: DatabaseSync,
  branchId: string,
): BranchShiftControlsConfig {
  const row = db
    .prepare('SELECT value_json, updated_at FROM settings WHERE key = ? AND branch_id = ?')
    .get(`shift_controls:${branchId}`, branchId) as
    | { value_json: string; updated_at: string }
    | undefined;
  const defaults: BranchShiftControlsConfig = {
    branch_id: branchId,
    write_off_approval_cap_piasters: 50_000,
    drawer_cash_alert_piasters: 500_000,
    kds_auto_fire_on_pay: true,
    updated_at: new Date(0).toISOString(),
  };
  if (!row) {
    return defaults;
  }
  try {
    const parsed = JSON.parse(row.value_json) as Partial<BranchShiftControlsConfig>;
    return {
      branch_id: branchId,
      write_off_approval_cap_piasters:
        typeof parsed.write_off_approval_cap_piasters === 'number' &&
        Number.isInteger(parsed.write_off_approval_cap_piasters) &&
        parsed.write_off_approval_cap_piasters >= 0
          ? parsed.write_off_approval_cap_piasters
          : defaults.write_off_approval_cap_piasters,
      drawer_cash_alert_piasters:
        typeof parsed.drawer_cash_alert_piasters === 'number' &&
        Number.isInteger(parsed.drawer_cash_alert_piasters) &&
        parsed.drawer_cash_alert_piasters >= 0
          ? parsed.drawer_cash_alert_piasters
          : defaults.drawer_cash_alert_piasters,
      kds_auto_fire_on_pay:
        typeof parsed.kds_auto_fire_on_pay === 'boolean'
          ? parsed.kds_auto_fire_on_pay
          : defaults.kds_auto_fire_on_pay,
      updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : row.updated_at,
    };
  } catch {
    return defaults;
  }
}

export const coreShiftControlsGetAction = defineAction<
  { branch_id?: string },
  BranchShiftControlsConfig
>({
  name: 'core.shiftControls.get',
  module: 'core',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['core.branch.manage'],
  description: 'Reads branch shift cash controls (write-off cap, drawer alert threshold, KDS auto-fire).',
  inputSchema: {
    type: 'object',
    properties: { branch_id: { type: 'string' } },
    additionalProperties: false,
  },
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'settings',
  validate: (raw) => {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.shiftControls.get');
    return { branch_id: optionalString(obj, 'branch_id') };
  },
  getEntityId: (input) => `shift_controls:${input.branch_id ?? 'branch_br1'}`,
  handler: (ctx, input) => readBranchShiftControls(ctx.db, input.branch_id ?? 'branch_br1'),
});

export const coreShiftControlsSaveAction = defineAction<
  {
    branch_id?: string;
    write_off_approval_cap_piasters?: number;
    drawer_cash_alert_piasters?: number;
    kds_auto_fire_on_pay?: boolean;
  },
  BranchShiftControlsConfig
>({
  name: 'core.shiftControls.save',
  module: 'core',
  permissionCode: 'core.branch.manage',
  description: 'Updates branch shift cash controls (write-off cap, drawer cash alert limit, KDS auto-fire).',
  inputSchema: {
    type: 'object',
    properties: {
      branch_id: { type: 'string' },
      write_off_approval_cap_piasters: { type: 'integer' },
      drawer_cash_alert_piasters: { type: 'integer' },
      kds_auto_fire_on_pay: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'settings',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.shiftControls.save');
    const cap = optionalInt(obj, 'write_off_approval_cap_piasters');
    if (cap !== undefined && cap < 0) {
      throw new Error('write_off_approval_cap_piasters must be >= 0');
    }
    const alert = optionalInt(obj, 'drawer_cash_alert_piasters');
    if (alert !== undefined && alert < 0) {
      throw new Error('drawer_cash_alert_piasters must be >= 0');
    }
    return {
      branch_id: optionalString(obj, 'branch_id'),
      write_off_approval_cap_piasters: cap,
      drawer_cash_alert_piasters: alert,
      kds_auto_fire_on_pay: optionalBoolean(obj, 'kds_auto_fire_on_pay'),
    };
  },
  getEntityId: (_input, output) => `shift_controls:${output.branch_id}`,
  handler: (ctx, input) => {
    const branchId = input.branch_id ?? 'branch_br1';
    const current = readBranchShiftControls(ctx.db, branchId);
    const nowIso = new Date().toISOString();
    const next: BranchShiftControlsConfig = {
      branch_id: branchId,
      write_off_approval_cap_piasters:
        input.write_off_approval_cap_piasters ?? current.write_off_approval_cap_piasters,
      drawer_cash_alert_piasters:
        input.drawer_cash_alert_piasters ?? current.drawer_cash_alert_piasters,
      kds_auto_fire_on_pay: input.kds_auto_fire_on_pay ?? current.kds_auto_fire_on_pay,
      updated_at: nowIso,
    };
    ctx.db
      .prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(`shift_controls:${branchId}`, branchId, JSON.stringify(next), nowIso);
    return next;
  },
});

export interface ChangeOwnPinInput {
  user_id?: string;
  current_pin: string;
  new_pin: string;
}

export interface ChangeOwnPinOutput {
  user_id: string;
  pin_updated: boolean;
  updated_at: string;
}

export const coreUserChangeOwnPinAction = defineAction<ChangeOwnPinInput, ChangeOwnPinOutput>({
  name: 'core.user.changeOwnPin',
  module: 'core',
  permissionCode: 'core.auth.login',
  description: 'Allows an authenticated user to change their own PIN after verifying current PIN and rejecting 0000.',
  inputSchema: {
    type: 'object',
    properties: {
      current_pin: { type: 'string' },
      new_pin: { type: 'string' },
    },
    required: ['current_pin', 'new_pin'],
    additionalProperties: false,
  },
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'users',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.user.changeOwnPin');
    const currentPin = requireString(obj, 'current_pin', 'core.user.changeOwnPin');
    const newPin = requireString(obj, 'new_pin', 'core.user.changeOwnPin').trim();
    if (!/^\d{4,12}$/.test(newPin)) {
      throw new Error('INVALID_PIN_FORMAT: new_pin must be 4 to 12 digits');
    }
    if (newPin === '0000') {
      throw new Error('DEFAULT_PIN_FORBIDDEN: new_pin cannot be 0000');
    }
    return {
      user_id: optionalString(obj, 'user_id'),
      current_pin: currentPin,
      new_pin: newPin,
    };
  },
  getEntityId: (input, output) => output.user_id || input.user_id || 'self',
  handler: (ctx, input) => {
    const targetUserId = ctx.actorType === 'user' && ctx.actorId ? ctx.actorId : input.user_id;
    if (!targetUserId) {
      throw new Error('RBAC_DENIED: authenticated user required for core.user.changeOwnPin');
    }
    if (ctx.actorType === 'user' && input.user_id && input.user_id !== ctx.actorId) {
      throw new Error('RBAC_DENIED: users can only change their own PIN via changeOwnPin');
    }
    const row = ctx.db
      .prepare('SELECT id, pin_code_hash, is_active FROM users WHERE id = ?')
      .get(targetUserId) as { id: string; pin_code_hash: string; is_active: number } | undefined;
    if (!row || row.is_active !== 1) {
      throw new Error('USER_NOT_FOUND_OR_INACTIVE');
    }
    if (!verifyPinOrPassword(input.current_pin, row.pin_code_hash)) {
      throw new Error('INVALID_CURRENT_PIN: current PIN verification failed');
    }
    const nextHash = hashPinOrPassword(input.new_pin);
    clearUserPinLockoutMirror(ctx.db, targetUserId);
    ctx.db
      .prepare(
        `UPDATE users
         SET pin_code_hash = ?, pin_failed_attempts = 0, pin_locked_until = NULL
         WHERE id = ?`,
      )
      .run(nextHash, targetUserId);
    return {
      user_id: targetUserId,
      pin_updated: true,
      updated_at: new Date().toISOString(),
    };
  },
});
