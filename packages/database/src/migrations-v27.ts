import type { DatabaseSync } from 'node:sqlite';
import { verifyBootGuard } from './ddl.js';
import { applyV26CoreMigrations } from './migrations-v26.js';

export const V27_SCHEMA_VERSION = 4;

export const V27_TABLE_NAMES_DROP_ORDER: readonly string[] = [
  'custody_transactions',
  'custody_revenue_sources',
  'custody_wallets',
  'fixed_assets',
  'supplier_bill_payment_allocations',
  'supplier_bill_lines',
  'supplier_bills',
  'backoffice_expenses',
] as const;

export interface V27MigrationResult {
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

export const V27_TABLES_DDL_SQL = `
CREATE TABLE IF NOT EXISTS backoffice_expenses (
  id TEXT PRIMARY KEY NOT NULL,
  voucher_number TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  expense_date TEXT NOT NULL,
  expense_account_id TEXT NOT NULL REFERENCES accounts(id),
  paid_from_account_id TEXT NOT NULL REFERENCES accounts(id),
  cost_center_id TEXT REFERENCES cost_centers(id),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  payment_method TEXT NOT NULL DEFAULT 'cash',
  ref_no TEXT,
  category_label TEXT,
  sub_category_label TEXT,
  notes TEXT,
  docstatus INTEGER NOT NULL DEFAULT 1 CHECK (docstatus IN (0, 1, 2)),
  amended_from TEXT REFERENCES backoffice_expenses(id),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  reversal_journal_entry_id TEXT REFERENCES journal_entries(id),
  cancel_reason TEXT,
  cancelled_by TEXT REFERENCES users(id),
  cancelled_at TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  submitted_at TEXT
);

CREATE TABLE IF NOT EXISTS supplier_bills (
  id TEXT PRIMARY KEY NOT NULL,
  bill_number TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  supplier_invoice_no TEXT,
  bill_date TEXT NOT NULL,
  due_date TEXT,
  subtotal_piasters INTEGER NOT NULL CHECK (subtotal_piasters >= 0),
  vat_piasters INTEGER NOT NULL DEFAULT 0 CHECK (vat_piasters >= 0),
  total_piasters INTEGER NOT NULL CHECK (total_piasters = subtotal_piasters + vat_piasters),
  paid_amount_piasters INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_piasters >= 0),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'partially_paid', 'paid', 'cancelled')),
  docstatus INTEGER NOT NULL DEFAULT 1 CHECK (docstatus IN (0, 1, 2)),
  amended_from TEXT REFERENCES supplier_bills(id),
  cost_center_id TEXT REFERENCES cost_centers(id),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  reversal_journal_entry_id TEXT REFERENCES journal_entries(id),
  notes TEXT,
  cancel_reason TEXT,
  cancelled_by TEXT REFERENCES users(id),
  cancelled_at TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  submitted_at TEXT
);

CREATE TABLE IF NOT EXISTS supplier_bill_lines (
  id TEXT PRIMARY KEY NOT NULL,
  supplier_bill_id TEXT NOT NULL REFERENCES supplier_bills(id),
  line_kind TEXT NOT NULL CHECK (line_kind IN ('service_expense', 'fixed_asset')),
  target_account_id TEXT NOT NULL REFERENCES accounts(id),
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price_piasters INTEGER NOT NULL CHECK (unit_price_piasters >= 0),
  line_net_piasters INTEGER NOT NULL CHECK (line_net_piasters >= 0),
  line_vat_piasters INTEGER NOT NULL DEFAULT 0 CHECK (line_vat_piasters >= 0),
  line_total_piasters INTEGER NOT NULL CHECK (line_total_piasters = line_net_piasters + line_vat_piasters),
  asset_name TEXT
);

CREATE TABLE IF NOT EXISTS supplier_bill_payment_allocations (
  id TEXT PRIMARY KEY NOT NULL,
  payment_entry_id TEXT NOT NULL REFERENCES payment_entries(id),
  supplier_bill_id TEXT NOT NULL REFERENCES supplier_bills(id),
  allocated_piasters INTEGER NOT NULL CHECK (allocated_piasters > 0),
  created_at TEXT NOT NULL,
  UNIQUE (payment_entry_id, supplier_bill_id)
);

CREATE TABLE IF NOT EXISTS fixed_assets (
  id TEXT PRIMARY KEY NOT NULL,
  asset_code TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  asset_account_id TEXT NOT NULL REFERENCES accounts(id),
  acquisition_date TEXT NOT NULL,
  acquisition_cost_piasters INTEGER NOT NULL CHECK (acquisition_cost_piasters > 0),
  source_type TEXT NOT NULL CHECK (source_type IN ('supplier_bill', 'custody_tx', 'opening_import', 'manual')),
  source_id TEXT,
  supplier_id TEXT REFERENCES suppliers(id),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disposed', 'cancelled')),
  notes TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS custody_wallets (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  wallet_kind TEXT NOT NULL CHECK (wallet_kind IN ('main_safe', 'sub_safe', 'personal_custody')),
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
  holder_name TEXT,
  holder_user_id TEXT REFERENCES users(id),
  allow_negative INTEGER NOT NULL DEFAULT 1 CHECK (allow_negative IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  notes TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS custody_revenue_sources (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('tickets', 'tenant_rent', 'utility_recovery', 'sub_activity', 'other')),
  revenue_account_id TEXT NOT NULL REFERENCES accounts(id),
  default_sub_category TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  notes TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS custody_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  tx_number TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  tx_type TEXT NOT NULL CHECK (
    tx_type IN (
      'transfer',
      'expense',
      'fixed_asset',
      'supplier_payment',
      'employee_advance',
      'advance_recovery',
      'revenue_collection',
      'owner_financing_in',
      'owner_financing_out'
    )
  ),
  operational_date TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  wallet_id TEXT NOT NULL REFERENCES custody_wallets(id),
  counterparty_wallet_id TEXT REFERENCES custody_wallets(id),
  target_account_id TEXT REFERENCES accounts(id),
  supplier_id TEXT REFERENCES suppliers(id),
  revenue_source_id TEXT REFERENCES custody_revenue_sources(id),
  employee_name TEXT,
  category_label TEXT,
  sub_category_label TEXT,
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  payment_method TEXT NOT NULL DEFAULT 'cash',
  ref_no TEXT,
  description TEXT NOT NULL,
  cost_center_id TEXT REFERENCES cost_centers(id),
  docstatus INTEGER NOT NULL DEFAULT 1 CHECK (docstatus IN (0, 1, 2)),
  reversal_of_tx_id TEXT REFERENCES custody_transactions(id),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  reversal_journal_entry_id TEXT REFERENCES journal_entries(id),
  payment_entry_id TEXT REFERENCES payment_entries(id),
  fixed_asset_id TEXT REFERENCES fixed_assets(id),
  cancel_reason TEXT,
  cancelled_by TEXT REFERENCES users(id),
  cancelled_at TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_backoffice_expenses_branch_date ON backoffice_expenses (branch_id, expense_date, docstatus);
CREATE INDEX IF NOT EXISTS idx_supplier_bills_supplier_status ON supplier_bills (supplier_id, docstatus, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_supplier_bills_unique_inv ON supplier_bills (supplier_id, supplier_invoice_no) WHERE supplier_invoice_no IS NOT NULL AND supplier_invoice_no <> '' AND docstatus <> 2;
CREATE INDEX IF NOT EXISTS idx_supplier_bill_lines_bill ON supplier_bill_lines (supplier_bill_id);
CREATE INDEX IF NOT EXISTS idx_supplier_bill_alloc_bill ON supplier_bill_payment_allocations (supplier_bill_id);
CREATE INDEX IF NOT EXISTS idx_fixed_assets_branch_status ON fixed_assets (branch_id, status);
CREATE INDEX IF NOT EXISTS idx_custody_wallets_branch ON custody_wallets (branch_id, wallet_kind, is_active);
CREATE INDEX IF NOT EXISTS idx_custody_rev_sources_branch ON custody_revenue_sources (branch_id, is_active);
CREATE INDEX IF NOT EXISTS idx_custody_tx_wallet_date ON custody_transactions (wallet_id, operational_date, docstatus);
CREATE INDEX IF NOT EXISTS idx_custody_tx_branch_type ON custody_transactions (branch_id, tx_type, operational_date);
`;

function seedPhase14AdditiveAccounts(db: DatabaseSync): void {
  db.prepare(
    `INSERT OR IGNORE INTO accounts (id, code, name, account_type, system_role, is_active, parent_account_id, is_group)
     VALUES ('acc_grp_1500', '1500', 'الأصول الثابتة والتأسيس', 'asset', NULL, 1, 'acc_grp_1000', 1)`,
  ).run();

  const additiveLeaves: ReadonlyArray<{
    id: string;
    code: string;
    name: string;
    accountType: 'asset' | 'liability' | 'revenue';
    systemRole: string;
    parentId: string;
  }> = [
    {
      id: 'acc_1510',
      code: '1510',
      name: 'تجهيزات وإنشاءات ومباني مؤقتة',
      accountType: 'asset',
      systemRole: 'fixed_asset_structures',
      parentId: 'acc_grp_1500',
    },
    {
      id: 'acc_1520',
      code: '1520',
      name: 'أثاث ومفروشات وتجهيزات مكان',
      accountType: 'asset',
      systemRole: 'fixed_asset_furniture',
      parentId: 'acc_grp_1500',
    },
    {
      id: 'acc_1530',
      code: '1530',
      name: 'معدات وأجهزة وإضاءة وصوتيات',
      accountType: 'asset',
      systemRole: 'fixed_asset_equipment',
      parentId: 'acc_grp_1500',
    },
    {
      id: 'acc_1540',
      code: '1540',
      name: 'تراخيص كبرى ومصروفات تأسيس رأسمالية',
      accountType: 'asset',
      systemRole: 'fixed_asset_licenses',
      parentId: 'acc_grp_1500',
    },
    {
      id: 'acc_1150',
      code: '1150',
      name: 'سلف الموظفين',
      accountType: 'asset',
      systemRole: 'employee_advances',
      parentId: 'acc_grp_1100',
    },
    {
      id: 'acc_2050',
      code: '2050',
      name: 'جاري المالك وتمويل الشركاء',
      accountType: 'liability',
      systemRole: 'owner_financing_payable',
      parentId: 'acc_grp_2000',
    },
    {
      id: 'acc_4070',
      code: '4070',
      name: 'إيرادات تشغيلية وأنشطة أخرى',
      accountType: 'revenue',
      systemRole: 'other_operating_revenue',
      parentId: 'acc_grp_4000',
    },
  ];

  const insertLeaf = db.prepare(
    `INSERT OR IGNORE INTO accounts (id, code, name, account_type, system_role, is_active, parent_account_id, is_group)
     VALUES (?, ?, ?, ?, ?, 1, ?, 0)`,
  );
  for (const acc of additiveLeaves) {
    insertLeaf.run(acc.id, acc.code, acc.name, acc.accountType, acc.systemRole, acc.parentId);
  }
}

/**
 * Forward-only additive v2.7 migration (Phase 14 -> PRAGMA user_version = 4).
 * Strictly preserves all 61 baseline tables, 16 SQLite triggers, 35 original account roles,
 * 7 roles, 66 base permissions, and v2.6 tables without modifying or dropping any trigger.
 */
export function applyV27Phase14Migrations(db: DatabaseSync): V27MigrationResult {
  const startMs = performance.now();
  let fromVersion = getSchemaVersion(db);
  if (fromVersion < 3) {
    applyV26CoreMigrations(db);
    fromVersion = getSchemaVersion(db);
  }
  if (fromVersion >= V27_SCHEMA_VERSION) {
    return {
      fromVersion,
      toVersion: fromVersion,
      durationMs: 0,
      applied: false,
    };
  }

  db.exec('SAVEPOINT sp_v27_phase14_migrate;');
  try {
    addColumnIfMissing(db, 'branches', 'operational_day_cutoff_time', "TEXT NOT NULL DEFAULT '00:00'");
    addColumnIfMissing(db, 'payment_entries', 'paid_account_id', 'TEXT REFERENCES accounts(id)');

    db.exec(V27_TABLES_DDL_SQL);
    seedPhase14AdditiveAccounts(db);

    verifyBootGuard(db);
    db.exec(`PRAGMA user_version = ${String(V27_SCHEMA_VERSION)};`);
    db.exec('RELEASE SAVEPOINT sp_v27_phase14_migrate;');

    const durationMs = Math.max(0, Math.round(performance.now() - startMs));
    return {
      fromVersion,
      toVersion: V27_SCHEMA_VERSION,
      durationMs,
      applied: true,
    };
  } catch (err) {
    db.exec('ROLLBACK TO SAVEPOINT sp_v27_phase14_migrate;');
    db.exec('RELEASE SAVEPOINT sp_v27_phase14_migrate;');
    throw err;
  }
}

/**
 * Fast, idempotent guard safe to call inside or outside an active transaction.
 */
export function ensureV27Schema(db: DatabaseSync): void {
  if (getSchemaVersion(db) >= V27_SCHEMA_VERSION) {
    return;
  }
  applyV27Phase14Migrations(db);
}

/**
 * Checks whether a database has already been upgraded to v2.7 (Phase 14).
 */
export function isV27SchemaApplied(db: DatabaseSync): boolean {
  return getSchemaVersion(db) >= V27_SCHEMA_VERSION;
}
