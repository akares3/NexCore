import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  defineAction,
  revokeMcpTokensForSessionOrUser,
  type ActionTransactionContext,
} from '@nexcore/core';

export type NexPilotAccessLevel = 'read_only' | 'read_and_propose';

export interface UserNexPilotPolicy {
  user_id: string;
  user_name?: string;
  role_code: string;
  allow_cli_agent: boolean;
  allow_direct_api: boolean;
  access_level: NexPilotAccessLevel;
  is_owner_default: boolean;
  updated_at: string | null;
  updated_by: string | null;
}

export interface DirectApiEncryptedPayload {
  version: 1;
  provider_label: string;
  base_url: string;
  model: string;
  iv: string;
  tag: string;
  ciphertext: string;
  updated_at: string;
}

export interface DirectApiMaskedConfig {
  configured: boolean;
  provider_label: string;
  base_url: string;
  model: string;
  api_key_masked: string | null;
  updated_at: string | null;
}

export interface DirectApiDecryptedConfig {
  configured: boolean;
  provider_label: string;
  base_url: string;
  model: string;
  api_key: string;
  updated_at: string;
}

const USER_POLICY_KEY_PREFIX = 'nexpilot_user_policy:';

function asObject(raw: unknown, actionName: string): Record<string, unknown> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function requireStr(obj: Record<string, unknown>, key: string, actionName: string): string {
  const val = obj[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new Error(`${actionName}.${key} must be a non-empty string`);
  }
  return val.trim();
}

function optionalStr(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') {
    throw new Error(`${key} must be a string`);
  }
  const t = val.trim();
  return t.length > 0 ? t : undefined;
}

function resolveNexcoreKeysDir(nexcoreHome?: string): string {
  const home =
    nexcoreHome?.trim() ||
    process.env['NEXCORE_HOME']?.trim() ||
    path.join(os.homedir(), '.nexcore');
  return path.resolve(home, 'keys');
}

function getDirectApiEncPath(nexcoreHome?: string): string {
  return path.join(resolveNexcoreKeysDir(nexcoreHome), 'nexpilot-api.enc.json');
}

function getDirectApiMasterKeyPath(nexcoreHome?: string): string {
  return path.join(resolveNexcoreKeysDir(nexcoreHome), '.nexpilot-master.key');
}

function ensureMasterKey(nexcoreHome?: string): Buffer {
  const keyPath = getDirectApiMasterKeyPath(nexcoreHome);
  if (fs.existsSync(keyPath)) {
    const rawHex = fs.readFileSync(keyPath, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(rawHex)) {
      return Buffer.from(rawHex, 'hex');
    }
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyPath, `${key.toString('hex')}\n`, { encoding: 'utf8', mode: 0o600 });
  return key;
}

function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) {
    return '********';
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function saveEncryptedDirectApiConfig(
  input: {
    base_url: string;
    model: string;
    api_key?: string;
    provider_label?: string;
  },
  nexcoreHome?: string,
): DirectApiMaskedConfig {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.base_url);
  } catch {
    throw new Error('INVALID_DIRECT_API_URL: base_url must be a valid HTTP or HTTPS URL');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('INVALID_DIRECT_API_URL: base_url must use http:// or https://');
  }

  let effectiveApiKey = input.api_key?.trim() ?? '';
  if (!effectiveApiKey) {
    const existing = readDecryptedDirectApiConfig(nexcoreHome);
    if (!existing) {
      throw new Error('DIRECT_API_KEY_REQUIRED: api_key is required when configuring Direct API');
    }
    effectiveApiKey = existing.api_key;
  }

  const key = ensureMasterKey(nexcoreHome);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(effectiveApiKey, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const updatedAt = new Date().toISOString();

  const payload: DirectApiEncryptedPayload = {
    version: 1,
    provider_label: input.provider_label?.trim() || 'OpenAI-Compatible',
    base_url: parsedUrl.toString().replace(/\/+$/, ''),
    model: input.model.trim(),
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: encrypted.toString('hex'),
    updated_at: updatedAt,
  };

  const filePath = getDirectApiEncPath(nexcoreHome);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });

  return {
    configured: true,
    provider_label: payload.provider_label,
    base_url: payload.base_url,
    model: payload.model,
    api_key_masked: maskApiKey(effectiveApiKey),
    updated_at: updatedAt,
  };
}

export function readDecryptedDirectApiConfig(nexcoreHome?: string): DirectApiDecryptedConfig | null {
  const filePath = getDirectApiEncPath(nexcoreHome);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) {
    return null;
  }
  const parsed = JSON.parse(raw) as Partial<DirectApiEncryptedPayload>;
  if (!parsed.iv || !parsed.tag || !parsed.ciphertext || !parsed.base_url || !parsed.model) {
    return null;
  }
  const key = ensureMasterKey(nexcoreHome);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(parsed.ciphertext, 'hex')),
    decipher.final(),
  ]).toString('utf8');

  return {
    configured: true,
    provider_label: parsed.provider_label ?? 'OpenAI-Compatible',
    base_url: parsed.base_url,
    model: parsed.model,
    api_key: decrypted,
    updated_at: parsed.updated_at ?? new Date().toISOString(),
  };
}

export function getMaskedDirectApiConfig(nexcoreHome?: string): DirectApiMaskedConfig {
  const decrypted = readDecryptedDirectApiConfig(nexcoreHome);
  if (!decrypted) {
    return {
      configured: false,
      provider_label: 'OpenAI-Compatible',
      base_url: '',
      model: '',
      api_key_masked: null,
      updated_at: null,
    };
  }
  return {
    configured: true,
    provider_label: decrypted.provider_label,
    base_url: decrypted.base_url,
    model: decrypted.model,
    api_key_masked: maskApiKey(decrypted.api_key),
    updated_at: decrypted.updated_at,
  };
}

/**
 * Resolves a user's effective NexPilot access policy.
 * Owner defaults to full access (`allow_cli_agent=true, allow_direct_api=true`);
 * all non-owner staff default to disabled (`false, false`) unless explicitly delegated by Owner.
 */
export function resolveUserNexPilotPolicy(
  db: DatabaseSync,
  userId: string,
): UserNexPilotPolicy {
  const userRow = db
    .prepare(
      `SELECT u.id, u.name, u.is_active, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(userId) as
    | { id: string; name: string; is_active: number; role_code: string }
    | undefined;
  if (!userRow || userRow.is_active !== 1) {
    throw new Error(`USER_NOT_FOUND_OR_INACTIVE: '${userId}'`);
  }

  const isOwner = userRow.role_code === 'owner';
  const row = db
    .prepare("SELECT value_json, updated_at FROM settings WHERE key = ? AND branch_id = 'GLOBAL'")
    .get(`${USER_POLICY_KEY_PREFIX}${userId}`) as
    | { value_json: string; updated_at: string }
    | undefined;

  if (!row) {
    return {
      user_id: userRow.id,
      user_name: userRow.name,
      role_code: userRow.role_code,
      allow_cli_agent: isOwner,
      allow_direct_api: isOwner,
      access_level: isOwner ? 'read_and_propose' : 'read_only',
      is_owner_default: isOwner,
      updated_at: null,
      updated_by: null,
    };
  }

  const parsed = JSON.parse(row.value_json) as {
    allow_cli_agent?: boolean;
    allow_direct_api?: boolean;
    access_level?: string;
    updated_by?: string | null;
  };
  const accessLevel: NexPilotAccessLevel = isOwner
    ? 'read_and_propose'
    : parsed.access_level === 'read_and_propose'
      ? 'read_and_propose'
      : 'read_only';
  return {
    user_id: userRow.id,
    user_name: userRow.name,
    role_code: userRow.role_code,
    allow_cli_agent: isOwner ? parsed.allow_cli_agent !== false : parsed.allow_cli_agent === true,
    allow_direct_api: isOwner
      ? parsed.allow_direct_api !== false
      : parsed.allow_direct_api === true,
    access_level: accessLevel,
    is_owner_default: isOwner,
    updated_at: row.updated_at,
    updated_by: parsed.updated_by ?? null,
  };
}

function assertOwnerActor(ctx: ActionTransactionContext, actionName: string): string {
  if (ctx.actorType === 'system') {
    return 'user_owner_default';
  }
  const actorId = ctx.actorType === 'ai_agent' ? (ctx.subjectUserId ?? ctx.actorId) : ctx.actorId;
  if (!actorId) {
    throw new Error(`RBAC_DENIED: ${actionName} requires an authenticated Owner user`);
  }
  const row = ctx.db
    .prepare(
      `SELECT u.id, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND u.is_active = 1`,
    )
    .get(actorId) as { id: string; role_code: string } | undefined;
  if (!row || row.role_code !== 'owner') {
    throw new Error(`RBAC_DENIED: only the Owner may execute ${actionName}`);
  }
  return row.id;
}

export interface NexPilotPolicyGetInput {
  target_user_id?: string;
}

export interface NexPilotPolicyGetOutput {
  caller_policy: UserNexPilotPolicy | null;
  users: UserNexPilotPolicy[];
}

export const nexpilotPolicyGetAction = defineAction<
  NexPilotPolicyGetInput,
  NexPilotPolicyGetOutput
>({
  name: 'nexpilot.policy.get',
  module: 'pilot',
  permissionCode: 'accounting.reports.read',
  additionalPermissionCodes: ['pos.order.read', 'core.audit.read', 'core.rbac.override'],
  description:
    'Returns the effective NexPilot access policy for the caller (and the full delegation matrix when called by Owner).',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'nexpilot_policy',
  inputSchema: {
    type: 'object',
    properties: {
      target_user_id: { type: 'string', description: 'Optional target user ID (Owner only).' },
    },
    additionalProperties: false,
  },
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.policy.get');
    return { target_user_id: optionalStr(obj, 'target_user_id') };
  },
  getEntityId: (input) => input.target_user_id ?? 'GLOBAL',
  handler(ctx, input) {
    const effectiveActorId =
      ctx.actorType === 'ai_agent' ? (ctx.subjectUserId ?? ctx.actorId) : ctx.actorId;

    let callerRole = ctx.actorType === 'system' ? 'owner' : 'unknown';
    if (effectiveActorId) {
      const row = ctx.db
        .prepare(
          `SELECT r.code AS role_code
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ? AND u.is_active = 1`,
        )
        .get(effectiveActorId) as { role_code: string } | undefined;
      if (row) {
        callerRole = row.role_code;
      }
    }

    if (input.target_user_id && input.target_user_id !== effectiveActorId && callerRole !== 'owner') {
      throw new Error('RBAC_DENIED: staff cannot inspect other users NexPilot delegation policies');
    }

    const callerPolicy = effectiveActorId
      ? resolveUserNexPilotPolicy(ctx.db, input.target_user_id ?? effectiveActorId)
      : null;

    if (callerRole !== 'owner') {
      return {
        caller_policy: callerPolicy,
        users: callerPolicy ? [callerPolicy] : [],
      };
    }

    const activeUsers = ctx.db
      .prepare('SELECT id FROM users WHERE is_active = 1 ORDER BY rowid ASC')
      .all() as Array<{ id: string }>;
    return {
      caller_policy: callerPolicy,
      users: activeUsers.map((u) => resolveUserNexPilotPolicy(ctx.db, u.id)),
    };
  },
});

export interface NexPilotPolicySetUserAccessInput {
  user_id: string;
  allow_cli_agent?: boolean;
  allow_direct_api?: boolean;
  access_level?: NexPilotAccessLevel;
}

export const nexpilotPolicySetUserAccessAction = defineAction<
  NexPilotPolicySetUserAccessInput,
  UserNexPilotPolicy
>({
  name: 'nexpilot.policy.setUserAccess',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  description:
    'Owner-only toggle to enable or disable local CLI Agent access, Direct HTTP API access, and proposal access level for a specific user.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_policy',
  inputSchema: {
    type: 'object',
    properties: {
      user_id: { type: 'string', description: 'Target user ID to configure.' },
      allow_cli_agent: { type: 'boolean', description: 'Allow connecting a local CLI agent via Hub MCP.' },
      allow_direct_api: { type: 'boolean', description: 'Allow using Owner configured Direct HTTP API key.' },
      access_level: {
        type: 'string',
        enum: ['read_only', 'read_and_propose'],
        description: 'NexPilot action capability for this user (read_only vs read_and_propose).',
      },
    },
    required: ['user_id'],
    additionalProperties: false,
  },
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.policy.setUserAccess');
    const userId = requireStr(obj, 'user_id', 'nexpilot.policy.setUserAccess');
    const allowCli = obj['allow_cli_agent'];
    const allowDirect = obj['allow_direct_api'];
    const rawAccessLevel = obj['access_level'];
    if (allowCli !== undefined && typeof allowCli !== 'boolean') {
      throw new Error('nexpilot.policy.setUserAccess.allow_cli_agent must be a boolean');
    }
    if (allowDirect !== undefined && typeof allowDirect !== 'boolean') {
      throw new Error('nexpilot.policy.setUserAccess.allow_direct_api must be a boolean');
    }
    if (
      rawAccessLevel !== undefined &&
      rawAccessLevel !== 'read_only' &&
      rawAccessLevel !== 'read_and_propose'
    ) {
      throw new Error(
        "nexpilot.policy.setUserAccess.access_level must be 'read_only' or 'read_and_propose'",
      );
    }
    return {
      user_id: userId,
      allow_cli_agent: allowCli,
      allow_direct_api: allowDirect,
      access_level: rawAccessLevel,
    };
  },
  getEntityId: (input) => input.user_id,
  handler(ctx, input) {
    const ownerId = assertOwnerActor(ctx, 'nexpilot.policy.setUserAccess');
    const current = resolveUserNexPilotPolicy(ctx.db, input.user_id);
    const nextCli = input.allow_cli_agent ?? current.allow_cli_agent;
    const nextDirect = input.allow_direct_api ?? current.allow_direct_api;
    const nextAccessLevel: NexPilotAccessLevel =
      current.role_code === 'owner'
        ? 'read_and_propose'
        : (input.access_level ?? current.access_level);
    const nowIso = new Date().toISOString();

    if (!ctx.dryRun) {
      ctx.db
        .prepare(
          `INSERT INTO settings (key, branch_id, value_json, updated_at)
           VALUES (?, 'GLOBAL', ?, ?)
           ON CONFLICT(key, branch_id) DO UPDATE SET
             value_json = excluded.value_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          `${USER_POLICY_KEY_PREFIX}${input.user_id}`,
          JSON.stringify({
            user_id: input.user_id,
            allow_cli_agent: nextCli,
            allow_direct_api: nextDirect,
            access_level: nextAccessLevel,
            updated_by: ownerId,
          }),
          nowIso,
        );

      if (!nextCli) {
        revokeMcpTokensForSessionOrUser(ctx.db, {
          subjectUserId: input.user_id,
          reason: 'nexpilot_cli_disabled',
        });
      }
    }

    return {
      ...current,
      allow_cli_agent: nextCli,
      allow_direct_api: nextDirect,
      access_level: nextAccessLevel,
      updated_at: nowIso,
      updated_by: ownerId,
    };
  },
});

export interface NexPilotDirectApiGetInput {
  nexcore_home?: string;
}

export const nexpilotDirectApiGetConfigAction = defineAction<
  NexPilotDirectApiGetInput,
  DirectApiMaskedConfig
>({
  name: 'nexpilot.directApi.getConfig',
  module: 'pilot',
  permissionCode: 'accounting.reports.read',
  additionalPermissionCodes: ['pos.order.read', 'core.audit.read', 'core.rbac.override'],
  description:
    'Returns the sanitized Direct HTTP API configuration (AES-256-GCM key remains outside SQLite and is never returned in plaintext).',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'nexpilot_direct_api',
  inputSchema: {
    type: 'object',
    properties: {
      nexcore_home: { type: 'string', description: 'Optional NEXCORE_HOME directory (test scope).' },
    },
    additionalProperties: false,
  },
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.directApi.getConfig');
    return { nexcore_home: optionalStr(obj, 'nexcore_home') };
  },
  getEntityId: () => 'direct_api',
  handler(ctx, input) {
    const actorId = ctx.actorType === 'ai_agent' ? (ctx.subjectUserId ?? ctx.actorId) : ctx.actorId;
    if (ctx.actorType !== 'system' && actorId) {
      const policy = resolveUserNexPilotPolicy(ctx.db, actorId);
      if (policy.role_code !== 'owner' && !policy.allow_direct_api) {
        throw new Error('NEXPILOT_DIRECT_API_DISABLED: Owner has not enabled Direct API access for this user');
      }
    }
    return getMaskedDirectApiConfig(input.nexcore_home);
  },
});

export interface NexPilotDirectApiSaveInput {
  base_url: string;
  model: string;
  api_key?: string;
  provider_label?: string;
  nexcore_home?: string;
}

export const nexpilotDirectApiSaveConfigAction = defineAction<
  NexPilotDirectApiSaveInput,
  DirectApiMaskedConfig
>({
  name: 'nexpilot.directApi.saveConfig',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  description:
    'Owner-only action to encrypt (AES-256-GCM outside SQLite) and store OpenAI-compatible Direct HTTP API credentials.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_direct_api',
  inputSchema: {
    type: 'object',
    properties: {
      base_url: { type: 'string', description: 'OpenAI-compatible base URL (https://...)' },
      model: { type: 'string', description: 'Model identifier (e.g. gpt-4o-mini, deepseek-chat)' },
      api_key: { type: 'string', description: 'Plaintext API key (encrypted at rest outside SQLite)' },
      provider_label: { type: 'string', description: 'Human label for provider' },
      nexcore_home: { type: 'string', description: 'Optional NEXCORE_HOME override (test scope)' },
    },
    required: ['base_url', 'model'],
    additionalProperties: false,
  },
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.directApi.saveConfig');
    return {
      base_url: requireStr(obj, 'base_url', 'nexpilot.directApi.saveConfig'),
      model: requireStr(obj, 'model', 'nexpilot.directApi.saveConfig'),
      api_key: optionalStr(obj, 'api_key'),
      provider_label: optionalStr(obj, 'provider_label'),
      nexcore_home: optionalStr(obj, 'nexcore_home'),
    };
  },
  getEntityId: () => 'direct_api',
  handler(ctx, input) {
    assertOwnerActor(ctx, 'nexpilot.directApi.saveConfig');
    if (ctx.dryRun) {
      return {
        configured: true,
        provider_label: input.provider_label ?? 'OpenAI-Compatible',
        base_url: input.base_url,
        model: input.model,
        api_key_masked: input.api_key ? maskApiKey(input.api_key) : getMaskedDirectApiConfig(input.nexcore_home).api_key_masked,
        updated_at: new Date().toISOString(),
      };
    }
    return saveEncryptedDirectApiConfig(input, input.nexcore_home);
  },
});
