import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  EventOutboxWorker,
  coreOutboxReplayAction,
  enqueueOutboxEvent,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p1-t03-'));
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

describe('Phase 1 EventOutboxWorker & Recovery', () => {
  it('P1-T03: enforces sequence_num ordering, moves failed events to dead_letter, supports core.outbox.replay (--dry-run and live), and recovers stuck processing events', () => {
    const db = openDatabase({ dbPath: createTempDbPath('p1-t03.db') });
    try {
      applySchemaAndSeeds(db);

      const evt1 = enqueueOutboxEvent(db, {
        eventType: 'test.seq.step',
        aggregateType: 'order',
        aggregateId: 'agg_order_1',
        payload: { seq: 1 },
        maxAttempts: 2,
      });
      const evt2 = enqueueOutboxEvent(db, {
        eventType: 'test.seq.step',
        aggregateType: 'order',
        aggregateId: 'agg_order_1',
        payload: { seq: 2 },
        maxAttempts: 2,
      });

      let shouldFailSeq1 = true;
      const deliveredOrder: number[] = [];

      const worker = new EventOutboxWorker(db, {
        'test.seq.step': (row) => {
          const parsed = JSON.parse(row.payload_json) as { seq: number };
          if (parsed.seq === 1 && shouldFailSeq1) {
            throw new Error('Transient handler error');
          }
          deliveredOrder.push(parsed.seq);
        },
      });

      // Attempt 1: seq 1 fails -> stays pending (1 < 2), seq 2 blocked by seq 1
      worker.tick(300_000);
      expect(deliveredOrder).toEqual([]);

      // Attempt 2: seq 1 fails again -> moves to dead_letter; seq 2 still blocked!
      worker.tick(300_000);
      expect(deliveredOrder).toEqual([]);

      const deadRow = db
        .prepare('SELECT status, attempts FROM event_outbox WHERE id = ?')
        .get(evt1) as { status: string; attempts: number };
      expect(deadRow.status).toBe('dead_letter');
      expect(deadRow.attempts).toBe(2);

      const evt2Row = db
        .prepare('SELECT status FROM event_outbox WHERE id = ?')
        .get(evt2) as { status: string };
      expect(evt2Row.status).toBe('pending');

      // Dry-run replay leaves dead_letter untouched
      const dryReplay = coreOutboxReplayAction.execute(
        { all: true },
        { db, actorType: 'system', dryRun: true },
      );
      expect(dryReplay.dryRun).toBe(true);
      expect(dryReplay.data.replayedCount).toBe(1);
      expect(dryReplay.data.eventIds).toEqual([evt1]);

      const stillDead = db
        .prepare('SELECT status FROM event_outbox WHERE id = ?')
        .get(evt1) as { status: string };
      expect(stillDead.status).toBe('dead_letter');

      // Live replay resets dead_letter -> pending and clears attempts
      shouldFailSeq1 = false;
      const liveReplay = coreOutboxReplayAction.execute(
        { all: true },
        { db, actorType: 'system', dryRun: false },
      );
      expect(liveReplay.data.replayedCount).toBe(1);

      const tickResult = worker.tick(300_000);
      expect(tickResult.processed).toBe(2);
      expect(deliveredOrder).toEqual([1, 2]);

      // Stuck 'processing' event older than 5 minutes (6 minutes ago)
      const staleCreatedAt = new Date(Date.now() - 6 * 60_000).toISOString();
      db.prepare(
        `INSERT INTO event_outbox (
          id, event_type, aggregate_type, aggregate_id, shift_id, sequence_num,
          payload_json, status, attempts, max_attempts, created_at
        ) VALUES ('evt_stale_1', 'test.seq.step', 'order', 'agg_order_stale', NULL, 1, '{"seq":99}', 'processing', 1, 5, ?)`,
      ).run(staleCreatedAt);

      const recoveryTick = worker.tick(300_000);
      expect(recoveryTick.recovered).toBe(1);
      expect(recoveryTick.processed).toBe(1);
      expect(deliveredOrder).toEqual([1, 2, 99]);

      const recoveredRow = db
        .prepare("SELECT status FROM event_outbox WHERE id = 'evt_stale_1'")
        .get() as { status: string };
      expect(recoveredRow.status).toBe('done');
    } finally {
      db.close();
    }
  });
});
