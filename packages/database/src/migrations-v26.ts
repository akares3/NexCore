import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { applySchemaAndSeeds, verifyBootGuard } from './ddl.js';

export const V26_SCHEMA_VERSION = 3;

export const V26_TABLE_NAMES_DROP_ORDER: readonly string[] = [
  'period_closing_vouchers',
  'fiscal_years',
  'warehouse_item_costs',
  'stock_transfer_lines',
  'stock_transfers',
  'payment_entry_references',
  'payment_entries',
  'journal_vouchers',
  'cost_centers',
  'user_delegated_permissions',
] as const;

export interface V26MigrationResult {
  fromVersion: number;
  toVersion: number;
  durationMs: number;
  applied: boolean;
}

function getSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
  return row ? Number(row.user_version) : 0;
}

function hasColumn(db: DatabaseSync, tableName: string, columnName: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${tableName});`).all() as Array<{ name: string }>;
  return rows.some((r) => r.name === columnName);
}

function addColumnIfMissing(
  db: DatabaseSync,
  tableName: string,
  columnName: string,
  columnSql: string,
): void {
  if (!hasColumn(db, tableName, columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnSql};`);
  }
}

export const V26_TABLES_DDL_SQL = `
CREATE TABLE IF NOT EXISTS user_delegated_permissions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  permission_code TEXT NOT NULL,
  granted_by_user_id TEXT NOT NULL REFERENCES users(id),
  granted_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by_user_id TEXT REFERENCES users(id),
  notes TEXT,
  UNIQUE (user_id, permission_code)
);

CREATE TABLE IF NOT EXISTS cost_centers (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT REFERENCES branches(id),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  parent_cost_center_id TEXT REFERENCES cost_centers(id),
  is_group INTEGER NOT NULL DEFAULT 0 CHECK (is_group IN (0, 1)),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS journal_vouchers (
  id TEXT PRIMARY KEY NOT NULL,
  voucher_number TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  entry_date TEXT NOT NULL,
  description TEXT NOT NULL,
  cost_center_id TEXT REFERENCES cost_centers(id),
  lines_json TEXT NOT NULL,
  docstatus INTEGER NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  amended_from TEXT REFERENCES journal_vouchers(id),
  posted_journal_entry_id TEXT REFERENCES journal_entries(id),
  reversal_journal_entry_id TEXT REFERENCES journal_entries(id),
  cancel_reason TEXT,
  cancelled_by TEXT REFERENCES users(id),
  cancelled_at TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  submitted_at TEXT
);

CREATE TABLE IF NOT EXISTS payment_entries (
  id TEXT PRIMARY KEY NOT NULL,
  voucher_number TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  payment_type TEXT NOT NULL CHECK (payment_type IN ('receive', 'pay')),
  party_type TEXT NOT NULL CHECK (party_type IN ('customer', 'supplier')),
  party_id TEXT NOT NULL,
  payment_account_role TEXT NOT NULL CHECK (payment_account_role IN ('cash_drawer', 'main_safe', 'bank_card_pos', 'mobile_wallet', 'instapay')),
  cost_center_id TEXT REFERENCES cost_centers(id),
  posting_date TEXT NOT NULL,
  paid_amount_piasters INTEGER NOT NULL CHECK (paid_amount_piasters > 0),
  allocated_amount_piasters INTEGER NOT NULL DEFAULT 0 CHECK (allocated_amount_piasters >= 0),
  unallocated_amount_piasters INTEGER NOT NULL DEFAULT 0 CHECK (unallocated_amount_piasters >= 0),
  docstatus INTEGER NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  amended_from TEXT REFERENCES payment_entries(id),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  reversal_journal_entry_id TEXT REFERENCES journal_entries(id),
  notes TEXT,
  cancel_reason TEXT,
  cancelled_by TEXT REFERENCES users(id),
  cancelled_at TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  submitted_at TEXT,
  CHECK (allocated_amount_piasters + unallocated_amount_piasters = paid_amount_piasters)
);

CREATE TABLE IF NOT EXISTS payment_entry_references (
  id TEXT PRIMARY KEY NOT NULL,
  payment_entry_id TEXT NOT NULL REFERENCES payment_entries(id),
  reference_type TEXT NOT NULL CHECK (reference_type IN ('purchase_invoice', 'sales_order')),
  reference_id TEXT NOT NULL,
  allocated_piasters INTEGER NOT NULL CHECK (allocated_piasters > 0),
  created_at TEXT NOT NULL,
  UNIQUE (payment_entry_id, reference_type, reference_id)
);

CREATE TABLE IF NOT EXISTS stock_transfers (
  id TEXT PRIMARY KEY NOT NULL,
  transfer_number TEXT NOT NULL UNIQUE,
  from_warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  from_branch_id TEXT NOT NULL REFERENCES branches(id),
  to_warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  to_branch_id TEXT NOT NULL REFERENCES branches(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_transit', 'received', 'received_with_variance', 'cancelled')),
  docstatus INTEGER NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  amended_from TEXT REFERENCES stock_transfers(id),
  shortage_cost_center_id TEXT REFERENCES cost_centers(id),
  notes TEXT,
  receive_notes TEXT,
  cancel_reason TEXT,
  dispatched_by TEXT REFERENCES users(id),
  dispatched_at TEXT,
  received_by TEXT REFERENCES users(id),
  received_at TEXT,
  cancelled_by TEXT REFERENCES users(id),
  cancelled_at TEXT,
  dispatch_journal_entry_id TEXT REFERENCES journal_entries(id),
  receive_journal_entry_id TEXT REFERENCES journal_entries(id),
  shortage_journal_entry_id TEXT REFERENCES journal_entries(id),
  cancel_journal_entry_id TEXT REFERENCES journal_entries(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_transfer_lines (
  id TEXT PRIMARY KEY NOT NULL,
  transfer_id TEXT NOT NULL REFERENCES stock_transfers(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  dispatched_quantity_base_units INTEGER NOT NULL CHECK (dispatched_quantity_base_units > 0),
  received_quantity_base_units INTEGER NOT NULL DEFAULT 0 CHECK (received_quantity_base_units >= 0),
  shortage_quantity_base_units INTEGER NOT NULL DEFAULT 0 CHECK (shortage_quantity_base_units >= 0),
  unit_cost_milli_piasters INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_milli_piasters >= 0),
  dispatched_cost_piasters INTEGER NOT NULL DEFAULT 0 CHECK (dispatched_cost_piasters >= 0),
  received_cost_piasters INTEGER NOT NULL DEFAULT 0 CHECK (received_cost_piasters >= 0),
  UNIQUE (transfer_id, item_id)
);

CREATE TABLE IF NOT EXISTS warehouse_item_costs (
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  qty_base_units INTEGER NOT NULL DEFAULT 0,
  avg_cost_milli_piasters INTEGER NOT NULL DEFAULT 0 CHECK (avg_cost_milli_piasters >= 0),
  cost_remainder_milli_piasters INTEGER NOT NULL DEFAULT 0,
  total_valuation_piasters INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (warehouse_id, item_id)
);

CREATE TABLE IF NOT EXISTS fiscal_years (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  year_start_date TEXT NOT NULL,
  year_end_date TEXT NOT NULL,
  is_short_year INTEGER NOT NULL DEFAULT 0 CHECK (is_short_year IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL,
  CHECK (year_start_date <= year_end_date)
);

CREATE TABLE IF NOT EXISTS period_closing_vouchers (
  id TEXT PRIMARY KEY NOT NULL,
  voucher_number TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  fiscal_year_id TEXT NOT NULL REFERENCES fiscal_years(id),
  period_start_date TEXT NOT NULL,
  period_end_date TEXT NOT NULL,
  closing_account_id TEXT NOT NULL REFERENCES accounts(id),
  docstatus INTEGER NOT NULL DEFAULT 0 CHECK (docstatus IN (0, 1, 2)),
  amended_from TEXT REFERENCES period_closing_vouchers(id),
  net_income_piasters INTEGER NOT NULL DEFAULT 0,
  journal_entry_id TEXT REFERENCES journal_entries(id),
  reversal_journal_entry_id TEXT REFERENCES journal_entries(id),
  remarks TEXT,
  cancel_reason TEXT,
  cancelled_by TEXT REFERENCES users(id),
  cancelled_at TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  submitted_at TEXT,
  CHECK (period_start_date <= period_end_date)
);

CREATE INDEX IF NOT EXISTS idx_user_delegated_perms_user ON user_delegated_permissions (user_id, permission_code);
CREATE INDEX IF NOT EXISTS idx_cost_centers_branch ON cost_centers (branch_id, is_default);
CREATE INDEX IF NOT EXISTS idx_journal_vouchers_branch_status ON journal_vouchers (branch_id, docstatus);
CREATE INDEX IF NOT EXISTS idx_payment_entries_party_status ON payment_entries (party_type, party_id, docstatus);
CREATE INDEX IF NOT EXISTS idx_payment_entry_refs_target ON payment_entry_references (reference_type, reference_id);
CREATE INDEX IF NOT EXISTS idx_stock_transfers_status ON stock_transfers (status, from_branch_id, to_branch_id);
CREATE INDEX IF NOT EXISTS idx_stock_transfer_lines_trf ON stock_transfer_lines (transfer_id, item_id);
CREATE INDEX IF NOT EXISTS idx_fiscal_years_dates ON fiscal_years (year_start_date, year_end_date);
CREATE INDEX IF NOT EXISTS idx_pcv_branch_dates ON period_closing_vouchers (branch_id, period_end_date, docstatus);
`;

const COA_GROUP_SEEDS: ReadonlyArray<{
  id: string;
  code: string;
  name: string;
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  parentId: string | null;
}> = [
  { id: 'acc_grp_1000', code: '1000', name: 'الأصول', accountType: 'asset', parentId: null },
  { id: 'acc_grp_1001', code: '1001', name: 'النقدية والبنوك', accountType: 'asset', parentId: 'acc_grp_1000' },
  { id: 'acc_grp_1100', code: '1100', name: 'الذمم المدينة والعهد', accountType: 'asset', parentId: 'acc_grp_1000' },
  { id: 'acc_grp_1200', code: '1200', name: 'المخزون والبضاعة بالطريق', accountType: 'asset', parentId: 'acc_grp_1000' },
  { id: 'acc_grp_1300', code: '1300', name: 'الأصول الضريبية', accountType: 'asset', parentId: 'acc_grp_1000' },
  { id: 'acc_grp_2000', code: '2000', name: 'الالتزامات', accountType: 'liability', parentId: null },
  { id: 'acc_grp_3000', code: '3000', name: 'حقوق الملكية', accountType: 'equity', parentId: null },
  { id: 'acc_grp_4000', code: '4000', name: 'الإيرادات', accountType: 'revenue', parentId: null },
  { id: 'acc_grp_5000', code: '5000', name: 'التكاليف المباشرة والخصومات', accountType: 'expense', parentId: null },
  { id: 'acc_grp_6000', code: '6000', name: 'المصروفات التشغيلية والفروق', accountType: 'expense', parentId: null },
];

const LEAF_PARENT_MAP: Readonly<Record<string, string>> = {
  acc_1010: 'acc_grp_1001',
  acc_1020: 'acc_grp_1001',
  acc_1030: 'acc_grp_1001',
  acc_1040: 'acc_grp_1001',
  acc_1050: 'acc_grp_1001',
  acc_1110: 'acc_grp_1100',
  acc_1120: 'acc_grp_1100',
  acc_1130: 'acc_grp_1100',
  acc_1140: 'acc_grp_1100',
  acc_1210: 'acc_grp_1200',
  acc_1220: 'acc_grp_1200',
  acc_1310: 'acc_grp_1300',
  acc_2010: 'acc_grp_2000',
  acc_2020: 'acc_grp_2000',
  acc_2030: 'acc_grp_2000',
  acc_2040: 'acc_grp_2000',
  acc_3010: 'acc_grp_3000',
  acc_3020: 'acc_grp_3000',
  acc_3030: 'acc_grp_3000',
  acc_4010: 'acc_grp_4000',
  acc_4020: 'acc_grp_4000',
  acc_4030: 'acc_grp_4000',
  acc_4040: 'acc_grp_4000',
  acc_4050: 'acc_grp_4000',
  acc_4060: 'acc_grp_4000',
  acc_5010: 'acc_grp_5000',
  acc_5020: 'acc_grp_5000',
  acc_5030: 'acc_grp_5000',
  acc_5040: 'acc_grp_5000',
  acc_6010: 'acc_grp_6000',
  acc_6020: 'acc_grp_6000',
  acc_6030: 'acc_grp_6000',
  acc_6040: 'acc_grp_6000',
  acc_6050: 'acc_grp_6000',
  acc_6060: 'acc_grp_6000',
  acc_6070: 'acc_grp_6000',
};

function seedCoaHierarchyAndTransitAccount(db: DatabaseSync): void {
  const insertGroup = db.prepare(
    `INSERT OR IGNORE INTO accounts (id, code, name, account_type, system_role, is_active, parent_account_id, is_group)
     VALUES (?, ?, ?, ?, NULL, 1, ?, 1)`,
  );
  for (const grp of COA_GROUP_SEEDS) {
    insertGroup.run(grp.id, grp.code, grp.name, grp.accountType, grp.parentId);
  }

  db.prepare(
    `INSERT OR IGNORE INTO accounts (id, code, name, account_type, system_role, is_active, parent_account_id, is_group)
     VALUES ('acc_1220', '1220', 'بضاعة بالطريق (تحويلات المخازن)', 'asset', 'stock_in_transit', 1, 'acc_grp_1200', 0)`,
  ).run();

  const updateParent = db.prepare(
    `UPDATE accounts
     SET parent_account_id = COALESCE(parent_account_id, ?),
         is_group = 0
     WHERE id = ?`,
  );
  for (const [accId, parentId] of Object.entries(LEAF_PARENT_MAP)) {
    updateParent.run(parentId, accId);
  }
}

function seedBranchCostCenters(db: DatabaseSync, nowIso: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO cost_centers (
      id, branch_id, code, name, parent_cost_center_id, is_group, is_default, is_active, created_at
    ) VALUES ('cc_root', NULL, 'CC-ROOT', 'مراكز التكلفة الرئيسية', NULL, 1, 0, 1, ?)`,
  ).run(nowIso);

  const branches = db
    .prepare('SELECT id, code, name FROM branches ORDER BY created_at ASC')
    .all() as Array<{ id: string; code: string; name: string }>;

  const insertBranchCc = db.prepare(
    `INSERT OR IGNORE INTO cost_centers (
      id, branch_id, code, name, parent_cost_center_id, is_group, is_default, is_active, created_at
    ) VALUES (?, ?, ?, ?, 'cc_root', 0, 1, 1, ?)`,
  );

  for (const branch of branches) {
    const ccId = `cc_${branch.id}`;
    const ccCode = `CC-${branch.code}`;
    insertBranchCc.run(ccId, branch.id, ccCode, `مركز تكلفة ${branch.name}`, nowIso);
  }
}

function seedFiscalYears(db: DatabaseSync, nowIso: string): void {
  const currentYear = Number.parseInt(nowIso.slice(0, 4), 10);
  const years = new Set<number>([currentYear]);

  const existingPeriodYears = db
    .prepare('SELECT DISTINCT year FROM accounting_periods')
    .all() as Array<{ year: number }>;
  for (const row of existingPeriodYears) {
    if (Number.isInteger(row.year) && row.year >= 2020) {
      years.add(row.year);
    }
  }

  const insertFy = db.prepare(
    `INSERT OR IGNORE INTO fiscal_years (
      id, name, year_start_date, year_end_date, is_short_year, status, is_default, created_at
    ) VALUES (?, ?, ?, ?, 0, 'open', ?, ?)`,
  );

  for (const yr of years) {
    const fyId = `fy_${String(yr)}`;
    const isDefault = yr === currentYear ? 1 : 0;
    insertFy.run(fyId, String(yr), `${String(yr)}-01-01`, `${String(yr)}-12-31`, isDefault, nowIso);
  }

  db.exec(`
    UPDATE accounting_periods
    SET fiscal_year_id = 'fy_' || CAST(year AS TEXT)
    WHERE fiscal_year_id IS NULL
      AND EXISTS (SELECT 1 FROM fiscal_years fy WHERE fy.id = 'fy_' || CAST(accounting_periods.year AS TEXT));
  `);
}

function backfillWarehouseItemCosts(db: DatabaseSync, nowIso: string): void {
  const rows = db
    .prepare(
      `SELECT warehouse_id, item_id, movement_type, quantity_delta_base_units,
              unit_cost_milli_piasters, cost_piasters_total, cost_remainder_milli_piasters
       FROM stock_movements
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all() as Array<{
    warehouse_id: string;
    item_id: string;
    movement_type: string;
    quantity_delta_base_units: number;
    unit_cost_milli_piasters: number;
    cost_piasters_total: number;
    cost_remainder_milli_piasters: number;
  }>;

  const state = new Map<
    string,
    {
      warehouseId: string;
      itemId: string;
      qty: number;
      avgCostMilli: number;
      remainderMilli: number;
      valuationPiasters: number;
    }
  >();

  for (const mv of rows) {
    const key = `${mv.warehouse_id}::${mv.item_id}`;
    const cur = state.get(key) ?? {
      warehouseId: mv.warehouse_id,
      itemId: mv.item_id,
      qty: 0,
      avgCostMilli: 0,
      remainderMilli: 0,
      valuationPiasters: 0,
    };

    const delta = Number(mv.quantity_delta_base_units);
    const rate = Number(mv.unit_cost_milli_piasters);
    const costTotal = Number(mv.cost_piasters_total);
    const prevQty = cur.qty;
    const nextQty = prevQty + delta;

    if (delta > 0) {
      if (prevQty <= 0) {
        cur.avgCostMilli = rate;
      } else {
        const nextValMilli = prevQty * cur.avgCostMilli + delta * rate;
        cur.avgCostMilli = nextQty > 0 ? Math.max(0, Math.round(nextValMilli / nextQty)) : rate;
      }
      cur.valuationPiasters += costTotal;
    } else {
      if (mv.movement_type === 'purchase' && nextQty > 0) {
        const nextValMilli = prevQty * cur.avgCostMilli + delta * rate;
        cur.avgCostMilli = Math.max(0, Math.round(Math.max(nextValMilli, 0) / nextQty));
      } else if (cur.avgCostMilli === 0 && rate > 0) {
        cur.avgCostMilli = rate;
      }
      cur.valuationPiasters -= costTotal;
    }

    cur.qty = nextQty;
    cur.remainderMilli = Number(mv.cost_remainder_milli_piasters);
    state.set(key, cur);
  }

  const upsert = db.prepare(
    `INSERT INTO warehouse_item_costs (
      warehouse_id, item_id, qty_base_units, avg_cost_milli_piasters,
      cost_remainder_milli_piasters, total_valuation_piasters, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(warehouse_id, item_id) DO UPDATE SET
      qty_base_units = excluded.qty_base_units,
      avg_cost_milli_piasters = excluded.avg_cost_milli_piasters,
      cost_remainder_milli_piasters = excluded.cost_remainder_milli_piasters,
      total_valuation_piasters = excluded.total_valuation_piasters,
      updated_at = excluded.updated_at`,
  );

  for (const entry of state.values()) {
    upsert.run(
      entry.warehouseId,
      entry.itemId,
      entry.qty,
      Math.max(0, entry.avgCostMilli),
      entry.remainderMilli,
      entry.valuationPiasters,
      nowIso,
    );
  }
}

interface LegacyTransferLineJson {
  item_id?: string;
  dispatched_quantity_base_units?: number;
  received_quantity_base_units?: number;
  shortage_quantity_base_units?: number;
  unit_cost_milli_piasters?: number;
}

interface LegacyTransferJson {
  transfer_id?: string;
  from_warehouse_id?: string;
  from_branch_id?: string;
  to_warehouse_id?: string;
  to_branch_id?: string;
  status?: 'in_transit' | 'received' | 'received_with_variance';
  items?: LegacyTransferLineJson[];
  notes?: string | null;
  receive_notes?: string | null;
  dispatched_by?: string | null;
  dispatched_at?: string;
  received_by?: string | null;
  received_at?: string | null;
  dispatch_journal_entry_id?: string | null;
  receive_journal_entry_id?: string | null;
  shortage_journal_entry_id?: string | null;
}

function migrateLegacySettingsTransfers(db: DatabaseSync, nowIso: string): void {
  const rows = db
    .prepare("SELECT key, value_json FROM settings WHERE key LIKE 'stock_transfer:%'")
    .all() as Array<{ key: string; value_json: string }>;

  for (const row of rows) {
    let parsed: LegacyTransferJson | null = null;
    try {
      parsed = JSON.parse(row.value_json) as LegacyTransferJson;
    } catch {
      continue;
    }
    if (
      !parsed ||
      !parsed.transfer_id ||
      !parsed.from_warehouse_id ||
      !parsed.from_branch_id ||
      !parsed.to_warehouse_id ||
      !parsed.to_branch_id
    ) {
      continue;
    }

    const exists = db
      .prepare('SELECT id FROM stock_transfers WHERE id = ?')
      .get(parsed.transfer_id) as { id: string } | undefined;
    if (exists) {
      continue;
    }

    const status =
      parsed.status === 'received' || parsed.status === 'received_with_variance'
        ? parsed.status
        : 'in_transit';

    db.prepare(
      `INSERT OR IGNORE INTO stock_transfers (
        id, transfer_number, from_warehouse_id, from_branch_id, to_warehouse_id, to_branch_id,
        status, docstatus, amended_from, shortage_cost_center_id, notes, receive_notes,
        cancel_reason, dispatched_by, dispatched_at, received_by, received_at,
        cancelled_by, cancelled_at, dispatch_journal_entry_id, receive_journal_entry_id,
        shortage_journal_entry_id, cancel_journal_entry_id, idempotency_key, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL, ?, ?, ?)`,
    ).run(
      parsed.transfer_id,
      parsed.transfer_id.toUpperCase(),
      parsed.from_warehouse_id,
      parsed.from_branch_id,
      parsed.to_warehouse_id,
      parsed.to_branch_id,
      status,
      `cc_${parsed.to_branch_id}`,
      parsed.notes ?? null,
      parsed.receive_notes ?? null,
      parsed.dispatched_by ?? null,
      parsed.dispatched_at ?? nowIso,
      parsed.received_by ?? null,
      parsed.received_at ?? null,
      parsed.dispatch_journal_entry_id ?? null,
      parsed.receive_journal_entry_id ?? null,
      parsed.shortage_journal_entry_id ?? null,
      `legacy_mig:${parsed.transfer_id}`,
      parsed.dispatched_by ?? null,
      parsed.dispatched_at ?? nowIso,
    );

    const lines = Array.isArray(parsed.items) ? parsed.items : [];
    for (const line of lines) {
      if (!line.item_id || !line.dispatched_quantity_base_units) {
        continue;
      }
      const dispQty = Number(line.dispatched_quantity_base_units);
      const recvQty = Number(line.received_quantity_base_units ?? 0);
      const shortQty = Number(line.shortage_quantity_base_units ?? Math.max(0, dispQty - recvQty));
      const unitCost = Number(line.unit_cost_milli_piasters ?? 0);
      const dispCost = Math.max(0, Math.round((dispQty * unitCost) / 1000));
      const recvCost = Math.max(0, Math.round((recvQty * unitCost) / 1000));

      db.prepare(
        `INSERT OR IGNORE INTO stock_transfer_lines (
          id, transfer_id, item_id, dispatched_quantity_base_units,
          received_quantity_base_units, shortage_quantity_base_units,
          unit_cost_milli_piasters, dispatched_cost_piasters, received_cost_piasters
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `stfl_${crypto.randomUUID()}`,
        parsed.transfer_id,
        line.item_id,
        dispQty,
        recvQty,
        shortQty,
        unitCost,
        dispCost,
        recvCost,
      );
    }
  }
}

/**
 * Forward-only additive v2.6 migration (Phase 13-Core -> PRAGMA user_version = 3).
 * Strictly preserves all 61 baseline tables, 16 SQLite triggers, 35 original account roles,
 * 7 roles, and 66 base permissions without modifying or dropping any trigger.
 */
export function applyV26CoreMigrations(db: DatabaseSync): V26MigrationResult {
  const startMs = performance.now();
  let fromVersion = getSchemaVersion(db);
  if (fromVersion < 2) {
    applySchemaAndSeeds(db);
    fromVersion = getSchemaVersion(db);
  }
  if (fromVersion >= V26_SCHEMA_VERSION) {
    return {
      fromVersion,
      toVersion: fromVersion,
      durationMs: 0,
      applied: false,
    };
  }

  const nowIso = new Date().toISOString();
  db.exec('SAVEPOINT sp_v26_core_migrate;');
  try {
    addColumnIfMissing(db, 'accounts', 'parent_account_id', 'TEXT REFERENCES accounts(id)');
    addColumnIfMissing(db, 'accounts', 'is_group', 'INTEGER NOT NULL DEFAULT 0 CHECK (is_group IN (0, 1))');

    addColumnIfMissing(db, 'journal_lines', 'cost_center_id', 'TEXT');

    addColumnIfMissing(db, 'purchase_invoices', 'docstatus', 'INTEGER NOT NULL DEFAULT 1 CHECK (docstatus IN (0, 1, 2))');
    addColumnIfMissing(db, 'purchase_invoices', 'amended_from', 'TEXT');
    addColumnIfMissing(db, 'purchase_invoices', 'reversal_journal_entry_id', 'TEXT');
    addColumnIfMissing(db, 'purchase_invoices', 'cancel_reason', 'TEXT');
    addColumnIfMissing(db, 'purchase_invoices', 'cancelled_by', 'TEXT');
    addColumnIfMissing(db, 'purchase_invoices', 'cancelled_at', 'TEXT');
    addColumnIfMissing(db, 'purchase_invoices', 'cost_center_id', 'TEXT');

    addColumnIfMissing(db, 'expenses', 'docstatus', 'INTEGER NOT NULL DEFAULT 1 CHECK (docstatus IN (0, 1, 2))');
    addColumnIfMissing(db, 'expenses', 'amended_from', 'TEXT');
    addColumnIfMissing(db, 'expenses', 'reversal_journal_entry_id', 'TEXT');
    addColumnIfMissing(db, 'expenses', 'cancel_reason', 'TEXT');
    addColumnIfMissing(db, 'expenses', 'cancelled_by', 'TEXT');
    addColumnIfMissing(db, 'expenses', 'cancelled_at', 'TEXT');
    addColumnIfMissing(db, 'expenses', 'cost_center_id', 'TEXT');

    addColumnIfMissing(db, 'stock_counts', 'docstatus', 'INTEGER NOT NULL DEFAULT 1 CHECK (docstatus IN (0, 1, 2))');
    addColumnIfMissing(db, 'stock_counts', 'amended_from', 'TEXT');
    addColumnIfMissing(db, 'stock_counts', 'reversal_journal_entry_id', 'TEXT');
    addColumnIfMissing(db, 'stock_counts', 'cancel_reason', 'TEXT');
    addColumnIfMissing(db, 'stock_counts', 'cancelled_by', 'TEXT');
    addColumnIfMissing(db, 'stock_counts', 'cancelled_at', 'TEXT');
    addColumnIfMissing(db, 'stock_counts', 'cost_center_id', 'TEXT');

    addColumnIfMissing(db, 'accounting_periods', 'fiscal_year_id', 'TEXT');
    addColumnIfMissing(db, 'accounting_periods', 'reopened_at', 'TEXT');
    addColumnIfMissing(db, 'accounting_periods', 'reopened_by', 'TEXT');
    addColumnIfMissing(db, 'accounting_periods', 'reopen_reason', 'TEXT');

    db.exec(V26_TABLES_DDL_SQL);

    seedCoaHierarchyAndTransitAccount(db);
    seedBranchCostCenters(db, nowIso);
    seedFiscalYears(db, nowIso);
    backfillWarehouseItemCosts(db, nowIso);
    migrateLegacySettingsTransfers(db, nowIso);

    verifyBootGuard(db);
    db.exec(`PRAGMA user_version = ${String(V26_SCHEMA_VERSION)};`);
    db.exec('RELEASE SAVEPOINT sp_v26_core_migrate;');

    const durationMs = Math.max(0, Math.round(performance.now() - startMs));
    return {
      fromVersion,
      toVersion: V26_SCHEMA_VERSION,
      durationMs,
      applied: true,
    };
  } catch (err) {
    db.exec('ROLLBACK TO SAVEPOINT sp_v26_core_migrate;');
    db.exec('RELEASE SAVEPOINT sp_v26_core_migrate;');
    throw err;
  }
}

/**
 * Fast, idempotent guard safe to call inside or outside an active transaction.
 */
export function ensureV26Schema(db: DatabaseSync): void {
  if (getSchemaVersion(db) >= V26_SCHEMA_VERSION) {
    return;
  }
  applyV26CoreMigrations(db);
}

/**
 * Checks whether a database has already been upgraded to v2.6 (Phase 13-Core).
 */
export function isV26SchemaApplied(db: DatabaseSync): boolean {
  return getSchemaVersion(db) >= V26_SCHEMA_VERSION;
}
