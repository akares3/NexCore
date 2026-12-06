import { OfflineOnlyCloudSyncTransport, SupabaseHttpCloudSyncTransport } from './sync-engine.js';
import type { OutboxStatusCounts, SupabaseHttpTransportConfig } from './types.js';

export const DEFAULT_SUPABASE_SYNC_TABLE = 'nexcore_sync_records';

export interface SupabaseOfflineOnlyConfig {
  readonly configured: false;
  readonly mode: 'offline_only';
  readonly host: null;
}

export interface SupabaseHttpResolvedConfig {
  readonly configured: true;
  readonly mode: 'supabase_http';
  readonly url: string;
  readonly apiKey: string;
  readonly host: string;
  readonly tableName: string;
}

export type SupabaseResolvedConfig = SupabaseOfflineOnlyConfig | SupabaseHttpResolvedConfig;

export interface CreateConfiguredCloudSyncTransportOptions {
  readonly env?: Record<string, string | undefined>;
  readonly config?: SupabaseResolvedConfig;
  readonly branchId?: string;
  readonly nowIso?: () => string;
  readonly fetchImpl?: SupabaseHttpTransportConfig['fetchImpl'];
}

export interface SyncStatusSnapshot {
  readonly configured: boolean;
  readonly mode: 'offline_only' | 'supabase_http';
  readonly host: string | null;
  readonly table_name: string | null;
  readonly counts: OutboxStatusCounts;
  readonly last_synced_at: string | null;
  readonly last_error: string | null;
}

const VALID_PG_TABLE_NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
const LOCAL_HTTP_HOSTNAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

function readTrimmedEnv(
  env: Record<string, string | undefined>,
  key: string,
): string {
  const raw = env[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function normalizeValidatedSupabaseUrl(rawUrl: string): { normalizedUrl: string; host: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('SUPABASE_CONFIG_INVALID: NEXCORE_SUPABASE_URL must be a valid URL');
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error(
      'SUPABASE_CONFIG_INVALID: NEXCORE_SUPABASE_URL must not contain embedded credentials',
    );
  }

  if (parsed.protocol === 'https:') {
    if (parsed.hostname.length === 0) {
      throw new Error('SUPABASE_CONFIG_INVALID: NEXCORE_SUPABASE_URL must include a valid host');
    }
  } else if (parsed.protocol === 'http:') {
    if (!LOCAL_HTTP_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
      throw new Error(
        'SUPABASE_CONFIG_INVALID: NEXCORE_SUPABASE_URL must use https:// (http:// is allowed only for localhost or 127.0.0.1)',
      );
    }
  } else {
    throw new Error('SUPABASE_CONFIG_INVALID: NEXCORE_SUPABASE_URL must use https://');
  }

  return {
    normalizedUrl: rawUrl.replace(/\/+$/, ''),
    host: parsed.host,
  };
}

/**
 * Resolves Supabase sync configuration strictly from server environment variables.
 * - Both URL and key unset/blank -> silent offline_only mode
 * - Partial or invalid configuration -> fail-fast SUPABASE_CONFIG_INVALID (never exposing the key)
 */
export function resolveSupabaseEnvConfig(
  env: Record<string, string | undefined> = process.env,
): SupabaseResolvedConfig {
  const rawUrl = readTrimmedEnv(env, 'NEXCORE_SUPABASE_URL');
  const rawKey = readTrimmedEnv(env, 'NEXCORE_SUPABASE_KEY');

  if (rawUrl.length === 0 && rawKey.length === 0) {
    return {
      configured: false,
      mode: 'offline_only',
      host: null,
    };
  }

  if (rawUrl.length === 0) {
    throw new Error(
      'SUPABASE_CONFIG_INVALID: NEXCORE_SUPABASE_URL is required when NEXCORE_SUPABASE_KEY is set',
    );
  }

  if (rawKey.length === 0) {
    throw new Error(
      'SUPABASE_CONFIG_INVALID: NEXCORE_SUPABASE_KEY must be non-empty when NEXCORE_SUPABASE_URL is set',
    );
  }

  const { normalizedUrl, host } = normalizeValidatedSupabaseUrl(rawUrl);
  const rawTable = readTrimmedEnv(env, 'NEXCORE_SUPABASE_TABLE');
  const tableName = rawTable.length > 0 ? rawTable : DEFAULT_SUPABASE_SYNC_TABLE;

  if (!VALID_PG_TABLE_NAME.test(tableName)) {
    throw new Error(
      'SUPABASE_CONFIG_INVALID: NEXCORE_SUPABASE_TABLE must be a valid PostgreSQL identifier',
    );
  }

  return {
    configured: true,
    mode: 'supabase_http',
    url: normalizedUrl,
    apiKey: rawKey,
    host,
    tableName,
  };
}

/**
 * Instantiates SupabaseHttpCloudSyncTransport when env-configured,
 * or OfflineOnlyCloudSyncTransport (non-destructive) when running in offline_only mode.
 */
export function createConfiguredCloudSyncTransport(
  options: CreateConfiguredCloudSyncTransportOptions = {},
): SupabaseHttpCloudSyncTransport | OfflineOnlyCloudSyncTransport {
  const resolved = options.config ?? resolveSupabaseEnvConfig(options.env);
  if (!resolved.configured) {
    return new OfflineOnlyCloudSyncTransport();
  }

  return new SupabaseHttpCloudSyncTransport({
    baseUrl: resolved.url,
    apiKey: resolved.apiKey,
    tableName: resolved.tableName,
    branchId: options.branchId,
    nowIso: options.nowIso,
    fetchImpl: options.fetchImpl,
  });
}

function redactSecretsFromError(
  errorText: string,
  config: SupabaseResolvedConfig,
): string {
  if (!config.configured || config.apiKey.length === 0) {
    return errorText;
  }
  return errorText.split(config.apiKey).join('[REDACTED]');
}

/**
 * Builds a client-safe sync status snapshot guaranteed never to expose apiKey.
 */
export function sanitizeSyncStatusSnapshot(
  config: SupabaseResolvedConfig,
  counts: OutboxStatusCounts,
  lastSyncedAt: string | null = null,
  lastError: string | null = null,
): SyncStatusSnapshot {
  const trimmedError =
    typeof lastError === 'string' && lastError.trim().length > 0
      ? redactSecretsFromError(lastError.trim(), config)
      : null;

  return {
    configured: config.configured,
    mode: config.mode,
    host: config.host,
    table_name: config.configured ? config.tableName : null,
    counts: {
      pending: counts.pending,
      synced: counts.synced,
      failed: counts.failed,
      total: counts.total,
    },
    last_synced_at: lastSyncedAt,
    last_error: trimmedError,
  };
}
