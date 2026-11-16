import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { coreBackupRestoreAction, coreBackupRunAction } from '../src/index.js';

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

describe('Backup Restore Gate Smoke Check', () => {
  it('completes encrypted backup and verified restore end-to-end', () => {
    const workDir = createTempDir('nexcore-gate-restore-');
    const db = openDatabase({ dbPath: path.join(workDir, 'gate.db') });
    try {
      applySchemaAndSeeds(db);
      const bkp = coreBackupRunAction.execute(
        {
          branch_id: 'branch_br1',
          backup_type: 'hourly_encrypted',
          output_dir: path.join(workDir, 'bkp'),
          passphrase: 'gate-passphrase-check',
        },
        { db, actorType: 'system' },
      );
      const res = coreBackupRestoreAction.execute(
        {
          backup_id: bkp.data.id,
          target_path: path.join(workDir, 'restored.db'),
          restore_device_id: 'device_srv_br1',
          passphrase: 'gate-passphrase-check',
        },
        { db, actorType: 'system' },
      );
      expect(res.data.verifiedRestore).toBe(true);
      expect(res.data.integrityCheck).toBe('ok');
    } finally {
      db.close();
    }
  });
});
