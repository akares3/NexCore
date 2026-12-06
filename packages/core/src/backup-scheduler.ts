import type { DatabaseSync } from 'node:sqlite';
import {
  createEncryptedBackup,
  verifyBackupDeep,
  type BackupRecordResult,
} from './backup-engine.js';

export const BACKUP_SCHEDULE_SETTINGS_KEY = 'backup_schedule:GLOBAL';
export const BACKUP_SCHEDULER_STATE_KEY = 'backup_scheduler_state:GLOBAL';

export interface BackupScheduleConfig {
  enabled: boolean;
  hour: number;
  minute: number;
  catch_up_after_hours: number;
  retain_daily: number;
  retain_weekly: number;
  retain_monthly: number;
  secondary_dir: string | null;
  updated_at: string;
}

export interface BackupSchedulerRuntimeStatus {
  enabled: boolean;
  is_stale_over_24h: boolean;
  hours_since_last_backup: number | null;
  last_backup_at: string | null;
  last_verified_at: string | null;
  last_backup_id: string | null;
  last_status: 'idle' | 'ok' | 'warning' | 'error';
  secondary_copy_status: 'skipped' | 'copied' | 'warning' | null;
  secondary_warning: string | null;
  last_error: string | null;
}

export const DEFAULT_BACKUP_SCHEDULE: Omit<BackupScheduleConfig, 'updated_at'> = {
  enabled: true,
  hour: 3,
  minute: 0,
  catch_up_after_hours: 24,
  retain_daily: 7,
  retain_weekly: 4,
  retain_monthly: 12,
  secondary_dir: null,
};

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isInteger(val)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, val));
}

export function readBackupScheduleConfig(db: DatabaseSync): BackupScheduleConfig {
  const row = db
    .prepare('SELECT value_json, updated_at FROM settings WHERE key = ? AND branch_id = ?')
    .get(BACKUP_SCHEDULE_SETTINGS_KEY, 'GLOBAL') as
    | { value_json: string; updated_at: string }
    | undefined;

  if (!row) {
    return {
      ...DEFAULT_BACKUP_SCHEDULE,
      updated_at: new Date(0).toISOString(),
    };
  }

  try {
    const parsed = JSON.parse(row.value_json) as Partial<BackupScheduleConfig>;
    const secDir =
      typeof parsed.secondary_dir === 'string' && parsed.secondary_dir.trim().length > 0
        ? parsed.secondary_dir.trim()
        : null;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_BACKUP_SCHEDULE.enabled,
      hour: clampInt(parsed.hour, 0, 23, DEFAULT_BACKUP_SCHEDULE.hour),
      minute: clampInt(parsed.minute, 0, 59, DEFAULT_BACKUP_SCHEDULE.minute),
      catch_up_after_hours: clampInt(
        parsed.catch_up_after_hours,
        1,
        720,
        DEFAULT_BACKUP_SCHEDULE.catch_up_after_hours,
      ),
      retain_daily: clampInt(parsed.retain_daily, 1, 90, DEFAULT_BACKUP_SCHEDULE.retain_daily),
      retain_weekly: clampInt(parsed.retain_weekly, 1, 52, DEFAULT_BACKUP_SCHEDULE.retain_weekly),
      retain_monthly: clampInt(parsed.retain_monthly, 1, 60, DEFAULT_BACKUP_SCHEDULE.retain_monthly),
      secondary_dir: secDir,
      updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : row.updated_at,
    };
  } catch {
    return {
      ...DEFAULT_BACKUP_SCHEDULE,
      updated_at: row.updated_at,
    };
  }
}

export function saveBackupScheduleConfig(
  db: DatabaseSync,
  patch: Partial<Omit<BackupScheduleConfig, 'updated_at'>>,
): BackupScheduleConfig {
  const current = readBackupScheduleConfig(db);
  const nextSecondary =
    patch.secondary_dir === null
      ? null
      : typeof patch.secondary_dir === 'string'
        ? patch.secondary_dir.trim() || null
        : current.secondary_dir;
  const nowIso = new Date().toISOString();
  const next: BackupScheduleConfig = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    hour: patch.hour !== undefined ? clampInt(patch.hour, 0, 23, current.hour) : current.hour,
    minute: patch.minute !== undefined ? clampInt(patch.minute, 0, 59, current.minute) : current.minute,
    catch_up_after_hours:
      patch.catch_up_after_hours !== undefined
        ? clampInt(patch.catch_up_after_hours, 1, 720, current.catch_up_after_hours)
        : current.catch_up_after_hours,
    retain_daily:
      patch.retain_daily !== undefined
        ? clampInt(patch.retain_daily, 1, 90, current.retain_daily)
        : current.retain_daily,
    retain_weekly:
      patch.retain_weekly !== undefined
        ? clampInt(patch.retain_weekly, 1, 52, current.retain_weekly)
        : current.retain_weekly,
    retain_monthly:
      patch.retain_monthly !== undefined
        ? clampInt(patch.retain_monthly, 1, 60, current.retain_monthly)
        : current.retain_monthly,
    secondary_dir: nextSecondary,
    updated_at: nowIso,
  };

  db.prepare(
    `INSERT INTO settings (key, branch_id, value_json, updated_at)
     VALUES (?, 'GLOBAL', ?, ?)
     ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(BACKUP_SCHEDULE_SETTINGS_KEY, JSON.stringify(next), nowIso);

  return next;
}

function getLatestDailyOrAnyBackupAt(db: DatabaseSync): { id: string; created_at: string } | null {
  const row = db
    .prepare(
      `SELECT id, created_at
       FROM backups_log
       WHERE pruned_at IS NULL AND backup_type IN ('daily_encrypted', 'monthly_encrypted')
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get() as { id: string; created_at: string } | undefined;
  return row ?? null;
}

export function getBackupSchedulerStatus(
  db: DatabaseSync,
  nowMs = Date.now(),
): BackupSchedulerRuntimeStatus {
  const schedule = readBackupScheduleConfig(db);
  const latest = getLatestDailyOrAnyBackupAt(db);
  let lastVerifiedAt: string | null = null;
  let lastStatus: BackupSchedulerRuntimeStatus['last_status'] = 'idle';
  let secondaryCopyStatus: BackupSchedulerRuntimeStatus['secondary_copy_status'] = null;
  let secondaryWarning: string | null = null;
  let lastError: string | null = null;

  const stateRow = db
    .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
    .get(BACKUP_SCHEDULER_STATE_KEY, 'GLOBAL') as { value_json: string } | undefined;
  if (stateRow) {
    try {
      const parsed = JSON.parse(stateRow.value_json) as Partial<BackupSchedulerRuntimeStatus>;
      lastVerifiedAt = typeof parsed.last_verified_at === 'string' ? parsed.last_verified_at : null;
      if (
        parsed.last_status === 'ok' ||
        parsed.last_status === 'warning' ||
        parsed.last_status === 'error' ||
        parsed.last_status === 'idle'
      ) {
        lastStatus = parsed.last_status;
      }
      if (
        parsed.secondary_copy_status === 'skipped' ||
        parsed.secondary_copy_status === 'copied' ||
        parsed.secondary_copy_status === 'warning'
      ) {
        secondaryCopyStatus = parsed.secondary_copy_status;
      }
      secondaryWarning = typeof parsed.secondary_warning === 'string' ? parsed.secondary_warning : null;
      lastError = typeof parsed.last_error === 'string' ? parsed.last_error : null;
    } catch {
      // Ignore malformed scheduler state JSON
    }
  }

  let hoursSince: number | null = null;
  let isStale = false;
  if (latest) {
    const latestMs = Date.parse(latest.created_at);
    if (Number.isFinite(latestMs)) {
      hoursSince = Math.max(0, Math.round(((nowMs - latestMs) / 3_600_000) * 10) / 10);
      isStale = nowMs - latestMs > schedule.catch_up_after_hours * 3_600_000;
    }
  } else {
    isStale = schedule.enabled;
  }

  return {
    enabled: schedule.enabled,
    is_stale_over_24h: isStale,
    hours_since_last_backup: hoursSince,
    last_backup_at: latest?.created_at ?? null,
    last_verified_at: lastVerifiedAt,
    last_backup_id: latest?.id ?? null,
    last_status: lastStatus,
    secondary_copy_status: secondaryCopyStatus,
    secondary_warning: secondaryWarning,
    last_error: lastError,
  };
}

export interface DailyBackupSchedulerOptions {
  db?: DatabaseSync;
  getDb?: () => DatabaseSync | null;
  defaultBranchId?: string;
  outputDir?: string;
  passphrase?: string;
}

export interface BackupSchedulerTickResult {
  ran: boolean;
  reason: 'disabled' | 'not_due' | 'scheduled_time' | 'catch_up' | 'manual';
  backup?: BackupRecordResult;
  verified?: boolean;
  error?: string;
}

/**
 * Configurable daily backup scheduler with automatic deep verification,
 * smart missed-run catch-up, and non-blocking secondary external path support.
 */
export class DailyBackupScheduler {
  private readonly staticDb?: DatabaseSync;
  private readonly getDbFn?: () => DatabaseSync | null;
  private readonly defaultBranchId: string;
  private readonly outputDir?: string;
  private readonly passphrase?: string;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private lastScheduledDayKey: string | null = null;

  constructor(options: DailyBackupSchedulerOptions) {
    if (!options.db && !options.getDb) {
      throw new Error('DailyBackupScheduler requires either db or getDb');
    }
    this.staticDb = options.db;
    this.getDbFn = options.getDb;
    this.defaultBranchId = options.defaultBranchId ?? 'branch_br1';
    this.outputDir = options.outputDir;
    this.passphrase = options.passphrase;
  }

  private getActiveDb(): DatabaseSync | null {
    if (this.getDbFn) {
      return this.getDbFn();
    }
    return this.staticDb ?? null;
  }

  private resolvePrimaryBranchId(db: DatabaseSync): string {
    const row = db
      .prepare('SELECT id FROM branches WHERE is_active = 1 ORDER BY is_local_server DESC, created_at ASC LIMIT 1')
      .get() as { id: string } | undefined;
    return row?.id ?? this.defaultBranchId;
  }

  private persistState(db: DatabaseSync, state: Record<string, unknown>, nowIso: string): void {
    try {
      db.prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, 'GLOBAL', ?, ?)
         ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ).run(BACKUP_SCHEDULER_STATE_KEY, JSON.stringify(state), nowIso);
    } catch {
      // Never crash background scheduler if database was closed or swapped mid-tick
    }
  }

  public tick(now = new Date(), force = false): BackupSchedulerTickResult {
    if (this.running) {
      return { ran: false, reason: 'not_due' };
    }
    const db = this.getActiveDb();
    if (!db) {
      return { ran: false, reason: 'not_due' };
    }

    let triggerReason: BackupSchedulerTickResult['reason'] | null = force ? 'manual' : null;
    let schedule: BackupScheduleConfig;
    const nowMs = now.getTime();
    const dayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    try {
      schedule = readBackupScheduleConfig(db);
      if (!schedule.enabled && !force) {
        return { ran: false, reason: 'disabled' };
      }

      const latest = getLatestDailyOrAnyBackupAt(db);
      if (!triggerReason) {
        const scheduledTodayMs = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate(),
          schedule.hour,
          schedule.minute,
          0,
          0,
        ).getTime();

        const latestMs = latest ? Date.parse(latest.created_at) : 0;
        const staleOverThreshold =
          !latest ||
          (Number.isFinite(latestMs) && nowMs - latestMs >= schedule.catch_up_after_hours * 3_600_000);

        if (staleOverThreshold) {
          triggerReason = 'catch_up';
        } else if (
          nowMs >= scheduledTodayMs &&
          this.lastScheduledDayKey !== dayKey &&
          (!Number.isFinite(latestMs) || latestMs < scheduledTodayMs)
        ) {
          triggerReason = 'scheduled_time';
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ran: false,
        reason: triggerReason ?? 'not_due',
        error: msg,
      };
    }

    if (!triggerReason) {
      return { ran: false, reason: 'not_due' };
    }

    this.running = true;
    const nowIso = now.toISOString();
    try {
      const branchId = this.resolvePrimaryBranchId(db);
      const isMonthlyDay = now.getDate() === 1;
      const backup = createEncryptedBackup(db, {
        branchId,
        backupType: isMonthlyDay ? 'monthly_encrypted' : 'daily_encrypted',
        outputDir: this.outputDir,
        secondaryDir: schedule.secondary_dir,
        passphrase: this.passphrase,
        retentionCount: isMonthlyDay ? schedule.retain_monthly : schedule.retain_daily,
        now,
      });

      const deepCheck = verifyBackupDeep(db, backup.id, this.passphrase);
      this.lastScheduledDayKey = dayKey;
      const hasWarning = backup.secondaryCopyStatus === 'warning';
      this.persistState(
        db,
        {
          last_verified_at: deepCheck.verifiedAt,
          last_status: hasWarning ? 'warning' : 'ok',
          secondary_copy_status: backup.secondaryCopyStatus ?? 'skipped',
          secondary_warning: backup.secondaryWarning ?? null,
          last_error: null,
        },
        nowIso,
      );

      return {
        ran: true,
        reason: triggerReason,
        backup,
        verified: deepCheck.integrityCheck === 'ok' && deepCheck.decryptionVerified,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.persistState(
        db,
        {
          last_status: 'error',
          last_error: msg,
        },
        nowIso,
      );
      return {
        ran: false,
        reason: triggerReason,
        error: msg,
      };
    } finally {
      this.running = false;
    }
  }

  public start(intervalMs = 60_000): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => {
      try {
        this.tick(new Date(), false);
      } catch {
        // Never allow background backup interval errors to crash the server process
      }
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
