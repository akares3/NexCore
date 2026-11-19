import net from 'node:net';
import type { DatabaseSync } from 'node:sqlite';

export interface PrintJobRow {
  id: string;
  order_id: string | null;
  ticket_id: string | null;
  round_number: number;
  printer_name: string;
  document_type: 'receipt' | 'prep_ticket' | 'reprint' | 'z_report';
  payload_json: string;
  status: 'queued' | 'printing' | 'printed' | 'failed';
  attempts: number;
  error: string | null;
  source_print_job_id: string | null;
  idempotency_key: string;
  created_by: string | null;
  printing_started_at: string | null;
  printed_at: string | null;
  created_at: string;
}

export interface PrintTransport {
  send(job: PrintJobRow, escPosBytes: Buffer): Promise<void> | void;
}

export interface RecordedPrintDelivery {
  jobId: string;
  documentType: PrintJobRow['document_type'];
  printerName: string;
  payloadBytes: Buffer;
  deliveredAt: string;
}

/**
 * Deterministic in-memory thermal transport for offline verification without hardware printers.
 */
export class InMemoryPrintTransport implements PrintTransport {
  public readonly deliveries: RecordedPrintDelivery[] = [];
  private failOnceJobIds = new Set<string>();

  public failNextAttemptForJob(jobId: string): void {
    this.failOnceJobIds.add(jobId);
  }

  public send(job: PrintJobRow, escPosBytes: Buffer): void {
    if (this.failOnceJobIds.has(job.id)) {
      this.failOnceJobIds.delete(job.id);
      throw new Error(`THERMAL_PRINTER_OFFLINE: simulated failure for job '${job.id}'`);
    }
    this.deliveries.push({
      jobId: job.id,
      documentType: job.document_type,
      printerName: job.printer_name,
      payloadBytes: Buffer.from(escPosBytes),
      deliveredAt: new Date().toISOString(),
    });
  }
}

/**
 * Raw TCP port-9100 ESC/POS transport for offline branch thermal printers over LAN.
 */
export class TcpThermalPrintTransport implements PrintTransport {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;

  constructor(options: { host: string; port?: number; timeoutMs?: number }) {
    this.host = options.host;
    this.port = options.port ?? 9100;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  public send(_job: PrintJobRow, escPosBytes: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      socket.setTimeout(this.timeoutMs);

      socket.once('connect', () => {
        socket.write(escPosBytes, (err) => {
          if (err) {
            socket.destroy();
            reject(err);
            return;
          }
          socket.end();
        });
      });

      socket.once('close', (hadError) => {
        if (!hadError) {
          resolve();
        }
      });

      socket.once('timeout', () => {
        socket.destroy();
        reject(new Error(`TCP print timeout connecting to ${this.host}:${this.port}`));
      });

      socket.once('error', (err) => {
        socket.destroy();
        reject(err);
      });
    });
  }
}

/**
 * Encodes a print job into standard ESC/POS command bytes (ESC @ init, UTF-8 body, GS V 0 cut).
 */
export function formatEscPosDocument(job: PrintJobRow): Buffer {
  const escInit = Buffer.from([0x1b, 0x40]); // ESC @
  const escCut = Buffer.from([0x0a, 0x0a, 0x1d, 0x56, 0x00]); // LF LF GS V 0
  const header = `NEXCORE [${job.document_type.toUpperCase()}] #${job.round_number}\nJOB: ${job.id}\n`;
  const body = `${job.payload_json}\n`;
  return Buffer.concat([escInit, Buffer.from(header + body, 'utf8'), escCut]);
}

/**
 * Idempotently recovers stale `printing` jobs whose `printing_started_at` exceeds `staleThresholdMs`.
 * Never creates duplicate print_jobs rows and never touches `printed` or non-stale jobs.
 */
export function recoverStuckPrintJobs(
  db: DatabaseSync,
  staleThresholdMs = 120_000,
  nowMs = Date.now(),
): { recoveredCount: number; recoveredJobIds: string[] } {
  const cutoffIso = new Date(nowMs - staleThresholdMs).toISOString();
  const staleRows = db
    .prepare(
      `SELECT id
       FROM print_jobs
       WHERE status = 'printing'
         AND printing_started_at IS NOT NULL
         AND printing_started_at <= ?
       ORDER BY printing_started_at ASC, rowid ASC`,
    )
    .all(cutoffIso) as Array<{ id: string }>;

  if (staleRows.length === 0) {
    return { recoveredCount: 0, recoveredJobIds: [] };
  }

  const resetStmt = db.prepare(
    `UPDATE print_jobs
     SET status = 'queued',
         printing_started_at = NULL,
         error = CASE
           WHEN error IS NULL OR error = '' THEN ?
           ELSE error || '; ' || ?
         END
     WHERE id = ? AND status = 'printing' AND printing_started_at <= ?`,
  );

  const recoveredIds: string[] = [];
  const recoveryNote = `Recovered stale printing job (cutoff ${cutoffIso})`;

  for (const row of staleRows) {
    const res = resetStmt.run(recoveryNote, recoveryNote, row.id, cutoffIso);
    if (Number(res.changes) === 1) {
      recoveredIds.push(row.id);
    }
  }

  return {
    recoveredCount: recoveredIds.length,
    recoveredJobIds: recoveredIds,
  };
}

export interface ThermalPrintWorkerOptions {
  db: DatabaseSync;
  transport: PrintTransport;
  staleThresholdMs?: number;
  maxAttempts?: number;
}

export interface PrintWorkerTickResult {
  recovered: number;
  claimed: number;
  printed: number;
  retried: number;
  failed: number;
}

/**
 * Idempotent thermal PrintWorker with crash recovery backed by `print_jobs.printing_started_at`.
 */
export class ThermalPrintWorker {
  private readonly db: DatabaseSync;
  private readonly transport: PrintTransport;
  private readonly staleThresholdMs: number;
  private readonly maxAttempts: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private runningTick = false;

  constructor(options: ThermalPrintWorkerOptions) {
    this.db = options.db;
    this.transport = options.transport;
    this.staleThresholdMs = options.staleThresholdMs ?? 120_000;
    this.maxAttempts = options.maxAttempts ?? 3;
  }

  public async tick(nowMs = Date.now()): Promise<PrintWorkerTickResult> {
    if (this.runningTick) {
      return { recovered: 0, claimed: 0, printed: 0, retried: 0, failed: 0 };
    }
    this.runningTick = true;

    try {
      const recovery = recoverStuckPrintJobs(this.db, this.staleThresholdMs, nowMs);

      const queuedJobs = this.db
        .prepare(
          `SELECT id, order_id, ticket_id, round_number, printer_name, document_type,
                  payload_json, status, attempts, error, source_print_job_id,
                  idempotency_key, created_by, printing_started_at, printed_at, created_at
           FROM print_jobs
           WHERE status = 'queued'
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all() as unknown as PrintJobRow[];

      let claimed = 0;
      let printed = 0;
      let retried = 0;
      let failed = 0;

      for (const job of queuedJobs) {
        const startedAt = new Date(nowMs).toISOString();
        const claimRes = this.db
          .prepare(
            `UPDATE print_jobs
             SET status = 'printing',
                 attempts = attempts + 1,
                 printing_started_at = ?
             WHERE id = ? AND status = 'queued'`,
          )
          .run(startedAt, job.id);

        if (Number(claimRes.changes) === 0) {
          continue;
        }
        claimed += 1;

        const nextAttempts = job.attempts + 1;
        const activeJob: PrintJobRow = {
          ...job,
          status: 'printing',
          attempts: nextAttempts,
          printing_started_at: startedAt,
        };

        try {
          const escPos = formatEscPosDocument(activeJob);
          await Promise.resolve(this.transport.send(activeJob, escPos));

          const printedAt = new Date(nowMs).toISOString();
          this.db
            .prepare(
              `UPDATE print_jobs
               SET status = 'printed',
                   printed_at = ?,
                   error = NULL
               WHERE id = ? AND status = 'printing'`,
            )
            .run(printedAt, job.id);
          printed += 1;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (nextAttempts >= this.maxAttempts) {
            this.db
              .prepare(
                `UPDATE print_jobs
                 SET status = 'failed',
                     error = ?
                 WHERE id = ? AND status = 'printing'`,
              )
              .run(message, job.id);
            failed += 1;
          } else {
            this.db
              .prepare(
                `UPDATE print_jobs
                 SET status = 'queued',
                     printing_started_at = NULL,
                     error = ?
                 WHERE id = ? AND status = 'printing'`,
              )
              .run(message, job.id);
            retried += 1;
          }
        }
      }

      return {
        recovered: recovery.recoveredCount,
        claimed,
        printed,
        retried,
        failed,
      };
    } finally {
      this.runningTick = false;
    }
  }

  public start(intervalMs = 60_000): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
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
