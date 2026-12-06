import type { DatabaseSync } from 'node:sqlite';
import {
  formatEscPosDocument,
  type EscPosArabicCodepage,
  type EscPosPaperWidth,
} from './escpos-formatter.js';
import type { PrintJobRow, PrintTransport } from './transports.js';

/**
 * Idempotently recovers stale `printing` jobs whose `printing_started_at` exceeds `staleThresholdMs`.
 * Never creates duplicate `print_jobs` rows and never touches `printed` or non-stale jobs.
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

export interface ResolvedPrintJobRoute {
  transport: PrintTransport;
  paperWidth: EscPosPaperWidth;
  codepage?: EscPosArabicCodepage;
  openCashDrawer: boolean;
  previewOnly?: boolean;
}

export interface ThermalPrintWorkerOptions {
  db: DatabaseSync;
  transport: PrintTransport;
  staleThresholdMs?: number;
  maxAttempts?: number;
  paperWidth?: EscPosPaperWidth;
  codepage?: EscPosArabicCodepage;
  openCashDrawer?: boolean;
  previewOnly?: boolean;
  resolveJobRoute?: (job: PrintJobRow, station?: string | null) => ResolvedPrintJobRoute | null;
}

export interface ThermalPrintRunResult {
  recovered: number;
  claimed: number;
  printed: number;
  retried: number;
  failed: number;
  preview_skipped?: number;
}

export type PrintWorkerTickResult = ThermalPrintRunResult;

/**
 * Idempotent thermal `ThermalPrintWorker` with crash recovery backed by `print_jobs.printing_started_at`.
 */
export class ThermalPrintWorker {
  private readonly db: DatabaseSync;
  private readonly transport: PrintTransport;
  private readonly staleThresholdMs: number;
  private readonly maxAttempts: number;
  private readonly paperWidth: EscPosPaperWidth;
  private readonly codepage: EscPosArabicCodepage;
  private readonly openCashDrawer: boolean;
  private readonly previewOnly: boolean;
  private readonly resolveJobRoute?: (
    job: PrintJobRow,
    station?: string | null,
  ) => ResolvedPrintJobRoute | null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private runningTick = false;

  constructor(options: ThermalPrintWorkerOptions) {
    this.db = options.db;
    this.transport = options.transport;
    this.staleThresholdMs = options.staleThresholdMs ?? 120_000;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.paperWidth = options.paperWidth ?? '80mm';
    this.codepage = options.codepage ?? 'utf8';
    this.openCashDrawer = options.openCashDrawer ?? false;
    this.previewOnly = options.previewOnly ?? false;
    this.resolveJobRoute = options.resolveJobRoute;
  }

  private extractPrepStations(
    job: PrintJobRow,
  ): Array<{ station: string; payloadJson: string }> | null {
    if (job.document_type !== 'prep_ticket') {
      return null;
    }
    try {
      const parsed = JSON.parse(job.payload_json) as Record<string, unknown>;
      const rawStations = parsed['stations'];
      if (!Array.isArray(rawStations) || rawStations.length === 0) {
        return null;
      }
      const out: Array<{ station: string; payloadJson: string }> = [];
      for (const entry of rawStations) {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
        const stObj = entry as Record<string, unknown>;
        const stationName =
          typeof stObj['station'] === 'string' && stObj['station'].trim().length > 0
            ? stObj['station'].trim()
            : 'kitchen';
        const items = Array.isArray(stObj['items']) ? stObj['items'] : [];
        if (items.length === 0) continue;
        out.push({
          station: stationName,
          payloadJson: JSON.stringify({
            ...parsed,
            station: stationName,
            items,
          }),
        });
      }
      return out.length > 0 ? out : null;
    } catch {
      return null;
    }
  }

  public async tick(nowMs = Date.now()): Promise<ThermalPrintRunResult> {
    if (this.runningTick) {
      return { recovered: 0, claimed: 0, printed: 0, retried: 0, failed: 0, preview_skipped: 0 };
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
      let previewSkipped = 0;

      for (const job of queuedJobs) {
        const stationDispatches = this.extractPrepStations(job);
        const defaultRoute: ResolvedPrintJobRoute = this.resolveJobRoute?.(job, null) ?? {
          transport: this.transport,
          paperWidth: this.paperWidth,
          codepage: this.codepage,
          openCashDrawer: this.openCashDrawer && job.document_type === 'receipt',
          previewOnly: this.previewOnly,
        };

        const stationRoutes = stationDispatches
          ? stationDispatches.map((st) => ({
              st,
              route:
                this.resolveJobRoute?.(
                  { ...job, printer_name: `${st.station}_printer` },
                  st.station,
                ) ?? defaultRoute,
            }))
          : null;

        const allPreviewOnly = stationRoutes
          ? stationRoutes.every((sr) => sr.route.previewOnly === true)
          : defaultRoute.previewOnly === true;

        if (allPreviewOnly) {
          previewSkipped += 1;
          continue;
        }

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
          let dispatchedAny = false;
          if (stationRoutes) {
            for (const { st, route } of stationRoutes) {
              if (route.previewOnly) {
                continue;
              }
              const subJob: PrintJobRow = {
                ...activeJob,
                printer_name: `${st.station}_printer`,
                payload_json: st.payloadJson,
              };
              const escPos = formatEscPosDocument(subJob, {
                paperWidth: route.paperWidth,
                codepage: route.codepage ?? this.codepage,
                openCashDrawer: false,
              });
              await Promise.resolve(route.transport.send(subJob, escPos));
              dispatchedAny = true;
            }
          } else {
            const escPos = formatEscPosDocument(activeJob, {
              paperWidth: defaultRoute.paperWidth,
              codepage: defaultRoute.codepage ?? this.codepage,
              openCashDrawer: defaultRoute.openCashDrawer && activeJob.document_type === 'receipt',
            });
            await Promise.resolve(defaultRoute.transport.send(activeJob, escPos));
            dispatchedAny = true;
          }

          if (!dispatchedAny) {
            this.db
              .prepare(
                `UPDATE print_jobs
                 SET status = 'queued',
                     attempts = ?,
                     printing_started_at = NULL
                 WHERE id = ? AND status = 'printing'`,
              )
              .run(job.attempts, job.id);
            previewSkipped += 1;
            continue;
          }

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
        } catch (err: unknown) {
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
        ...(previewSkipped > 0 ? { preview_skipped: previewSkipped } : {}),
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
