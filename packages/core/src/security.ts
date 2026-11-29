import crypto from 'node:crypto';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { argon2id } from '@noble/hashes/argon2.js';

const ARGON2_MEMORY_KB = 19456;
const ARGON2_ITERATIONS = 2;
const ARGON2_PARALLELISM = 1;
const ARGON2_HASH_BYTES = 32;
const ARGON2_SALT_BYTES = 16;

export type LockoutTier =
  | 'none'
  | 'tier_5_attempts'
  | 'tier_10_attempts'
  | 'tier_15_attempts';

export interface LockoutDecision {
  locked: boolean;
  lockedUntil: string | null;
  tier: LockoutTier;
  durationMs: number;
}

/**
 * Hashes a user PIN or password using Argon2id (RFC 9106 via @noble/hashes)
 * and encodes it in standard PHC string format.
 */
export function hashPinOrPassword(secret: string): string {
  if (!secret) {
    throw new Error('Secret for Argon2id hashing must be non-empty');
  }
  const salt = crypto.randomBytes(ARGON2_SALT_BYTES);
  const digest = argon2id(secret, salt, {
    m: ARGON2_MEMORY_KB,
    t: ARGON2_ITERATIONS,
    p: ARGON2_PARALLELISM,
    dkLen: ARGON2_HASH_BYTES,
  });
  return `$argon2id$v=19$m=${ARGON2_MEMORY_KB},t=${ARGON2_ITERATIONS},p=${ARGON2_PARALLELISM}$${salt.toString('hex')}$${Buffer.from(digest).toString('hex')}`;
}

/**
 * Verifies a plaintext PIN or password against an Argon2id PHC hash in constant time.
 */
export function verifyPinOrPassword(secret: string, storedHash: string): boolean {
  if (!secret || !storedHash) {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[1] !== 'argon2id') {
    return false;
  }
  const versionPart = parts[2];
  const paramsPart = parts[3];
  const saltHex = parts[4];
  const hashHex = parts[5];
  if (versionPart !== 'v=19' || !paramsPart || !saltHex || !hashHex) {
    return false;
  }

  const paramMatch = /^m=(\d+),t=(\d+),p=(\d+)$/.exec(paramsPart);
  if (!paramMatch || !paramMatch[1] || !paramMatch[2] || !paramMatch[3]) {
    return false;
  }
  const m = Number.parseInt(paramMatch[1], 10);
  const t = Number.parseInt(paramMatch[2], 10);
  const p = Number.parseInt(paramMatch[3], 10);
  if (!Number.isFinite(m) || !Number.isFinite(t) || !Number.isFinite(p) || m <= 0 || t <= 0 || p <= 0) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (salt.length === 0 || expected.length === 0) {
    return false;
  }

  const actual = Buffer.from(
    argon2id(secret, salt, {
      m,
      t,
      p,
      dkLen: expected.length,
    }),
  );

  if (actual.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Computes progressive lockout duration for failed PIN attempts:
 * 5..9 -> 5 minutes, 10..14 -> 30 minutes, 15+ -> 24 hours (manager override required).
 */
export function computeLockoutPolicy(failedAttempts: number, nowMs = Date.now()): LockoutDecision {
  if (failedAttempts >= 15) {
    const durationMs = 24 * 60 * 60 * 1000;
    return {
      locked: true,
      lockedUntil: new Date(nowMs + durationMs).toISOString(),
      tier: 'tier_15_attempts',
      durationMs,
    };
  }
  if (failedAttempts >= 10) {
    const durationMs = 30 * 60 * 1000;
    return {
      locked: true,
      lockedUntil: new Date(nowMs + durationMs).toISOString(),
      tier: 'tier_10_attempts',
      durationMs,
    };
  }
  if (failedAttempts >= 5) {
    const durationMs = 5 * 60 * 1000;
    return {
      locked: true,
      lockedUntil: new Date(nowMs + durationMs).toISOString(),
      tier: 'tier_5_attempts',
      durationMs,
    };
  }
  return {
    locked: false,
    lockedUntil: null,
    tier: 'none',
    durationMs: 0,
  };
}

/**
 * Computes deterministic SHA-256 hex digest for MCP and device bearer tokens.
 */
export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

interface PinLockoutMirrorEntry {
  failedAttempts: number;
  lockedUntilMs: number | null;
}

const pinLockoutMirrorByDb = new WeakMap<DatabaseSync, Map<string, PinLockoutMirrorEntry>>();

function getDbLockoutMap(db: DatabaseSync): Map<string, PinLockoutMirrorEntry> {
  let map = pinLockoutMirrorByDb.get(db);
  if (!map) {
    map = new Map<string, PinLockoutMirrorEntry>();
    pinLockoutMirrorByDb.set(db, map);
  }
  return map;
}

export function clearUserPinLockoutMirror(db: DatabaseSync, userId: string): void {
  const map = pinLockoutMirrorByDb.get(db);
  if (map) {
    map.delete(userId);
  }
}

export function getEffectiveUserLockoutState(
  db: DatabaseSync,
  userId: string,
  dbFailedAttempts: number,
  dbLockedUntil: string | null,
): PinLockoutMirrorEntry {
  const mem = pinLockoutMirrorByDb.get(db)?.get(userId);
  const dbLockedMs = dbLockedUntil !== null ? Date.parse(dbLockedUntil) : Number.NaN;
  const normalizedDbMs = Number.isFinite(dbLockedMs) ? dbLockedMs : null;
  const failedAttempts = Math.max(dbFailedAttempts, mem?.failedAttempts ?? 0);
  let lockedUntilMs: number | null = normalizedDbMs;
  if (mem?.lockedUntilMs !== null && mem?.lockedUntilMs !== undefined) {
    lockedUntilMs =
      lockedUntilMs !== null ? Math.max(lockedUntilMs, mem.lockedUntilMs) : mem.lockedUntilMs;
  }
  return { failedAttempts, lockedUntilMs };
}

export function recordFailedPinAttemptInMirror(
  db: DatabaseSync,
  userId: string,
  failedAttempts: number,
  lockedUntilIso: string | null,
): void {
  const lockedMs = lockedUntilIso !== null ? Date.parse(lockedUntilIso) : Number.NaN;
  getDbLockoutMap(db).set(userId, {
    failedAttempts,
    lockedUntilMs: Number.isFinite(lockedMs) ? lockedMs : null,
  });
}

/**
 * Verifies a user's PIN with 5/10/15 progressive lockout that survives transaction rollbacks
 * when called inside throwing action handlers.
 */
export function verifyDbUserPinWithLockout(
  db: DatabaseSync,
  params: {
    userId: string;
    rawPin: string;
    nowMs?: number;
    errorPrefix?: 'INVALID_PIN' | 'RBAC_OVERRIDE_DENIED';
  },
): void {
  const row = db
    .prepare(
      `SELECT id, is_active, pin_code_hash, pin_failed_attempts, pin_locked_until
       FROM users
       WHERE id = ?`,
    )
    .get(params.userId) as
    | {
        id: string;
        is_active: number;
        pin_code_hash: string;
        pin_failed_attempts: number;
        pin_locked_until: string | null;
      }
    | undefined;

  if (!row || row.is_active !== 1) {
    throw new Error(`USER_NOT_FOUND_OR_INACTIVE: '${params.userId}'`);
  }

  const nowMs = params.nowMs ?? Date.now();
  const state = getEffectiveUserLockoutState(
    db,
    row.id,
    row.pin_failed_attempts,
    row.pin_locked_until,
  );

  if (state.lockedUntilMs !== null && state.lockedUntilMs > nowMs) {
    const lockedIso = new Date(state.lockedUntilMs).toISOString();
    if (params.errorPrefix === 'RBAC_OVERRIDE_DENIED') {
      throw new Error(`RBAC_OVERRIDE_DENIED: PIN_LOCKED for user '${row.id}' until ${lockedIso}`);
    }
    throw new Error(`PIN_LOCKED: user '${row.id}' is locked until ${lockedIso}`);
  }

  if (verifyPinOrPassword(params.rawPin, row.pin_code_hash)) {
    clearUserPinLockoutMirror(db, row.id);
    db.prepare('UPDATE users SET pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = ?').run(
      row.id,
    );
    return;
  }

  const nextAttempts = state.failedAttempts + 1;
  const policy = computeLockoutPolicy(nextAttempts, nowMs);
  recordFailedPinAttemptInMirror(db, row.id, nextAttempts, policy.lockedUntil);
  db.prepare('UPDATE users SET pin_failed_attempts = ?, pin_locked_until = ? WHERE id = ?').run(
    nextAttempts,
    policy.lockedUntil,
    row.id,
  );

  if (params.errorPrefix === 'RBAC_OVERRIDE_DENIED') {
    throw new Error(
      policy.locked
        ? `RBAC_OVERRIDE_DENIED: invalid manager PIN (PIN_LOCKED until ${policy.lockedUntil ?? ''})`
        : 'RBAC_OVERRIDE_DENIED: invalid manager PIN',
    );
  }
  if (policy.locked) {
    throw new Error(
      `PIN_LOCKED (INVALID_PIN): user '${row.id}' locked until ${policy.lockedUntil ?? ''} after ${nextAttempts} failed attempts`,
    );
  }
  throw new Error(`INVALID_PIN: PIN verification failed for user '${row.id}'`);
}

/**
 * Ensures a user-supplied filesystem path resolves strictly inside one of the approved root directories.
 */
export function assertPathWithinAllowedRoots(
  candidatePath: string,
  allowedRoots: readonly string[],
  options: {
    label: string;
    allowExactRoot?: boolean;
    allowedExtensions?: readonly string[];
  },
): string {
  if (!candidatePath || candidatePath.includes('\0')) {
    throw new Error(`PATH_FORBIDDEN: ${options.label} contains invalid characters`);
  }
  const resolved = path.resolve(candidatePath);
  const baseNameLower = path.basename(resolved).toLowerCase();
  if (baseNameLower === 'developer-gate.json') {
    throw new Error(`PATH_FORBIDDEN: ${options.label} cannot target protected system files`);
  }
  if (options.allowedExtensions && options.allowedExtensions.length > 0) {
    const ext = path.extname(resolved).toLowerCase();
    if (!options.allowedExtensions.includes(ext)) {
      throw new Error(
        `PATH_FORBIDDEN: ${options.label} extension '${ext || '(none)'}' is not allowed`,
      );
    }
  }
  const isWin = process.platform === 'win32';
  const normResolved = isWin ? resolved.toLowerCase() : resolved;

  for (const root of allowedRoots) {
    if (!root) continue;
    const rootResolved = path.resolve(root);
    const normRoot = isWin ? rootResolved.toLowerCase() : rootResolved;
    const rel = path.relative(normRoot, normResolved);
    if (rel === '' && options.allowExactRoot) {
      return resolved;
    }
    if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return resolved;
    }
  }

  throw new Error(
    `PATH_FORBIDDEN: ${options.label} ('${resolved}') must stay within approved directories`,
  );
}
