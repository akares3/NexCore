import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeLockoutPolicy,
  hashPinOrPassword,
  verifyPinOrPassword,
} from '@nexcore/core';
import type {
  PluginEntitlementContext,
  PluginEntitlementProvider,
  PluginEntitlementResult,
} from './types.js';

export const DEFAULT_INITIAL_DEVELOPER_PIN = '999999';

export interface StoredDeveloperGateState {
  pin_hash: string;
  failed_attempts: number;
  last_failed_at: string | null;
  locked_until: string | null;
  updated_at: string;
}

export interface LocalDeveloperPinProviderOptions {
  gateFilePath?: string;
  nexcoreHome?: string;
  inMemoryOnly?: boolean;
  initialPin?: string;
}

export function getDeveloperGateFilePath(nexcoreHome?: string): string {
  const home =
    nexcoreHome || process.env['NEXCORE_HOME'] || path.join(os.homedir(), '.nexcore');
  return path.join(home, 'developer-gate.json');
}

export class LocalDeveloperPinProvider implements PluginEntitlementProvider {
  public readonly id = 'local_developer_pin';
  private readonly gateFilePath: string | null;
  private readonly inMemoryOnly: boolean;
  private inMemoryState: StoredDeveloperGateState | null = null;
  private readonly initialPin: string;

  public constructor(options: LocalDeveloperPinProviderOptions = {}) {
    this.inMemoryOnly = options.inMemoryOnly ?? false;
    this.initialPin =
      options.initialPin ||
      process.env['NEXCORE_DEV_PIN'] ||
      DEFAULT_INITIAL_DEVELOPER_PIN;

    if (this.inMemoryOnly) {
      this.gateFilePath = null;
      this.inMemoryState = {
        pin_hash: hashPinOrPassword(this.initialPin),
        failed_attempts: 0,
        last_failed_at: null,
        locked_until: null,
        updated_at: new Date().toISOString(),
      };
    } else {
      this.gateFilePath =
        options.gateFilePath || getDeveloperGateFilePath(options.nexcoreHome);
    }
  }

  public verifyEntitlement(ctx: PluginEntitlementContext): PluginEntitlementResult {
    if (ctx.allowTestBypass) {
      return { allowed: true };
    }

    let state: StoredDeveloperGateState;
    try {
      state = this.loadState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        allowed: false,
        reason: msg.startsWith('DEVELOPER_GATE_CORRUPTED')
          ? 'DEVELOPER_GATE_CORRUPTED'
          : 'DEVELOPER_PIN_REQUIRED',
      };
    }
    const nowMs = Date.now();

    if (state.locked_until) {
      const lockTime = new Date(state.locked_until).getTime();
      if (lockTime > nowMs) {
        const lockout = computeLockoutPolicy(state.failed_attempts, nowMs);
        return {
          allowed: false,
          reason: 'DEVELOPER_PIN_LOCKED_OUT',
          lockoutRemainingMs: Math.max(0, lockTime - nowMs),
          tier: lockout.tier,
        };
      }
    }

    if (
      !ctx.developerPin ||
      typeof ctx.developerPin !== 'string' ||
      ctx.developerPin.trim().length === 0
    ) {
      return {
        allowed: false,
        reason: 'DEVELOPER_PIN_REQUIRED',
      };
    }

    const isValid = verifyPinOrPassword(ctx.developerPin.trim(), state.pin_hash);
    if (!isValid) {
      state.failed_attempts += 1;
      state.last_failed_at = new Date(nowMs).toISOString();
      const lockout = computeLockoutPolicy(state.failed_attempts, nowMs);
      if (lockout.locked && lockout.lockedUntil) {
        state.locked_until = lockout.lockedUntil;
      }
      this.saveState(state);
      return {
        allowed: false,
        reason: 'INVALID_DEVELOPER_PIN',
        lockoutRemainingMs: lockout.durationMs,
        tier: lockout.tier,
      };
    }

    state.failed_attempts = 0;
    state.last_failed_at = null;
    state.locked_until = null;
    this.saveState(state);

    return { allowed: true };
  }

  public setPin(newPin: string): void {
    if (!newPin || newPin.trim().length === 0) {
      throw new Error('DEVELOPER_PIN_EMPTY: new PIN cannot be empty');
    }
    const state = this.loadState();
    state.pin_hash = hashPinOrPassword(newPin.trim());
    state.failed_attempts = 0;
    state.locked_until = null;
    state.last_failed_at = null;
    state.updated_at = new Date().toISOString();
    this.saveState(state);
  }

  public resetLockout(): void {
    const state = this.loadState();
    state.failed_attempts = 0;
    state.locked_until = null;
    state.updated_at = new Date().toISOString();
    this.saveState(state);
  }

  public isLocked(): boolean {
    const state = this.loadState();
    if (!state.locked_until) return false;
    return new Date(state.locked_until).getTime() > Date.now();
  }

  public getFailedAttempts(): number {
    return this.loadState().failed_attempts;
  }

  private loadState(): StoredDeveloperGateState {
    if (this.inMemoryState && (this.inMemoryOnly || !this.gateFilePath)) {
      return this.inMemoryState;
    }

    if (this.inMemoryState) {
      return this.inMemoryState;
    }

    if (!this.gateFilePath) {
      throw new Error('GATE_FILE_UNAVAILABLE: developer gate file path is null');
    }

    const envHash = process.env['NEXCORE_DEV_PIN_HASH'];

    if (fs.existsSync(this.gateFilePath)) {
      try {
        const raw = fs.readFileSync(this.gateFilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<StoredDeveloperGateState>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Invalid developer gate JSON structure');
        }
        const resolvedPinHash = envHash || (typeof parsed.pin_hash === 'string' && parsed.pin_hash.length > 0 ? parsed.pin_hash : null);
        if (!resolvedPinHash) {
          throw new Error('Missing pin_hash in developer gate file');
        }
        return {
          pin_hash: resolvedPinHash,
          failed_attempts: typeof parsed.failed_attempts === 'number' ? parsed.failed_attempts : 0,
          last_failed_at: typeof parsed.last_failed_at === 'string' ? parsed.last_failed_at : null,
          locked_until: typeof parsed.locked_until === 'string' ? parsed.locked_until : null,
          updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : new Date().toISOString(),
        };
      } catch (err) {
        if (envHash) {
          return {
            pin_hash: envHash,
            failed_attempts: 0,
            last_failed_at: null,
            locked_until: null,
            updated_at: new Date().toISOString(),
          };
        }
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`DEVELOPER_GATE_CORRUPTED: ${msg}`);
      }
    }

    const initialState: StoredDeveloperGateState = {
      pin_hash: envHash || hashPinOrPassword(this.initialPin),
      failed_attempts: 0,
      last_failed_at: null,
      locked_until: null,
      updated_at: new Date().toISOString(),
    };
    this.saveState(initialState);
    return initialState;
  }

  private saveState(state: StoredDeveloperGateState): void {
    state.updated_at = new Date().toISOString();
    if (this.inMemoryOnly) {
      this.inMemoryState = { ...state };
      return;
    }

    if (!this.gateFilePath) return;

    try {
      fs.mkdirSync(path.dirname(this.gateFilePath), { recursive: true });
      fs.writeFileSync(this.gateFilePath, JSON.stringify(state, null, 2), 'utf8');
    } catch {
      // In read-only environments, fall back to in-memory state so lockouts persist
      this.inMemoryState = { ...state };
    }
  }
}
