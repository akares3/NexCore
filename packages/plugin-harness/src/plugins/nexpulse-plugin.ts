import type { DatabaseSync } from 'node:sqlite';
import { defineAction, isActionVisibleForBranch } from '@nexcore/core';
import {
  computeLowStockSummary,
  computeStockVsGlParity,
  type LowStockSummaryResult,
  type StockVsGlParityResult,
} from '@nexcore/inventory';
import {
  DEFAULT_SUPABASE_SYNC_TABLE,
  computeCloudBranchStockMatrix,
  computeCloudOwnerBranchSummary,
  computeLocalOwnerBranchSummary,
  resolveSupabaseEnvConfig,
  verifyBranchStockMatrixParity,
  verifyOwnerDashboardParity,
  type CloudBranchStockMatrix,
  type OwnerBranchSummary,
  type OwnerParityReport,
  type StockMatrixParityReport,
  type StoredCloudSyncRecord,
} from '@nexcore/sync-engine';
import { listProposals } from '../proposal-gate.js';
import type { DryRunProposalRecord } from '../types.js';

export interface PulseOwnerSummaryInput {
  branch_id: string;
  include_all_branches?: boolean;
  cloud_records?: StoredCloudSyncRecord[];
  sync_report?: unknown;
  outbox_counts?: unknown;
}

export interface PulseBranchSnapshot {
  branch_id: string;
  branch_name: string;
  summary: OwnerBranchSummary;
  parity: OwnerParityReport;
}

export interface PulseOwnerSummaryOutput {
  branch_id: string;
  branch_name: string;
  branches: PulseBranchSnapshot[];
  sync_report: unknown;
  outbox_counts: unknown;
  summary: OwnerBranchSummary;
  parity: OwnerParityReport;
  cloud_sync_parity: OwnerParityReport;
  stock_matrix: CloudBranchStockMatrix;
  stock_parity: StockMatrixParityReport;
  stock_gl_parity: StockVsGlParityResult;
  low_stock_summary: LowStockSummaryResult;
  proposals: DryRunProposalRecord[];
}

function asRecord(raw: unknown, actionName: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function loadSyncedRecordsFromOutbox(db: DatabaseSync): StoredCloudSyncRecord[] {
  const rows = db
    .prepare(
      `SELECT id AS outbox_id, device_id, action_name, idempotency_key, payload_json, created_at,
              rowid AS stored_seq, COALESCE(synced_at, created_at) AS synced_at
       FROM sync_outbox
       ORDER BY rowid ASC`,
    )
    .all() as unknown as Array<{
    outbox_id: string;
    device_id: string;
    action_name: string;
    idempotency_key: string;
    payload_json: string;
    created_at: string;
    stored_seq: number;
    synced_at: string;
  }>;

  return rows.map((row) => ({
    outbox_id: row.outbox_id,
    device_id: row.device_id,
    action_name: row.action_name,
    idempotency_key: row.idempotency_key,
    payload_json: row.payload_json,
    created_at: row.created_at,
    remote_record_id: `outbox_${row.outbox_id}`,
    stored_seq: row.stored_seq,
    synced_at: row.synced_at,
  }));
}

function resolveActorRoleCode(
  db: DatabaseSync,
  actorType: 'user' | 'ai_agent' | 'system',
  actorId: string | null,
): string | null {
  if (actorType !== 'user' || !actorId) {
    return null;
  }
  const row = db
    .prepare(
      `SELECT r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(actorId) as { role_code: string } | undefined;
  return row?.role_code ?? null;
}

function scopeStockMatrixToBranch(
  matrix: CloudBranchStockMatrix,
  branchId: string,
): CloudBranchStockMatrix {
  const scopedWarehouses = matrix.warehouses.filter((w) => w.branch_id === branchId);
  let lowStockItemCount = 0;
  const scopedItems = matrix.items.map((item) => {
    const byWarehouse = item.by_warehouse.filter((w) => w.branch_id === branchId);
    const totalOnHand = byWarehouse.reduce((acc, cell) => acc + cell.on_hand_base_units, 0);
    const anyLow = byWarehouse.some((cell) => cell.is_low_stock);
    const isLow = item.reorder_level_base_units > 0 && anyLow;
    if (isLow) {
      lowStockItemCount += 1;
    }
    return {
      ...item,
      total_on_hand_base_units: totalOnHand,
      is_low_stock: isLow,
      by_warehouse: byWarehouse,
    };
  });

  return {
    warehouses: scopedWarehouses,
    items: scopedItems,
    low_stock_item_count: lowStockItemCount,
  };
}

export const pulseOwnerSummaryAction = defineAction<
  PulseOwnerSummaryInput,
  PulseOwnerSummaryOutput
>({
  name: 'pulse.owner.summary',
  module: 'pulse',
  permissionCode: 'accounting.reports.read',
  description:
    'NexPulse Plugin: returns branch-scoped live Owner Dashboard KPIs, Stock-vs-Cloud parity, and NexPilot proposals.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'pulse.owner.summary');
    const branchId = typeof obj['branch_id'] === 'string' ? obj['branch_id'].trim() : '';
    if (!branchId) {
      throw new Error('pulse.owner.summary.branch_id must be a non-empty string');
    }
    const cloudRecords = Array.isArray(obj['cloud_records'])
      ? (obj['cloud_records'] as StoredCloudSyncRecord[])
      : undefined;
    return {
      branch_id: branchId,
      include_all_branches: obj['include_all_branches'] === true,
      cloud_records: cloudRecords,
      sync_report: obj['sync_report'],
      outbox_counts: obj['outbox_counts'],
    };
  },
  getEntityId: (input) => input.branch_id,
  handler(ctx, input) {
    const roleCode = resolveActorRoleCode(ctx.db, ctx.actorType, ctx.actorId);
    const records = input.cloud_records ?? loadSyncedRecordsFromOutbox(ctx.db);

    const buildBranchSnapshot = (branchId: string, branchName: string): PulseBranchSnapshot => {
      const localSummary = computeLocalOwnerBranchSummary(ctx.db, branchId);
      const hasBranchCloudData = records.some((r) => {
        try {
          const payload = JSON.parse(r.payload_json) as { branch_id?: string };
          return payload.branch_id === branchId;
        } catch {
          return false;
        }
      });
      const cloudSummary =
        input.cloud_records || hasBranchCloudData
          ? computeCloudOwnerBranchSummary(records, branchId)
          : localSummary;
      const parity = verifyOwnerDashboardParity(localSummary, cloudSummary);
      return {
        branch_id: branchId,
        branch_name: branchName,
        summary: cloudSummary,
        parity,
      };
    };

    const rawStockMatrix = computeCloudBranchStockMatrix(records);
    const canSeeAllBranches =
      Boolean(input.include_all_branches) &&
      (ctx.actorType === 'system' || roleCode === 'owner');
    const stockMatrix = canSeeAllBranches
      ? rawStockMatrix
      : scopeStockMatrixToBranch(rawStockMatrix, input.branch_id);
    const stockParity = verifyBranchStockMatrixParity(ctx.db, stockMatrix);
    const parityBranchScope = canSeeAllBranches ? undefined : input.branch_id;
    const stockGlParity = computeStockVsGlParity(ctx.db, { branchId: parityBranchScope });
    const lowStockSummary = computeLowStockSummary(ctx.db, { branchId: parityBranchScope });

    const activeBranchRows = ctx.db
      .prepare('SELECT id, name FROM branches WHERE is_active = 1 ORDER BY rowid ASC')
      .all() as Array<{ id: string; name: string }>;
    const requestedMeta = activeBranchRows.find((b) => b.id === input.branch_id);
    const activeSnapshot = buildBranchSnapshot(
      input.branch_id,
      requestedMeta?.name ?? input.branch_id,
    );
    const branches: PulseBranchSnapshot[] = canSeeAllBranches
      ? (activeBranchRows.some((b) => b.id === input.branch_id)
          ? activeBranchRows.map((b) => buildBranchSnapshot(b.id, b.name))
          : [activeSnapshot, ...activeBranchRows.map((b) => buildBranchSnapshot(b.id, b.name))])
      : [activeSnapshot];

    const canSeeProposals =
      isActionVisibleForBranch(ctx.db, 'nexpilot.proposal.list', input.branch_id) &&
      (ctx.actorType === 'system' ||
        ctx.actorType === 'ai_agent' ||
        roleCode === 'owner' ||
        roleCode === 'manager');
    const proposals = canSeeProposals
      ? canSeeAllBranches
        ? listProposals(ctx.db, {}).filter((p) =>
            isActionVisibleForBranch(ctx.db, 'nexpilot.proposal.list', p.branch_id),
          )
        : listProposals(ctx.db, { branchId: input.branch_id })
      : [];

    const pendingCount = Number(
      (
        ctx.db.prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status = 'pending'").get() as
          | { cnt: number }
          | undefined
      )?.cnt ?? 0,
    );
    const syncedCount = Number(
      (
        ctx.db.prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status = 'synced'").get() as
          | { cnt: number }
          | undefined
      )?.cnt ?? 0,
    );
    const failedCount = Number(
      (
        ctx.db.prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status = 'failed'").get() as
          | { cnt: number }
          | undefined
      )?.cnt ?? 0,
    );

    return {
      branch_id: input.branch_id,
      branch_name: activeSnapshot.branch_name,
      branches,
      sync_report: input.sync_report ?? null,
      outbox_counts: input.outbox_counts ?? {
        pending: pendingCount,
        synced: syncedCount,
        failed: failedCount,
        total: pendingCount + syncedCount + failedCount,
      },
      summary: activeSnapshot.summary,
      parity: activeSnapshot.parity,
      cloud_sync_parity: activeSnapshot.parity,
      stock_matrix: stockMatrix,
      stock_parity: stockParity,
      stock_gl_parity: stockGlParity,
      low_stock_summary: lowStockSummary,
      proposals,
    };
  },
});

export type PulseSyncMode = 'offline_only' | 'supabase_http' | 'invalid_partial_config';

export interface PulseSyncStatusInput {
  branch_id?: string;
}

export interface PulseSyncStatusOutput {
  branch_id: string | null;
  mode: PulseSyncMode;
  configured: boolean;
  supabase_url_host: string | null;
  key_present: boolean;
  table_name: string;
  outbox_counts: {
    pending: number;
    synced: number;
    failed: number;
    total: number;
  };
  last_synced_at: string | null;
  checked_at: string;
}

export interface PulseSyncTriggerNowInput {
  branch_id?: string;
  requeue_failed?: boolean;
}

export interface PulseSyncTriggerNowOutput extends PulseSyncStatusOutput {
  triggered: boolean;
  requeued_failed_count: number;
  triggered_at: string;
}

function readSanitizedSupabaseStatus(): {
  mode: PulseSyncMode;
  configured: boolean;
  supabase_url_host: string | null;
  key_present: boolean;
  table_name: string;
} {
  const rawKey = process.env['NEXCORE_SUPABASE_KEY']?.trim() ?? '';
  const keyPresent = rawKey.length > 0;
  const fallbackTable = process.env['NEXCORE_SUPABASE_TABLE']?.trim() || DEFAULT_SUPABASE_SYNC_TABLE;

  try {
    const resolved = resolveSupabaseEnvConfig(process.env);
    if (!resolved.configured) {
      return {
        mode: 'offline_only',
        configured: false,
        supabase_url_host: null,
        key_present: false,
        table_name: fallbackTable,
      };
    }
    return {
      mode: 'supabase_http',
      configured: true,
      supabase_url_host: resolved.host,
      key_present: true,
      table_name: resolved.tableName,
    };
  } catch {
    let parsedHost: string | null = null;
    const rawUrl = process.env['NEXCORE_SUPABASE_URL']?.trim() ?? '';
    if (rawUrl) {
      try {
        parsedHost = new URL(rawUrl).host;
      } catch {
        parsedHost = null;
      }
    }
    return {
      mode: 'invalid_partial_config',
      configured: false,
      supabase_url_host: parsedHost,
      key_present: keyPresent,
      table_name: fallbackTable,
    };
  }
}

function readSyncOutboxSummary(db: DatabaseSync): {
  outbox_counts: { pending: number; synced: number; failed: number; total: number };
  last_synced_at: string | null;
} {
  const pending = Number(
    (
      db.prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status = 'pending'").get() as
        | { cnt: number }
        | undefined
    )?.cnt ?? 0,
  );
  const synced = Number(
    (
      db.prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status = 'synced'").get() as
        | { cnt: number }
        | undefined
    )?.cnt ?? 0,
  );
  const failed = Number(
    (
      db.prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status = 'failed'").get() as
        | { cnt: number }
        | undefined
    )?.cnt ?? 0,
  );
  const lastRow = db
    .prepare("SELECT MAX(synced_at) AS last_synced_at FROM sync_outbox WHERE status = 'synced'")
    .get() as { last_synced_at: string | null } | undefined;

  return {
    outbox_counts: {
      pending,
      synced,
      failed,
      total: pending + synced + failed,
    },
    last_synced_at: lastRow?.last_synced_at ?? null,
  };
}

export const pulseSyncStatusAction = defineAction<
  PulseSyncStatusInput,
  PulseSyncStatusOutput
>({
  name: 'pulse.sync.status',
  module: 'pulse',
  permissionCode: 'accounting.reports.read',
  additionalPermissionCodes: ['core.outbox.manage'],
  description:
    'Returns sanitized cloud sync configuration status and local outbox counters without exposing secret keys.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'sync_outbox',
  validate(raw) {
    if (raw === undefined || raw === null) {
      return {};
    }
    const obj = asRecord(raw, 'pulse.sync.status');
    const branchId =
      typeof obj['branch_id'] === 'string' && obj['branch_id'].trim().length > 0
        ? obj['branch_id'].trim()
        : undefined;
    return { branch_id: branchId };
  },
  getEntityId: (input) => input.branch_id ?? 'GLOBAL',
  handler(ctx, input) {
    const supabase = readSanitizedSupabaseStatus();
    const outbox = readSyncOutboxSummary(ctx.db);
    return {
      branch_id: input.branch_id ?? null,
      ...supabase,
      ...outbox,
      checked_at: new Date().toISOString(),
    };
  },
});

export const pulseSyncTriggerNowAction = defineAction<
  PulseSyncTriggerNowInput,
  PulseSyncTriggerNowOutput
>({
  name: 'pulse.sync.triggerNow',
  module: 'pulse',
  permissionCode: 'core.outbox.manage',
  additionalPermissionCodes: ['accounting.reports.read'],
  description:
    'Audited manual cloud sync trigger that requeues failed outbox rows and returns sanitized sync status.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'sync_outbox',
  validate(raw) {
    if (raw === undefined || raw === null) {
      return { requeue_failed: true };
    }
    const obj = asRecord(raw, 'pulse.sync.triggerNow');
    const branchId =
      typeof obj['branch_id'] === 'string' && obj['branch_id'].trim().length > 0
        ? obj['branch_id'].trim()
        : undefined;
    const requeueFailed = obj['requeue_failed'] !== false;
    return { branch_id: branchId, requeue_failed: requeueFailed };
  },
  getEntityId: (input) => input.branch_id ?? 'GLOBAL',
  handler(ctx, input) {
    const nowIso = new Date().toISOString();
    let requeuedFailedCount = 0;

    if (input.requeue_failed !== false) {
      const result = ctx.db
        .prepare("UPDATE sync_outbox SET status = 'pending', error = NULL WHERE status = 'failed'")
        .run();
      requeuedFailedCount = Number(result.changes ?? 0);
    }

    const supabase = readSanitizedSupabaseStatus();
    const outbox = readSyncOutboxSummary(ctx.db);

    return {
      branch_id: input.branch_id ?? null,
      ...supabase,
      ...outbox,
      checked_at: nowIso,
      triggered: supabase.configured,
      requeued_failed_count: requeuedFailedCount,
      triggered_at: nowIso,
    };
  },
});
