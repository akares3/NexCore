import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  coreAuthVerifyPinAction,
  coreRbacOverrideAction,
  coreUserCreateAction,
  hashPinOrPassword,
  verifyPinOrPassword,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p1-t01-'));
  tempDirs.push(dir);
  return path.join(dir, filename);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 1 Argon2id & Progressive Lockout', () => {
  it(
    'P1-T01: hashes PINs with Argon2id, enforces 5/10/15 progressive lockout, unlocks via core.rbac.override, and rejects invalid FKs',
    { timeout: 45000 },
    () => {
    const db = openDatabase({ dbPath: createTempDbPath('p1-t01.db') });
    try {
      const fkRow = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys: number };
      expect(fkRow.foreign_keys).toBe(1);

      applySchemaAndSeeds(db);

      expect(() => {
        db.prepare(
          `INSERT INTO devices (id, branch_id, code, name, device_type, device_token_hash, created_at)
           VALUES ('dev_bad', 'missing_branch', 'BAD', 'Bad Device', 'pos', 'hash', '2026-01-01T00:00:00Z')`,
        ).run();
      }).toThrow(/FOREIGN KEY constraint failed/);

      const directHash = hashPinOrPassword('4321');
      expect(directHash.startsWith('$argon2id$')).toBe(true);
      expect(directHash).not.toContain('4321');
      expect(verifyPinOrPassword('4321', directHash)).toBe(true);
      expect(verifyPinOrPassword('9999', directHash)).toBe(false);

      const managerRes = coreUserCreateAction.execute(
        {
          id: 'usr_mgr_p1',
          organization_id: 'org_default',
          branch_id: 'branch_br1',
          name: 'Branch Manager',
          role_id: 'role_manager',
          pin_code: '8888',
        },
        { db, actorType: 'system' },
      );
      expect(managerRes.data.id).toBe('usr_mgr_p1');

      const cashierRes = coreUserCreateAction.execute(
        {
          id: 'usr_cashier_p1',
          organization_id: 'org_default',
          branch_id: 'branch_br1',
          name: 'Branch Cashier',
          role_id: 'role_cashier',
          pin_code: '1234',
        },
        { db, actorType: 'system' },
      );
      expect(cashierRes.data.id).toBe('usr_cashier_p1');

      const storedUser = db
        .prepare('SELECT pin_code_hash FROM users WHERE id = ?')
        .get('usr_cashier_p1') as { pin_code_hash: string };
      expect(storedUser.pin_code_hash.startsWith('$argon2id$')).toBe(true);
      expect(storedUser.pin_code_hash).not.toContain('1234');

      const baseMs = Date.parse('2026-11-17T00:00:00.000Z');

      // 5 wrong attempts -> 5-minute lockout
      for (let i = 1; i <= 4; i += 1) {
        const res = coreAuthVerifyPinAction.execute(
          { user_id: 'usr_cashier_p1', pin_code: '0000', device_id: 'device_srv_br1', now_ms: baseMs + i },
          { db, actorType: 'system' },
        );
        expect(res.data.authenticated).toBe(false);
        expect(res.data.locked).toBe(false);
        expect(res.data.failed_attempts).toBe(i);
      }

      const fifthRes = coreAuthVerifyPinAction.execute(
        { user_id: 'usr_cashier_p1', pin_code: '0000', device_id: 'device_srv_br1', now_ms: baseMs + 5 },
        { db, actorType: 'system' },
      );
      expect(fifthRes.data.locked).toBe(true);
      expect(fifthRes.data.lockout_tier).toBe('tier_5_attempts');
      expect(fifthRes.data.failed_attempts).toBe(5);

      // Even correct PIN is rejected while locked
      const whileLocked = coreAuthVerifyPinAction.execute(
        { user_id: 'usr_cashier_p1', pin_code: '1234', device_id: 'device_srv_br1', now_ms: baseMs + 60_000 },
        { db, actorType: 'system' },
      );
      expect(whileLocked.data.authenticated).toBe(false);
      expect(whileLocked.data.reason).toBe('ACCOUNT_LOCKED');

      // After each 5-minute lock expires, continue failing up to 10 -> 30-minute lockout
      let simMs = baseMs;
      let lastRes = fifthRes.data;
      for (let i = 6; i <= 10; i += 1) {
        simMs += 6 * 60_000;
        const attempt = coreAuthVerifyPinAction.execute(
          { user_id: 'usr_cashier_p1', pin_code: '0000', device_id: 'device_srv_br1', now_ms: simMs },
          { db, actorType: 'system' },
        );
        lastRes = attempt.data;
      }
      expect(lastRes.failed_attempts).toBe(10);
      expect(lastRes.locked).toBe(true);
      expect(lastRes.lockout_tier).toBe('tier_10_attempts');

      // After each 30-minute lock expires, fail up to 15 -> 24-hour lockout
      for (let i = 11; i <= 15; i += 1) {
        simMs += 31 * 60_000;
        const attempt = coreAuthVerifyPinAction.execute(
          { user_id: 'usr_cashier_p1', pin_code: '0000', device_id: 'device_srv_br1', now_ms: simMs },
          { db, actorType: 'system' },
        );
        lastRes = attempt.data;
      }
      expect(lastRes.failed_attempts).toBe(15);
      expect(lastRes.locked).toBe(true);
      expect(lastRes.lockout_tier).toBe('tier_15_attempts');

      // Wrong manager PIN must fail override
      expect(() => {
        coreRbacOverrideAction.execute(
          {
            manager_user_id: 'usr_mgr_p1',
            manager_pin: '0000',
            target_action: 'core.auth.verifyPin',
            reason: 'Unlock cashier',
            target_user_id: 'usr_cashier_p1',
          },
          { db, actorType: 'user', actorId: 'usr_mgr_p1', deviceId: 'device_srv_br1' },
        );
      }).toThrow(/RBAC_OVERRIDE_DENIED/);

      // Valid manager override unlocks cashier immediately
      const unlockRes = coreRbacOverrideAction.execute(
        {
          manager_user_id: 'usr_mgr_p1',
          manager_pin: '8888',
          target_action: 'core.auth.verifyPin',
          reason: 'Manager verified cashier identity',
          target_user_id: 'usr_cashier_p1',
        },
        { db, actorType: 'user', actorId: 'usr_mgr_p1', deviceId: 'device_srv_br1' },
      );
      expect(unlockRes.data.approved).toBe(true);
      expect(unlockRes.data.unlocked_user_id).toBe('usr_cashier_p1');

      const loginAfterUnlock = coreAuthVerifyPinAction.execute(
        { user_id: 'usr_cashier_p1', pin_code: '1234', device_id: 'device_srv_br1', now_ms: simMs + 1000 },
        { db, actorType: 'system' },
      );
      expect(loginAfterUnlock.data.authenticated).toBe(true);
      expect(loginAfterUnlock.data.failed_attempts).toBe(0);
    } finally {
      db.close();
    }
  },
  );
});
