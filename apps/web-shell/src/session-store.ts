import crypto from 'node:crypto';
import type http from 'node:http';

export const SESSION_COOKIE_NAME = 'nexcore_sid';
export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const PIN_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
export const PIN_RATE_LIMIT_MAX_ATTEMPTS = 5;

export interface CreateSessionInput {
  userId: string;
  roleCode: string;
  branchId: string | null;
  name: string;
}

export interface SessionRecord {
  sid: string;
  userId: string;
  roleCode: string;
  branchId: string | null;
  name: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface SessionStoreOptions {
  ttlMs?: number;
  pinRateLimitWindowMs?: number;
  pinRateLimitMaxAttempts?: number;
}

/**
 * Extracts a normalized client IP address from the TCP socket (ignoring spoofable proxy headers).
 */
export function extractClientIp(req: http.IncomingMessage): string {
  const addr = req.socket?.remoteAddress;
  return typeof addr === 'string' && addr.trim().length > 0 ? addr.trim() : 'unknown';
}

/**
 * Parses the `nexcore_sid` cookie value from an HTTP `Cookie` header.
 */
export function parseSessionCookie(cookieHeader: string | string[] | undefined): string | null {
  if (!cookieHeader) {
    return null;
  }
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
  const parts = raw.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === SESSION_COOKIE_NAME) {
      const value = part.slice(eqIdx + 1).trim();
      return value.length > 0 ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

/**
 * Formats an `HttpOnly; SameSite=Lax; Path=/` cookie header value for `nexcore_sid`.
 */
export function buildSessionCookieHeader(sid: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(sid)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}

/**
 * Formats an expired `Set-Cookie` header to clear `nexcore_sid`.
 */
export function buildClearSessionCookieHeader(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

/**
 * Server-side in-memory `HttpOnly` session store with 12-hour TTL and per-IP quick-PIN rate limiting.
 */
export class InMemorySessionStore {
  private readonly ttlMs: number;
  private readonly pinRateLimitWindowMs: number;
  private readonly pinRateLimitMaxAttempts: number;
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly failedPinAttemptsByIp = new Map<string, number[]>();

  public constructor(options?: SessionStoreOptions) {
    this.ttlMs = options?.ttlMs ?? DEFAULT_SESSION_TTL_MS;
    this.pinRateLimitWindowMs = options?.pinRateLimitWindowMs ?? PIN_RATE_LIMIT_WINDOW_MS;
    this.pinRateLimitMaxAttempts = options?.pinRateLimitMaxAttempts ?? PIN_RATE_LIMIT_MAX_ATTEMPTS;
  }

  public createSession(input: CreateSessionInput, nowMs = Date.now()): SessionRecord {
    const sid = crypto.randomBytes(32).toString('hex');
    const record: SessionRecord = {
      sid,
      userId: input.userId,
      roleCode: input.roleCode,
      branchId: input.branchId,
      name: input.name,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
    };
    this.sessions.set(sid, record);
    return record;
  }

  public getSession(sid: string, nowMs = Date.now()): SessionRecord | null {
    const record = this.sessions.get(sid);
    if (!record) {
      return null;
    }
    if (nowMs > record.expiresAtMs) {
      this.sessions.delete(sid);
      return null;
    }
    return record;
  }

  public getSessionFromRequest(req: http.IncomingMessage, nowMs = Date.now()): SessionRecord | null {
    const sid = parseSessionCookie(req.headers.cookie);
    if (!sid) {
      return null;
    }
    return this.getSession(sid, nowMs);
  }

  public deleteSession(sid: string): void {
    this.sessions.delete(sid);
  }

  public deleteSessionFromRequest(req: http.IncomingMessage): void {
    const sid = parseSessionCookie(req.headers.cookie);
    if (sid) {
      this.sessions.delete(sid);
    }
  }

  public clearAll(): void {
    this.sessions.clear();
  }

  public getActiveSessionCount(nowMs = Date.now()): number {
    for (const [sid, record] of this.sessions.entries()) {
      if (nowMs > record.expiresAtMs) {
        this.sessions.delete(sid);
      }
    }
    return this.sessions.size;
  }

  public isPinLoginRateLimited(ip: string, nowMs = Date.now()): boolean {
    const recent = this.pruneAttempts(ip, nowMs);
    return recent.length >= this.pinRateLimitMaxAttempts;
  }

  public recordFailedPinLoginAttempt(ip: string, nowMs = Date.now()): number {
    const recent = this.pruneAttempts(ip, nowMs);
    recent.push(nowMs);
    this.failedPinAttemptsByIp.set(ip, recent);
    return recent.length;
  }

  public clearPinLoginFailures(ip: string): void {
    this.failedPinAttemptsByIp.delete(ip);
  }

  private pruneAttempts(ip: string, nowMs: number): number[] {
    const existing = this.failedPinAttemptsByIp.get(ip);
    if (!existing) {
      return [];
    }
    const cutoff = nowMs - this.pinRateLimitWindowMs;
    const recent = existing.filter((ts) => ts >= cutoff);
    if (recent.length === 0) {
      this.failedPinAttemptsByIp.delete(ip);
    } else {
      this.failedPinAttemptsByIp.set(ip, recent);
    }
    return recent;
  }
}
