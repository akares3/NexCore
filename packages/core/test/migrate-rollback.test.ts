import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, runMigration, runRollback } from '@nexcore/database';

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p1-t04-'));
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

describe('Phase 1 Migration & Rollback', () => {
  it('P1-T04: runs db:migrate -> db:rollback -> db:migrate cleanly and logs rollback & migration duration in audit_logs', () => {
    const dbPath = createTempDbPath('p1-t04.db');

    const initialMig = runMigration(dbPath);
    expect(initialMig.fromVersion).toBe(0);
    expect(initialMig.toVersion).toBe(2);

    const rbResult = runRollback(dbPath);
    expect(rbResult.fromVersion).toBe(2);
    expect(rbResult.toVersion).toBe(1);
    expect(rbResult.durationMs).toBeGreaterThanOrEqual(0);

    const dbMid = openDatabase({ dbPath });
    try {
      const verMid = dbMid.prepare('PRAGMA user_version;').get() as { user_version: number };
      expect(verMid.user_version).toBe(1);

      const idxMid = dbMid
        .prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'index' AND name = 'idx_event_outbox_status_seq'")
        .get() as { cnt: number };
      expect(idxMid.cnt).toBe(0);

      const rbAudit = dbMid
        .prepare("SELECT action_name, after_json FROM audit_logs WHERE action_name = 'db.rollback'")
        .get() as { action_name: string; after_json: string } | undefined;
      expect(rbAudit?.action_name).toBe('db.rollback');
      const rbParsed = JSON.parse(rbAudit?.after_json ?? '{}') as { duration_ms?: number };
      expect(typeof rbParsed.duration_ms).toBe('number');
    } finally {
      dbMid.close();
    }

    const reMig = runMigration(dbPath);
    expect(reMig.fromVersion).toBe(1);
    expect(reMig.toVersion).toBe(2);

    const dbAfter = openDatabase({ dbPath });
    try {
      const verAfter = dbAfter.prepare('PRAGMA user_version;').get() as { user_version: number };
      expect(verAfter.user_version).toBe(2);

      const idxAfter = dbAfter
        .prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'index' AND name = 'idx_event_outbox_status_seq'")
        .get() as { cnt: number };
      expect(idxAfter.cnt).toBe(1);

      const migAudit = dbAfter
        .prepare("SELECT action_name, after_json FROM audit_logs WHERE action_name = 'db.migrate'")
        .get() as { action_name: string; after_json: string } | undefined;
      expect(migAudit?.action_name).toBe('db.migrate');
      const migParsed = JSON.parse(migAudit?.after_json ?? '{}') as { duration_ms?: number };
      expect(typeof migParsed.duration_ms).toBe('number');
    } finally {
      dbAfter.close();
    }
  });
});
