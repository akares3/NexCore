import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  coreBackupRestoreAction,
  coreBackupRunAction,
  coreBackupRunDailyAction,
  coreBackupRunMonthlyAction,
  coreBackupVerifyAction,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 1 Encrypted Backups, Restore & Auto-Prune', () => {
  it('P1-T05: creates AES-256-GCM encrypted backups (salt+nonce), rejects wrong passphrase, restores SQLite DB cleanly, and auto-prunes old backups', () => {
    const workDir = createTempDir('nexcore-p1-t05-');
    const dbPath = path.join(workDir, 'live.db');
    const backupDir = path.join(workDir, 'backups');
    const restorePath = path.join(workDir, 'restored.db');

    const db = openDatabase({ dbPath });
    try {
      applySchemaAndSeeds(db);
      db.prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES ('backup_marker', 'branch_br1', '{"verified":true}', '2026-11-17T00:00:00Z')`,
      ).run();

      const passphrase = 'strong-branch-passphrase-2026';

      const hourly = coreBackupRunAction.execute(
        {
          branch_id: 'branch_br1',
          backup_type: 'hourly_encrypted',
          output_dir: backupDir,
          passphrase,
        },
        { db, actorType: 'system' },
      );

      expect(hourly.data.encryptionVerified).toBe(true);
      expect(hourly.data.salt).toHaveLength(32);
      expect(hourly.data.nonce).toHaveLength(24);
      expect(fs.existsSync(hourly.data.filePath)).toBe(true);

      const first16 = fs.readFileSync(hourly.data.filePath).subarray(0, 16);
      expect(first16).toHaveLength(16);
      expect(first16.toString('latin1')).not.toBe('SQLite format 3\0');
      expect(first16.subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3');

      // Wrong passphrase must fail both verify and restore
      expect(() => {
        coreBackupVerifyAction.execute(
          { backup_id: hourly.data.id, passphrase: 'wrong-passphrase' },
          { db, actorType: 'system' },
        );
      }).toThrow(/BACKUP_DECRYPTION_FAILED/);

      expect(() => {
        coreBackupRestoreAction.execute(
          {
            backup_id: hourly.data.id,
            target_path: restorePath,
            restore_device_id: 'device_srv_br1',
            passphrase: 'wrong-passphrase',
          },
          { db, actorType: 'system' },
        );
      }).toThrow(/BACKUP_DECRYPTION_FAILED/);

      // Right passphrase verifies and restores cleanly
      const verifyOk = coreBackupVerifyAction.execute(
        { backup_id: hourly.data.id, passphrase },
        { db, actorType: 'system' },
      );
      expect(verifyOk.data.checksumValid).toBe(true);
      expect(verifyOk.data.nonPlaintextHeader).toBe(true);
      expect(verifyOk.data.decryptionVerified).toBe(true);

      const restoreOk = coreBackupRestoreAction.execute(
        {
          backup_id: hourly.data.id,
          target_path: restorePath,
          restore_device_id: 'device_srv_br1',
          passphrase,
        },
        { db, actorType: 'system' },
      );
      expect(restoreOk.data.integrityCheck).toBe('ok');
      expect(restoreOk.data.verifiedRestore).toBe(true);

      const restoredDb = openDatabase({ dbPath: restorePath });
      try {
        const marker = restoredDb
          .prepare("SELECT value_json FROM settings WHERE key = 'backup_marker'")
          .get() as { value_json: string } | undefined;
        expect(marker?.value_json).toBe('{"verified":true}');
      } finally {
        restoredDb.close();
      }

      // Daily & Monthly backups use distinct salts and nonces
      const daily1 = coreBackupRunDailyAction.execute(
        { branch_id: 'branch_br1', output_dir: backupDir, passphrase, retention_count: 1 },
        { db, actorType: 'system' },
      );
      const daily2 = coreBackupRunDailyAction.execute(
        { branch_id: 'branch_br1', output_dir: backupDir, passphrase, retention_count: 1 },
        { db, actorType: 'system' },
      );
      expect(daily1.data.salt).not.toBe(daily2.data.salt);
      expect(daily1.data.nonce).not.toBe(daily2.data.nonce);
      expect(daily2.data.prunedIds).toContain(daily1.data.id);
      expect(fs.existsSync(daily1.data.filePath)).toBe(false);
      expect(fs.existsSync(daily2.data.filePath)).toBe(true);

      const prunedRow = db
        .prepare('SELECT pruned_at FROM backups_log WHERE id = ?')
        .get(daily1.data.id) as { pruned_at: string | null };
      expect(prunedRow.pruned_at).toBeTruthy();

      const monthly = coreBackupRunMonthlyAction.execute(
        { branch_id: 'branch_br1', output_dir: backupDir, passphrase },
        { db, actorType: 'system' },
      );
      expect(monthly.data.backupType).toBe('monthly_encrypted');
      expect(fs.existsSync(monthly.data.filePath)).toBe(true);
    } finally {
      db.close();
    }
  });
});
