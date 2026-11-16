import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface OutboxEventInput {
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  shiftId?: string | null;
  payload: Record<string, unknown>;
  maxAttempts?: number;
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
  const maxAttempts = input.maxAttempts ?? 5;

  db.prepare(
    `INSERT INTO event_outbox (
      id, event_type, aggregate_type, aggregate_id, shift_id, sequence_num,
      payload_json, status, attempts, max_attempts, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
  ).run(
    id,
    input.eventType,
    input.aggregateType,
    input.aggregateId,
    input.shiftId ?? null,
    sequenceNum,
    JSON.stringify(input.payload),
    maxAttempts,
    createdAt,
  );

  return id;
}

/**
 * Recovers stale 'processing' events (older than staleAfterMs, default 5 minutes) back to 'pending'.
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
       ORDER BY sequence_num ASC, created_at ASC`,
    )
    .all() as unknown as OutboxRow[];

  let processedCount = 0;

  for (const row of pendingRows) {
    const blockedByPrior = db
      .prepare(
        `SELECT 1 AS blocked
         FROM event_outbox
         WHERE aggregate_id = ?
           AND sequence_num < ?
           AND status NOT IN ('done', 'escalated')
         LIMIT 1`,
      )
      .get(row.aggregate_id, row.sequence_num) as { blocked: number } | undefined;

    if (blockedByPrior) {
      continue;
    }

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

export interface ReplayDeadLetterOptions {
  eventId?: string;
  all?: boolean;
  dryRun?: boolean;
}

export interface ReplayDeadLetterResult {
  replayedCount: number;
  eventIds: string[];
  dryRun: boolean;
}

/**
 * Replays dead_letter events back to pending (or previews them under dryRun).
 */
export function replayDeadLetterEvents(
  db: DatabaseSync,
  options: ReplayDeadLetterOptions,
): ReplayDeadLetterResult {
  const dryRun = options.dryRun ?? false;
  if (!options.eventId && !options.all) {
    throw new Error('Either eventId or all=true is required to replay dead_letter outbox events');
  }

  const targetRows = options.eventId
    ? (db
        .prepare("SELECT id FROM event_outbox WHERE id = ? AND status = 'dead_letter'")
        .all(options.eventId) as Array<{ id: string }>)
    : (db
        .prepare("SELECT id FROM event_outbox WHERE status = 'dead_letter' ORDER BY sequence_num ASC, created_at ASC")
        .all() as Array<{ id: string }>);

  const eventIds = targetRows.map((r) => r.id);
  if (dryRun || eventIds.length === 0) {
    return {
      replayedCount: eventIds.length,
      eventIds,
      dryRun,
    };
  }

  if (options.eventId) {
    db.prepare(
      `UPDATE event_outbox
       SET status = 'pending', attempts = 0, error = NULL, retry_after = NULL
       WHERE id = ? AND status = 'dead_letter'`,
    ).run(options.eventId);
  } else {
    db.prepare(
      `UPDATE event_outbox
       SET status = 'pending', attempts = 0, error = NULL, retry_after = NULL
       WHERE status = 'dead_letter'`,
    ).run();
  }

  return {
    replayedCount: eventIds.length,
    eventIds,
    dryRun: false,
  };
}

export interface OutboxWorkerTickResult {
  recovered: number;
  processed: number;
}

/**
 * Periodic worker that recovers stale 'processing' outbox rows and dispatches pending events in sequence order.
 */
export class EventOutboxWorker {
  private readonly db: DatabaseSync;
  private readonly handlers: Record<string, OutboxEventHandler>;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(db: DatabaseSync, handlers: Record<string, OutboxEventHandler> = {}) {
    this.db = db;
    this.handlers = { ...handlers };
  }

  public registerHandler(eventType: string, handler: OutboxEventHandler): void {
    this.handlers[eventType] = handler;
  }

  public tick(staleAfterMs = 300_000): OutboxWorkerTickResult {
    const recovered = recoverStuckOutboxEvents(this.db, staleAfterMs);
    const processed = processPendingOutboxEvents(this.db, this.handlers);
    return { recovered, processed };
  }

  public start(intervalMs = 60_000, staleAfterMs = 300_000): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => {
      this.tick(staleAfterMs);
    }, intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
