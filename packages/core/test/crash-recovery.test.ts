import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  CrashInjectionError,
  defineAction,
  processPendingOutboxEvents,
  recoverStuckOutboxEvents,
  resolveCrashPointFromEnv,
} from '../src/index.js';

interface TestSettingInput {
  key: string;
  value: string;
}

interface TestSettingOutput {
  key: string;
  value: string;
  updatedAt: string;
}

const upsertTestSettingAction = defineAction<TestSettingInput, TestSettingOutput>({
  name: 'core.testSetting.upsert',
  module: 'core',
  permissionCode: 'core.org.manage',
  description: 'Internal core action for testing atomic transactions and outbox crash recovery.',
  supportsIdempotency: true,
  supportsDryRun: true,
  entityType: 'settings',
  validate: (raw) => {
    const obj = raw as Record<string, unknown>;
    if (typeof obj['key'] !== 'string' || typeof obj['value'] !== 'string') {
      throw new Error('key and value strings are required');
    }
    return { key: obj['key'], value: obj['value'] };
  },
  getEntityId: (input) => input.key,
  buildOutboxEvent: (input, output) => ({
    eventType: 'core.test_setting.updated',
    aggregateType: 'settings',
    aggregateId: input.key,
    payload: { key: input.key, value: output.value },
  }),
  handler: (ctx, input) => {
    const updatedAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, 'GLOBAL', ?, ?)
         ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(input.key, JSON.stringify({ value: input.value }), updatedAt);
    return { key: input.key, value: input.value, updatedAt };
  },
});

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-crash-'));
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

describe('Phase 0 Crash Recovery Injection', () => {
  it('P0-T04: before-commit crash rolls back data, audit_logs, and event_outbox atomically; after-commit-before-outbox commits and recovers cleanly', () => {
    const dbBeforePath = createTempDbPath('before-commit.db');
    const dbBefore = openDatabase({ dbPath: dbBeforePath });
    try {
      applySchemaAndSeeds(dbBefore);

      expect(() => {
        upsertTestSettingAction.execute(
          { key: 'crash_key', value: 'should_rollback' },
          { db: dbBefore, actorType: 'system', crashAt: 'before-commit' },
        );
      }).toThrow(CrashInjectionError);

      const settingsCount = dbBefore
        .prepare("SELECT COUNT(*) AS cnt FROM settings WHERE key = 'crash_key'")
        .get() as { cnt: number };
      const auditCount = dbBefore
        .prepare('SELECT COUNT(*) AS cnt FROM audit_logs')
        .get() as { cnt: number };
      const outboxCount = dbBefore
        .prepare('SELECT COUNT(*) AS cnt FROM event_outbox')
        .get() as { cnt: number };

      expect(settingsCount.cnt).toBe(0);
      expect(auditCount.cnt).toBe(0);
      expect(outboxCount.cnt).toBe(0);
    } finally {
      dbBefore.close();
    }

    const dbAfterPath = createTempDbPath('after-commit.db');
    const dbAfter = openDatabase({ dbPath: dbAfterPath });
    try {
      applySchemaAndSeeds(dbAfter);

      expect(() => {
        upsertTestSettingAction.execute(
          { key: 'recover_key', value: 'durable_value' },
          { db: dbAfter, actorType: 'system', crashAt: 'after-commit-before-outbox' },
        );
      }).toThrow(CrashInjectionError);

      const settingRow = dbAfter
        .prepare("SELECT value_json FROM settings WHERE key = 'recover_key'")
        .get() as { value_json: string } | undefined;
      expect(settingRow?.value_json).toBe(JSON.stringify({ value: 'durable_value' }));

      const auditCount = dbAfter
        .prepare('SELECT COUNT(*) AS cnt FROM audit_logs')
        .get() as { cnt: number };
      expect(auditCount.cnt).toBe(1);

      const pendingRow = dbAfter
        .prepare('SELECT status FROM event_outbox')
        .get() as { status: string } | undefined;
      expect(pendingRow?.status).toBe('pending');

      const deliveredPayloads: string[] = [];
      recoverStuckOutboxEvents(dbAfter, 0);
      const processed = processPendingOutboxEvents(dbAfter, {
        'core.test_setting.updated': (evt) => {
          deliveredPayloads.push(evt.payload_json);
        },
      });

      expect(processed).toBe(1);
      expect(deliveredPayloads).toHaveLength(1);

      const doneRow = dbAfter
        .prepare('SELECT status, processed_at FROM event_outbox')
        .get() as { status: string; processed_at: string | null } | undefined;
      expect(doneRow?.status).toBe('done');
      expect(doneRow?.processed_at).toBeTruthy();
    } finally {
      dbAfter.close();
    }
  });

  it('honors NEXCORE_CRASH_AT environment variable when specified', () => {
    const activePoint = resolveCrashPointFromEnv();
    if (activePoint === 'none') {
      expect(activePoint).toBe('none');
      return;
    }

    const dbPath = createTempDbPath('env-crash.db');
    const db = openDatabase({ dbPath });
    try {
      applySchemaAndSeeds(db);

      expect(() => {
        upsertTestSettingAction.execute(
          { key: 'env_crash_key', value: 'env_val' },
          { db, actorType: 'system' },
        );
      }).toThrow(CrashInjectionError);

      const outboxCount = db
        .prepare('SELECT COUNT(*) AS cnt FROM event_outbox')
        .get() as { cnt: number };

      if (activePoint === 'before-commit') {
        expect(outboxCount.cnt).toBe(0);
      } else {
        expect(outboxCount.cnt).toBe(1);
        const processed = processPendingOutboxEvents(db);
        expect(processed).toBe(1);
      }
    } finally {
      db.close();
    }
  });
});
