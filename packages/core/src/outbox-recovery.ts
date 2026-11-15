import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface OutboxEventInput {
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  shiftId?: string | null;
  payload: Record<string, unknown>;
}

export interface OutboxRow {
  id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  shift_id: string | null;
  sequence_num: number;
  payload_json: string;
  status: string;
  attempts: number;
  max_attempts: number;
  retry_after: string | null;
  created_at: string;
  processed_at: string | null;
  error: string | null;
}

export type OutboxEventHandler = (event: OutboxRow, db: DatabaseSync) => void;

/**
 * Inserts an event into event_outbox within the caller's active SQLite transaction.
 */
export function enqueueOutboxEvent(db: DatabaseSync, input: OutboxEventInput): string {
  const seqRow = db
    .prepare(
      'SELECT COALESCE(MAX(sequence_num), 0) + 1 AS next_seq FROM event_outbox WHERE aggregate_id = ?',
    )
    .get(input.aggregateId) as { next_seq: number } | undefined;
  const sequenceNum = seqRow ? seqRow.next_seq : 1;
  const id = `evt_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();

  db.prepare(
    `INSERT INTO event_outbox (
      id, event_type, aggregate_type, aggregate_id, shift_id, sequence_num,
      payload_json, status, attempts, max_attempts, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, 5, ?)`,
  ).run(
    id,
    input.eventType,
    input.aggregateType,
    input.aggregateId,
    input.shiftId ?? null,
    sequenceNum,
    JSON.stringify(input.payload),
    createdAt,
  );

  return id;
}

/**
 * Recovers stale 'processing' events back to 'pending' so crashed workers do not leave orphaned events.
 */
export function recoverStuckOutboxEvents(db: DatabaseSync, staleAfterMs = 300_000): number {
  const cutoffIso = new Date(Date.now() - staleAfterMs).toISOString();
  const result = db
    .prepare(
      `UPDATE event_outbox
       SET status = 'pending'
       WHERE status = 'processing' AND created_at <= ?`,
    )
    .run(cutoffIso);
  return Number(result.changes);
}

/**
 * Processes pending outbox events in sequence_num order and marks them done or dead_letter.
 */
export function processPendingOutboxEvents(
  db: DatabaseSync,
  handlers: Record<string, OutboxEventHandler> = {},
): number {
  const pendingRows = db
    .prepare(
      `SELECT id, event_type, aggregate_type, aggregate_id, shift_id, sequence_num,
              payload_json, status, attempts, max_attempts, retry_after, created_at, processed_at, error
       FROM event_outbox
       WHERE status = 'pending'
       ORDER BY created_at ASC, sequence_num ASC`,
    )
    .all() as unknown as OutboxRow[];

  let processedCount = 0;

  for (const row of pendingRows) {
    const claimResult = db
      .prepare(
        `UPDATE event_outbox
         SET status = 'processing', attempts = attempts + 1
         WHERE id = ? AND status = 'pending'`,
      )
      .run(row.id);

    if (Number(claimResult.changes) === 0) {
      continue;
    }

    try {
      const handler = handlers[row.event_type];
      if (handler) {
        handler(row, db);
      }
      const processedAt = new Date().toISOString();
      db.prepare(
        `UPDATE event_outbox
         SET status = 'done', processed_at = ?, error = NULL
         WHERE id = ?`,
      ).run(processedAt, row.id);
      processedCount += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const nextAttempts = row.attempts + 1;
      const nextStatus = nextAttempts >= row.max_attempts ? 'dead_letter' : 'pending';
      db.prepare(
        `UPDATE event_outbox
         SET status = ?, error = ?
         WHERE id = ?`,
      ).run(nextStatus, message, row.id);
    }
  }

  return processedCount;
}
