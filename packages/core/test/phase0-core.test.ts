import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_TRIGGER_NAMES,
  applySchemaAndSeeds,
  openDatabase,
  verifyBootGuard,
} from '@nexcore/database';
import { createMcpHttpServer, systemPingAction } from '../src/index.js';

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p0-'));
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

describe('Phase 0 Core Foundation', () => {
  it('P0-T01: system.ping returns ok:true, PRAGMA foreign_keys=ON enforces FKs, and full schema/seeds pass boot guard', () => {
    const dbPath = createTempDbPath('t01.db');
    const db = openDatabase({ dbPath });
    try {
      const fkPragma = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys: number };
      expect(fkPragma.foreign_keys).toBe(1);

      applySchemaAndSeeds(db);
      verifyBootGuard(db);

      const tableCount = db
        .prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table'")
        .get() as { cnt: number };
      expect(tableCount.cnt).toBe(61);

      const triggerCount = db
        .prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'trigger'")
        .get() as { cnt: number };
      expect(triggerCount.cnt).toBe(ALL_TRIGGER_NAMES.length);
      expect(triggerCount.cnt).toBe(16);

      const roleCount = db.prepare('SELECT COUNT(*) AS cnt FROM roles').get() as { cnt: number };
      expect(roleCount.cnt).toBe(7);

      const permCount = db
        .prepare('SELECT COUNT(*) AS cnt FROM permissions')
        .get() as { cnt: number };
      expect(permCount.cnt).toBe(66);

      const accCount = db.prepare('SELECT COUNT(*) AS cnt FROM accounts').get() as { cnt: number };
      expect(accCount.cnt).toBe(35);

      expect(() => {
        db.prepare(
          `INSERT INTO branches (id, organization_id, code, name, created_at)
           VALUES ('bad_branch', 'nonexistent_org', 'BAD', 'Bad Branch', '2026-01-01T00:00:00Z')`,
        ).run();
      }).toThrow(/FOREIGN KEY constraint failed/);

      const pingRes = systemPingAction.execute(
        { message: 'hello-phase-0' },
        { db, actorType: 'system', crashAt: 'none' },
      );
      expect(pingRes.ok).toBe(true);
      expect(pingRes.data.pong).toBe(true);
      expect(pingRes.data.message).toBe('hello-phase-0');
    } finally {
      db.close();
    }
  });

  it('P0-T02: system.ping --dry-run leaves audit_logs at 0 while real execution inserts +1 audit row', () => {
    const dbPath = createTempDbPath('t02.db');
    const db = openDatabase({ dbPath });
    try {
      applySchemaAndSeeds(db);

      const dryRunResult = systemPingAction.execute(
        {},
        { db, actorType: 'system', dryRun: true, crashAt: 'none' },
      );
      expect(dryRunResult.ok).toBe(true);
      expect(dryRunResult.dryRun).toBe(true);
      expect(dryRunResult.auditId).toBeNull();

      const countAfterDryRun = db
        .prepare('SELECT COUNT(*) AS cnt FROM audit_logs')
        .get() as { cnt: number };
      expect(countAfterDryRun.cnt).toBe(0);

      const liveResult = systemPingAction.execute(
        {},
        { db, actorType: 'system', dryRun: false, crashAt: 'none' },
      );
      expect(liveResult.ok).toBe(true);
      expect(liveResult.dryRun).toBe(false);
      expect(liveResult.auditId).toBeTruthy();

      const countAfterLive = db
        .prepare("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action_name = 'system.ping'")
        .get() as { cnt: number };
      expect(countAfterLive.cnt).toBe(1);
    } finally {
      db.close();
    }
  });

  it('P0-T03: idempotency key deduplicates repeated system.ping execution and records deduplicated_of_audit_id', () => {
    const dbPath = createTempDbPath('t03.db');
    const db = openDatabase({ dbPath });
    try {
      applySchemaAndSeeds(db);
      const key = 'idem-p0-t03-key';

      const first = systemPingAction.execute(
        { message: 'first-run' },
        { db, actorType: 'system', idempotencyKey: key, crashAt: 'none' },
      );
      expect(first.deduplicated).toBe(false);
      expect(first.data.message).toBe('first-run');

      const second = systemPingAction.execute(
        { message: 'second-run-should-dedup' },
        { db, actorType: 'system', idempotencyKey: key, crashAt: 'none' },
      );
      expect(second.deduplicated).toBe(true);
      expect(second.data.message).toBe('first-run');

      const rows = db
        .prepare(
          `SELECT id, deduplicated_of_audit_id
           FROM audit_logs
           WHERE idempotency_key = ?
           ORDER BY rowid ASC`,
        )
        .all(key) as Array<{ id: string; deduplicated_of_audit_id: string | null }>;
      expect(rows).toHaveLength(2);
      expect(rows[0]?.deduplicated_of_audit_id).toBeNull();
      expect(rows[1]?.deduplicated_of_audit_id).toBe(rows[0]?.id);
    } finally {
      db.close();
    }
  });

  it('enforces bearer authentication on localhost MCP server and lists system.ping', async () => {
    const server = createMcpHttpServer({
      host: '127.0.0.1',
      port: 0,
      token: 'secret-mcp-token',
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });

    try {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected TCP address from server');
      }
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const unauthRes = await fetch(`${baseUrl}/tools/list`);
      expect(unauthRes.status).toBe(401);

      const authRes = await fetch(`${baseUrl}/tools/list`, {
        headers: { Authorization: 'Bearer secret-mcp-token' },
      });
      expect(authRes.status).toBe(200);
      const body = (await authRes.json()) as {
        ok: boolean;
        tools: Array<{ name: string }>;
      };
      expect(body.ok).toBe(true);
      expect(body.tools.some((t) => t.name === 'system.ping')).toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
