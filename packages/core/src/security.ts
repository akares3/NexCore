import crypto from 'node:crypto';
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
