import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/**
 * All 35 mandatory system_role values from Appendix E.5.2 used across Appendix B postings.
 */
export const REQUIRED_ACCOUNT_SYSTEM_ROLES: readonly string[] = [
  'cash_drawer',
  'main_safe',
  'bank_card_pos',
  'mobile_wallet',
  'instapay',
  'driver_custody',
  'aggregator_receivable',
  'employee_shortage_receivable',
  'customer_receivable',
  'inventory_asset',
  'vat_input_receivable',
  'supplier_payable',
  'vat_output_payable',
  'tips_payable',
  'accrued_liabilities',
  'owner_capital',
  'owner_drawings',
  'retained_earnings',
  'sales_revenue_dine_in',
  'sales_revenue_takeaway',
  'sales_revenue_delivery',
  'sales_revenue_aggregator',
  'service_charge_revenue',
  'delivery_fee_revenue',
  'cogs_food_cost',
  'waste_expense',
  'inventory_waste_adjustment',
  'discounts_allowed',
  'operating_expense',
  'aggregator_commission_expense',
  'bank_fees_expense',
  'rounding_gain_loss',
  'shift_over_short',
  'variance_cash',
  'variance_electronic',
] as const;

export const ALL_TABLE_NAMES_DROP_ORDER: readonly string[] = [
  'print_jobs',
  'kds_ticket_items',
  'kds_tickets',
  'aggregator_settlements',
  'courier_shortages',
  'courier_settlements',
  'driver_custody',
  'order_voids',
  'order_payments',
  'order_item_modifiers',
  'order_items',
  'orders',
  'customers',
  'dining_tables',
  'device_z_reports',
  'cash_drawer_denominations',
  'tip_payouts',
  'shift_deposits',
  'shift_events',
  'expenses',
  'event_outbox',
  'shifts',
  'opening_balances',
  'expense_categories',
  'journal_lines',
  'journal_entries',
  'accounting_periods',
  'accounts',
  'stock_count_lines',
  'stock_counts',
  'item_availability_log',
  'item_availability',
  'negative_stock_alerts',
  'stock_valuations',
  'stock_movements',
  'purchase_invoice_lines',
  'purchase_invoices',
  'recipe_lines',
  'recipes',
  'item_modifier_groups',
  'modifiers',
  'modifier_groups',
  'item_variants',
  'items',
  'categories',
  'suppliers',
  'warehouses',
  'settings',
  'backups_log',
  'sync_outbox',
  'audit_logs',
  'enabled_modules',
  'mcp_tokens',
  'users',
  'role_permissions',
  'permissions',
  'roles',
  'devices',
  'branch_tax_policies',
  'branches',
  'organizations',
] as const;

export const ALL_TRIGGER_NAMES: readonly string[] = [
  'trg_tax_policy_no_update',
  'trg_tax_policy_no_delete',
  'trg_stock_movements_no_update',
  'trg_stock_movements_no_delete',
  'trg_journal_entries_no_update',
  'trg_journal_entries_no_delete',
  'trg_journal_lines_no_update',
  'trg_journal_lines_no_delete',
  'trg_audit_logs_no_update',
  'trg_audit_logs_no_delete',
  'trg_journal_entries_closed_period',
  'trg_payment_method_immutable',
  'trg_manual_86_requires_approval_insert',
  'trg_manual_86_requires_approval_update',
  'trg_settle_only_cod',
  'trg_refund_same_payment_method',
] as const;

/**
 * Complete 61-table DDL ordered topologically so every FOREIGN KEY target exists prior to creation.
 */
export const SCHEMA_DDL_SQL = `
-- ============================================================
-- E.1 Core Foundation Tables (14 pre-shift + event_outbox below)
-- ============================================================

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  default_currency TEXT NOT NULL DEFAULT 'EGP',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS branches (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT,
  phone TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_local_server INTEGER NOT NULL DEFAULT 0 CHECK (is_local_server IN (0, 1)),
  shift_shortage_tolerance_piasters INTEGER NOT NULL DEFAULT 1000 CHECK (shift_shortage_tolerance_piasters >= 0),
  cashier_max_shift_discount_piasters INTEGER NOT NULL DEFAULT 20000 CHECK (cashier_max_shift_discount_piasters >= 0),
  drawer_expense_max_piasters INTEGER NOT NULL DEFAULT 50000 CHECK (drawer_expense_max_piasters >= 0),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS branch_tax_policies (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
  tax_rate_bps INTEGER NOT NULL DEFAULT 1400 CHECK (tax_rate_bps >= 0),
  service_charge_bps INTEGER NOT NULL DEFAULT 1200 CHECK (service_charge_bps >= 0),
  service_charge_scope TEXT NOT NULL DEFAULT 'dine_in' CHECK (service_charge_scope IN ('dine_in', 'none')),
  service_base_config TEXT NOT NULL DEFAULT 'net_after_discount' CHECK (service_base_config IN ('net_after_discount', 'gross')),
  price_includes_tax INTEGER NOT NULL DEFAULT 1 CHECK (price_includes_tax IN (0, 1)),
  cash_rounding_step_piasters INTEGER NOT NULL DEFAULT 5 CHECK (cash_rounding_step_piasters IN (1, 5, 10, 25, 50, 100)),
  effective_from TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (branch_id, policy_version)
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  device_type TEXT NOT NULL CHECK (device_type IN ('server', 'pos', 'kds', 'backoffice')),
  device_token_hash TEXT NOT NULL,
  last_sequence_number INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence_number >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE CHECK (code IN ('owner', 'manager', 'cashier', 'barista', 'courier', 'accountant', 'ai_agent')),
  name TEXT NOT NULL,
  max_order_discount_bps INTEGER NOT NULL DEFAULT 0 CHECK (max_order_discount_bps BETWEEN 0 AND 10000)
);

CREATE TABLE IF NOT EXISTS permissions (
  code TEXT PRIMARY KEY NOT NULL,
  module TEXT NOT NULL CHECK (module IN ('core', 'inventory', 'accounting', 'pos', 'kds')),
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id TEXT NOT NULL REFERENCES roles(id),
  permission_code TEXT NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT REFERENCES branches(id),
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT,
  pin_code_hash TEXT NOT NULL,
  pin_failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (pin_failed_attempts >= 0),
  pin_locked_until TEXT,
  role_id TEXT NOT NULL REFERENCES roles(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  issued_by_user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoke_reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS enabled_modules (
  module_id TEXT NOT NULL CHECK (module_id IN ('inventory', 'accounting', 'pos', 'kds')),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
  config_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (module_id, branch_id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  timestamp TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'ai_agent', 'system')),
  actor_id TEXT REFERENCES users(id),
  device_id TEXT REFERENCES devices(id),
  action_name TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  idempotency_key TEXT NOT NULL,
  deduplicated_of_audit_id TEXT REFERENCES audit_logs(id),
  override_by_user_id TEXT REFERENCES users(id),
  CHECK (actor_type <> 'user' OR (actor_id IS NOT NULL AND device_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS sync_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  action_name TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'synced', 'failed')),
  created_at TEXT NOT NULL,
  synced_at TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS backups_log (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  backup_type TEXT NOT NULL CHECK (backup_type IN ('quarter_hourly_local', 'hourly_encrypted', 'daily_encrypted', 'monthly_encrypted', 'pre_migration')),
  file_path TEXT NOT NULL,
  salt TEXT NOT NULL,
  nonce TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  sha256_checksum TEXT NOT NULL,
  row_count_snapshot_json TEXT NOT NULL,
  encryption_verified INTEGER NOT NULL DEFAULT 0 CHECK (encryption_verified IN (0, 1)),
  verified_restore INTEGER NOT NULL DEFAULT 0 CHECK (verified_restore IN (0, 1)),
  restore_device_id TEXT REFERENCES devices(id),
  rpo_ms INTEGER NOT NULL CHECK (rpo_ms <= 3600000),
  rto_ms INTEGER NOT NULL CHECK (rto_ms <= 14400000),
  restore_duration_ms INTEGER,
  pruned_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'GLOBAL',
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (key, branch_id)
);

-- ============================================================
-- E.2 Inventory Tables (19 tables)
-- ============================================================

CREATE TABLE IF NOT EXISTS warehouses (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  is_default_prep_warehouse INTEGER NOT NULL DEFAULT 0 CHECK (is_default_prep_warehouse IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  tax_id TEXT,
  payment_terms TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY NOT NULL,
  sku TEXT NOT NULL UNIQUE,
  barcode TEXT UNIQUE,
  name TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  item_type TEXT NOT NULL CHECK (item_type IN ('raw_ingredient', 'recipe_item', 'ready_item')),
  base_unit TEXT NOT NULL CHECK (base_unit IN ('gram', 'ml', 'piece')),
  purchase_unit_name TEXT NOT NULL,
  conversion_to_base INTEGER NOT NULL DEFAULT 1 CHECK (conversion_to_base >= 1),
  avg_cost_milli_piasters INTEGER NOT NULL DEFAULT 0 CHECK (avg_cost_milli_piasters >= 0),
  cost_remainder_milli_piasters INTEGER NOT NULL DEFAULT 0,
  sale_price_piasters INTEGER NOT NULL DEFAULT 0 CHECK (sale_price_piasters >= 0),
  reorder_level_base_units INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level_base_units >= 0),
  prep_station TEXT NOT NULL DEFAULT 'none' CHECK (prep_station IN ('bar', 'kitchen', 'none')),
  vat_applicable INTEGER NOT NULL DEFAULT 1 CHECK (vat_applicable IN (0, 1)),
  auto_86_on_zero_stock INTEGER NOT NULL DEFAULT 0 CHECK (auto_86_on_zero_stock IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS item_variants (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id),
  name TEXT NOT NULL,
  price_delta_piasters INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS modifier_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  min_select INTEGER NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select INTEGER NOT NULL DEFAULT 1 CHECK (max_select >= min_select)
);

CREATE TABLE IF NOT EXISTS modifiers (
  id TEXT PRIMARY KEY NOT NULL,
  group_id TEXT NOT NULL REFERENCES modifier_groups(id),
  name TEXT NOT NULL,
  modifier_behavior TEXT NOT NULL CHECK (modifier_behavior IN ('add', 'free_note', 'exclude')),
  price_piasters INTEGER NOT NULL DEFAULT 0 CHECK (price_piasters >= 0),
  linked_ingredient_item_id TEXT REFERENCES items(id),
  linked_quantity_base_units INTEGER NOT NULL DEFAULT 0 CHECK (linked_quantity_base_units >= 0)
);

CREATE TABLE IF NOT EXISTS item_modifier_groups (
  item_id TEXT NOT NULL REFERENCES items(id),
  group_id TEXT NOT NULL REFERENCES modifier_groups(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, group_id)
);

CREATE TABLE IF NOT EXISTS recipes (
  id TEXT PRIMARY KEY NOT NULL,
  parent_item_id TEXT NOT NULL REFERENCES items(id),
  variant_id TEXT REFERENCES item_variants(id),
  variant_key TEXT NOT NULL DEFAULT 'BASE',
  notes TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (parent_item_id, variant_key)
);

CREATE TABLE IF NOT EXISTS recipe_lines (
  id TEXT PRIMARY KEY NOT NULL,
  recipe_id TEXT NOT NULL REFERENCES recipes(id),
  parent_item_id TEXT NOT NULL REFERENCES items(id),
  variant_id TEXT REFERENCES item_variants(id),
  modifier_id TEXT REFERENCES modifiers(id),
  ingredient_item_id TEXT NOT NULL REFERENCES items(id),
  quantity_base_units INTEGER NOT NULL CHECK (quantity_base_units > 0),
  yield_factor_bps INTEGER NOT NULL DEFAULT 10000 CHECK (yield_factor_bps BETWEEN 100 AND 10000)
);

CREATE TABLE IF NOT EXISTS purchase_invoices (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  invoice_number TEXT NOT NULL,
  invoice_date TEXT NOT NULL,
  subtotal_piasters INTEGER NOT NULL CHECK (subtotal_piasters >= 0),
  vat_piasters INTEGER NOT NULL DEFAULT 0 CHECK (vat_piasters >= 0),
  total_piasters INTEGER NOT NULL CHECK (total_piasters = subtotal_piasters + vat_piasters),
  paid_amount_piasters INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_piasters >= 0),
  status TEXT NOT NULL CHECK (status IN ('posted', 'partially_paid', 'paid', 'reversed')),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (supplier_id, invoice_number)
);

CREATE TABLE IF NOT EXISTS purchase_invoice_lines (
  id TEXT PRIMARY KEY NOT NULL,
  purchase_invoice_id TEXT NOT NULL REFERENCES purchase_invoices(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  purchase_qty INTEGER NOT NULL CHECK (purchase_qty > 0),
  quantity_base_units INTEGER NOT NULL CHECK (quantity_base_units > 0),
  unit_cost_milli_piasters INTEGER NOT NULL CHECK (unit_cost_milli_piasters >= 0),
  line_net_piasters INTEGER NOT NULL CHECK (line_net_piasters >= 0),
  line_vat_piasters INTEGER NOT NULL DEFAULT 0 CHECK (line_vat_piasters >= 0),
  line_total_piasters INTEGER NOT NULL CHECK (line_total_piasters = line_net_piasters + line_vat_piasters)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY NOT NULL,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('opening', 'purchase', 'sale_deduction', 'sale_reversal', 'waste', 'transfer_in', 'transfer_out', 'reconciliation_adjustment')),
  quantity_delta_base_units INTEGER NOT NULL CHECK (quantity_delta_base_units <> 0),
  unit_cost_milli_piasters INTEGER NOT NULL CHECK (unit_cost_milli_piasters >= 0),
  cost_piasters_total INTEGER NOT NULL CHECK (cost_piasters_total >= 0),
  cost_remainder_milli_piasters INTEGER NOT NULL DEFAULT 0,
  cost_basis TEXT NOT NULL CHECK (cost_basis IN ('avg_cost', 'last_known', 'manual')),
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  void_of_movement_id TEXT REFERENCES stock_movements(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  actor_type TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'ai_agent', 'system')),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  CHECK (actor_type <> 'user' OR created_by IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS stock_valuations (
  id TEXT PRIMARY KEY NOT NULL,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  as_of_date TEXT NOT NULL,
  qty_base_units INTEGER NOT NULL,
  avg_cost_milli_piasters INTEGER NOT NULL CHECK (avg_cost_milli_piasters >= 0),
  total_valuation_piasters INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('reconciliation', 'period_close')),
  journal_entry_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS negative_stock_alerts (
  id TEXT PRIMARY KEY NOT NULL,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  stock_at_alert_base_units INTEGER NOT NULL CHECK (stock_at_alert_base_units < 0),
  trigger_order_id TEXT NOT NULL,
  is_resolved INTEGER NOT NULL DEFAULT 0 CHECK (is_resolved IN (0, 1)),
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS item_availability (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  is_available INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1)),
  reason TEXT CHECK (reason IN ('sold_out', 'manual_86', 'restored')),
  actor_type TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'ai_agent', 'system')),
  updated_by TEXT REFERENCES users(id),
  approved_by_user_id TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL,
  UNIQUE (item_id, branch_id),
  CHECK (reason <> 'manual_86' OR approved_by_user_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS item_availability_log (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  reason TEXT NOT NULL CHECK (reason IN ('sold_out', 'manual_86', 'restored', 'auto_86')),
  previous_reason TEXT,
  actor_type TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'ai_agent', 'system')),
  approved_by_user_id TEXT REFERENCES users(id),
  changed_by TEXT REFERENCES users(id),
  changed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_counts (
  id TEXT PRIMARY KEY NOT NULL,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  status TEXT NOT NULL CHECK (status IN ('draft', 'reconciled')),
  counted_by TEXT NOT NULL REFERENCES users(id),
  approved_by TEXT REFERENCES users(id),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  reconciled_at TEXT
);

CREATE TABLE IF NOT EXISTS stock_count_lines (
  id TEXT PRIMARY KEY NOT NULL,
  stock_count_id TEXT NOT NULL REFERENCES stock_counts(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  system_qty_base_units INTEGER NOT NULL,
  counted_qty_base_units INTEGER NOT NULL,
  variance_qty_base_units INTEGER NOT NULL CHECK (variance_qty_base_units = counted_qty_base_units - system_qty_base_units),
  variance_cost_piasters INTEGER NOT NULL
);

-- ============================================================
-- E.3 Accounting Tables (pre-shift tables)
-- ============================================================

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  system_role TEXT UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS accounting_periods (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  year INTEGER NOT NULL CHECK (year >= 2020),
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at TEXT,
  closed_by TEXT REFERENCES users(id),
  UNIQUE (branch_id, year, month)
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  period_id TEXT NOT NULL REFERENCES accounting_periods(id),
  entry_number TEXT NOT NULL UNIQUE,
  entry_date TEXT NOT NULL,
  description TEXT NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  reversal_of_entry_id TEXT REFERENCES journal_entries(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS journal_lines (
  id TEXT PRIMARY KEY NOT NULL,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  subledger_entity_type TEXT CHECK (subledger_entity_type IN ('supplier', 'customer', 'courier', 'employee', 'bank', 'tax_authority')),
  subledger_entity_id TEXT,
  debit_piasters INTEGER NOT NULL DEFAULT 0 CHECK (debit_piasters >= 0),
  credit_piasters INTEGER NOT NULL DEFAULT 0 CHECK (credit_piasters >= 0),
  memo TEXT,
  CHECK (NOT (debit_piasters > 0 AND credit_piasters > 0)),
  CHECK (debit_piasters > 0 OR credit_piasters > 0)
);

CREATE TABLE IF NOT EXISTS expense_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS opening_balances (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  contra_equity_account_id TEXT NOT NULL REFERENCES accounts(id),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters <> 0),
  as_of_date TEXT NOT NULL,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

-- ============================================================
-- E.4 POS / KDS Shifts + Dependent Core/Accounting Tables
-- ============================================================

CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  cashier_user_id TEXT NOT NULL REFERENCES users(id),
  handover_group_id TEXT,
  tax_policy_id TEXT NOT NULL REFERENCES branch_tax_policies(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending_manager_approval', 'closed')),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  opening_float_piasters INTEGER NOT NULL DEFAULT 0 CHECK (opening_float_piasters >= 0),
  counted_denominations_json TEXT,
  counted_cash_piasters INTEGER,
  counted_card_piasters INTEGER,
  counted_wallet_piasters INTEGER,
  counted_instapay_piasters INTEGER,
  expected_cash_piasters INTEGER,
  expected_card_piasters INTEGER,
  expected_wallet_piasters INTEGER,
  expected_instapay_piasters INTEGER,
  variance_cash_piasters INTEGER,
  variance_card_piasters INTEGER,
  variance_wallet_piasters INTEGER,
  variance_instapay_piasters INTEGER,
  z_report_matched INTEGER NOT NULL DEFAULT 0 CHECK (z_report_matched IN (0, 1)),
  z_report_mismatch_piasters INTEGER NOT NULL DEFAULT 0,
  variance_pending_approval INTEGER NOT NULL DEFAULT 0 CHECK (variance_pending_approval IN (0, 1)),
  discrepancy_resolution TEXT CHECK (discrepancy_resolution IN ('auto_within_tolerance', 'write_off_to_shop', 'write_on_to_shop', 'charge_to_cashier', 'recount_requested')),
  approver_user_id TEXT REFERENCES users(id),
  approval_requested_at TEXT,
  closed_by_user_id TEXT REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS event_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  shift_id TEXT REFERENCES shifts(id),
  sequence_num INTEGER NOT NULL CHECK (sequence_num >= 1),
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'dead_letter', 'escalated')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  retry_after TEXT,
  created_at TEXT NOT NULL,
  processed_at TEXT,
  error TEXT,
  UNIQUE (aggregate_id, sequence_num)
);

CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  category_id TEXT NOT NULL REFERENCES expense_categories(id),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  paid_from_account_role TEXT NOT NULL CHECK (paid_from_account_role IN ('cash_drawer', 'main_safe', 'instapay', 'mobile_wallet', 'bank_card_pos')),
  approved_by_user_id TEXT REFERENCES users(id),
  notes TEXT,
  journal_entry_id TEXT REFERENCES journal_entries(id),
  accounting_status TEXT NOT NULL DEFAULT 'pending' CHECK (accounting_status IN ('pending', 'posted', 'failed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shift_events (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  event_type TEXT NOT NULL CHECK (event_type IN ('open', 'handover', 'deposit', 'drawer_topup', 'tip_payout', 'close', 'reopen')),
  amount_piasters INTEGER NOT NULL DEFAULT 0,
  to_user_id TEXT REFERENCES users(id),
  to_account_role TEXT,
  device_report_ref TEXT,
  notes TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shift_deposits (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  to_account_role TEXT NOT NULL CHECK (to_account_role IN ('main_safe', 'bank_card_pos')),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  journal_entry_id TEXT,
  reversal_entry_id TEXT,
  accounting_status TEXT NOT NULL DEFAULT 'pending' CHECK (accounting_status IN ('pending', 'posted', 'failed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tip_payouts (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  paid_from_account_role TEXT NOT NULL CHECK (paid_from_account_role IN ('cash_drawer', 'main_safe')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'wallet', 'instapay')),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  recipient_notes TEXT,
  approved_by_user_id TEXT NOT NULL REFERENCES users(id),
  journal_entry_id TEXT,
  accounting_status TEXT NOT NULL DEFAULT 'pending' CHECK (accounting_status IN ('pending', 'posted', 'failed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cash_drawer_denominations (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  denomination_piasters INTEGER NOT NULL CHECK (denomination_piasters > 0),
  count INTEGER NOT NULL CHECK (count >= 0),
  movement TEXT NOT NULL CHECK (movement IN ('in', 'out')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS device_z_reports (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  report_date TEXT NOT NULL,
  total_card_piasters INTEGER NOT NULL DEFAULT 0 CHECK (total_card_piasters >= 0),
  total_wallet_piasters INTEGER NOT NULL DEFAULT 0 CHECK (total_wallet_piasters >= 0),
  total_instapay_piasters INTEGER NOT NULL DEFAULT 0 CHECK (total_instapay_piasters >= 0),
  reference TEXT NOT NULL,
  correction_reason TEXT,
  corrected_by_user_id TEXT REFERENCES users(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (device_id, reference),
  UNIQUE (device_id, shift_id)
);

CREATE TABLE IF NOT EXISTS dining_tables (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  table_code TEXT NOT NULL,
  section_name TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity >= 1),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'occupied')),
  current_order_id TEXT,
  UNIQUE (branch_id, table_code)
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  phone_search_hmac TEXT NOT NULL UNIQUE,
  phone_display TEXT NOT NULL,
  phone_last4 TEXT NOT NULL,
  address TEXT,
  tax_id TEXT,
  national_id_encrypted TEXT,
  email TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  closed_in_shift_id TEXT REFERENCES shifts(id),
  tax_policy_id TEXT NOT NULL REFERENCES branch_tax_policies(id),
  order_number TEXT NOT NULL UNIQUE,
  parent_order_id TEXT REFERENCES orders(id),
  split_group_id TEXT,
  split_kind TEXT CHECK (split_kind IN ('equal', 'custom')),
  merge_group_id TEXT,
  merged_into_order_id TEXT REFERENCES orders(id),
  order_type TEXT NOT NULL CHECK (order_type IN ('dine_in', 'takeaway', 'delivery', 'aggregator')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'on_hold', 'partially_paid', 'split_parent', 'merged', 'out_with_courier', 'completed', 'voided_before_prep', 'voided_after_prep', 'refunded')),
  table_id TEXT REFERENCES dining_tables(id),
  customer_id TEXT REFERENCES customers(id),
  customer_name TEXT,
  customer_phone TEXT,
  delivery_address TEXT,
  delivery_fee_piasters INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_piasters >= 0),
  delivery_status TEXT CHECK (delivery_status IN ('preparing', 'ready', 'out_for_delivery', 'delivered', 'returned', 'rejected')),
  courier_user_id TEXT REFERENCES users(id),
  delivery_paid_by TEXT,
  delivery_paid_at TEXT,
  aggregator_name TEXT,
  subtotal_piasters INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_piasters >= 0),
  discount_piasters INTEGER NOT NULL DEFAULT 0 CHECK (discount_piasters >= 0),
  discount_type TEXT CHECK (discount_type IN ('percent', 'amount')),
  discount_reason TEXT,
  discount_approved_by TEXT REFERENCES users(id),
  service_charge_piasters INTEGER NOT NULL DEFAULT 0 CHECK (service_charge_piasters >= 0),
  tax_piasters INTEGER NOT NULL DEFAULT 0 CHECK (tax_piasters >= 0),
  total_piasters INTEGER NOT NULL DEFAULT 0 CHECK (total_piasters >= 0),
  rounding_piasters INTEGER NOT NULL DEFAULT 0,
  tip_piasters INTEGER NOT NULL DEFAULT 0 CHECK (tip_piasters >= 0),
  paid_piasters INTEGER NOT NULL DEFAULT 0 CHECK (paid_piasters >= 0),
  amount_due_piasters INTEGER NOT NULL DEFAULT 0 CHECK (amount_due_piasters >= 0),
  calculated_food_cost_piasters INTEGER NOT NULL DEFAULT 0 CHECK (calculated_food_cost_piasters >= 0),
  tax_sync_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (tax_sync_status IN ('not_applicable', 'pending_submission', 'submitted', 'failed')),
  voided_at TEXT,
  voided_by_user_id TEXT REFERENCES users(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  variant_id TEXT REFERENCES item_variants(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_piasters INTEGER NOT NULL CHECK (unit_price_piasters >= 0),
  modifiers_total_piasters INTEGER NOT NULL DEFAULT 0 CHECK (modifiers_total_piasters >= 0),
  line_total_piasters INTEGER NOT NULL CHECK (line_total_piasters >= 0),
  vat_applicable INTEGER NOT NULL DEFAULT 1 CHECK (vat_applicable IN (0, 1)),
  tax_rate_bps INTEGER NOT NULL DEFAULT 1400 CHECK (tax_rate_bps >= 0),
  tax_policy_id TEXT NOT NULL REFERENCES branch_tax_policies(id),
  line_tax_piasters INTEGER NOT NULL DEFAULT 0 CHECK (line_tax_piasters >= 0),
  line_service_piasters INTEGER NOT NULL DEFAULT 0 CHECK (line_service_piasters >= 0),
  line_food_cost_milli_piasters INTEGER NOT NULL DEFAULT 0 CHECK (line_food_cost_milli_piasters >= 0),
  notes TEXT,
  round_number INTEGER NOT NULL DEFAULT 1 CHECK (round_number >= 1),
  sent_to_prep INTEGER NOT NULL DEFAULT 0 CHECK (sent_to_prep IN (0, 1)),
  split_allocation_piasters INTEGER,
  paid_by_payment_id TEXT,
  voided_at TEXT,
  void_reason TEXT,
  voided_by TEXT REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS order_item_modifiers (
  id TEXT PRIMARY KEY NOT NULL,
  order_item_id TEXT NOT NULL REFERENCES order_items(id),
  modifier_id TEXT NOT NULL REFERENCES modifiers(id),
  price_piasters INTEGER NOT NULL DEFAULT 0 CHECK (price_piasters >= 0)
);

CREATE TABLE IF NOT EXISTS order_payments (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id),
  covers_order_id TEXT REFERENCES orders(id),
  split_group_id TEXT,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  original_shift_id TEXT REFERENCES shifts(id),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'wallet', 'instapay', 'cod', 'aggregator_app')),
  payment_kind TEXT NOT NULL DEFAULT 'sale' CHECK (payment_kind IN ('sale', 'tip', 'refund')),
  aggregator_name TEXT,
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  cash_tendered_piasters INTEGER,
  change_piasters INTEGER DEFAULT 0 CHECK (change_piasters >= 0),
  reference_number TEXT,
  cod_collected_at TEXT,
  settlement_status TEXT NOT NULL DEFAULT 'pending' CHECK (settlement_status IN ('pending', 'settled', 'failed')),
  reversal_of_payment_id TEXT REFERENCES order_payments(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  CHECK (payment_kind <> 'refund' OR reversal_of_payment_id IS NOT NULL),
  CHECK (payment_method <> 'cod' OR settlement_status <> 'settled' OR cod_collected_at IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS order_voids (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_item_id TEXT REFERENCES order_items(id),
  void_type TEXT NOT NULL CHECK (void_type IN ('item', 'order_before_prep', 'order_after_prep', 'refund', 'courier_shortage')),
  void_stage TEXT NOT NULL CHECK (void_stage IN ('before_prep', 'after_prep', 'served')),
  restock INTEGER CHECK (restock IN (0, 1)),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters >= 0),
  reason TEXT NOT NULL,
  notes TEXT,
  performed_by_user_id TEXT NOT NULL REFERENCES users(id),
  approved_by_user_id TEXT REFERENCES users(id),
  reversal_payment_id TEXT REFERENCES order_payments(id),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  CHECK (void_type <> 'refund' OR restock IS NOT NULL),
  CHECK ((void_stage = 'before_prep' AND void_type IN ('item', 'order_before_prep')) OR approved_by_user_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS driver_custody (
  id TEXT PRIMARY KEY NOT NULL,
  courier_user_id TEXT NOT NULL REFERENCES users(id),
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  assigned_at TEXT NOT NULL,
  collected_at TEXT,
  handed_over_at TEXT,
  handover_shift_id TEXT REFERENCES shifts(id)
);

CREATE TABLE IF NOT EXISTS courier_settlements (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  courier_user_id TEXT NOT NULL REFERENCES users(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  payment_id TEXT NOT NULL UNIQUE REFERENCES order_payments(id),
  payment_method_snapshot TEXT NOT NULL CHECK (payment_method_snapshot = 'cod'),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  journal_entry_id TEXT,
  accounting_status TEXT NOT NULL DEFAULT 'pending' CHECK (accounting_status IN ('pending', 'posted', 'failed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  settled_by TEXT NOT NULL REFERENCES users(id),
  settled_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS courier_shortages (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  courier_user_id TEXT NOT NULL REFERENCES users(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  approved_by_user_id TEXT NOT NULL REFERENCES users(id),
  settled_at TEXT,
  settlement_payment_id TEXT REFERENCES order_payments(id),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS aggregator_settlements (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  aggregator_name TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  gross_piasters INTEGER NOT NULL CHECK (gross_piasters >= 0),
  commission_piasters INTEGER NOT NULL DEFAULT 0 CHECK (commission_piasters >= 0),
  platform_fee_piasters INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee_piasters >= 0),
  net_piasters INTEGER NOT NULL CHECK (net_piasters = gross_piasters - commission_piasters - platform_fee_piasters),
  reference TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'matched', 'disputed')),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kds_tickets (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_number TEXT NOT NULL,
  round_number INTEGER NOT NULL DEFAULT 1,
  order_type TEXT NOT NULL,
  table_code TEXT,
  station TEXT NOT NULL CHECK (station IN ('bar', 'kitchen')),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'preparing', 'ready', 'served', 'voided', 'superseded')),
  created_at TEXT NOT NULL,
  started_at TEXT,
  ready_at TEXT,
  UNIQUE (order_id, round_number, station)
);

CREATE TABLE IF NOT EXISTS kds_ticket_items (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES kds_tickets(id),
  order_item_id TEXT NOT NULL REFERENCES order_items(id),
  station TEXT NOT NULL CHECK (station IN ('bar', 'kitchen')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'firing', 'ready', 'served', 'voided')),
  fired_at TEXT NOT NULL,
  ready_at TEXT,
  UNIQUE (ticket_id, order_item_id)
);

CREATE TABLE IF NOT EXISTS print_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT REFERENCES orders(id),
  ticket_id TEXT REFERENCES kds_tickets(id),
  round_number INTEGER NOT NULL DEFAULT 1,
  printer_name TEXT NOT NULL,
  document_type TEXT NOT NULL CHECK (document_type IN ('receipt', 'prep_ticket', 'reprint', 'z_report')),
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'printing', 'printed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  error TEXT,
  source_print_job_id TEXT REFERENCES print_jobs(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT REFERENCES users(id),
  printing_started_at TEXT,
  printed_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (order_id, document_type, round_number),
  CHECK (order_id IS NOT NULL OR ticket_id IS NOT NULL)
);
`;

/**
 * All 16 mandatory SQLite Triggers from Appendix E.6.
 */
export const TRIGGERS_DDL_SQL = `
CREATE TRIGGER IF NOT EXISTS trg_tax_policy_no_update
BEFORE UPDATE ON branch_tax_policies
BEGIN SELECT RAISE(ABORT, 'branch_tax_policies is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_tax_policy_no_delete
BEFORE DELETE ON branch_tax_policies
BEGIN SELECT RAISE(ABORT, 'branch_tax_policies is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_update
BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_delete
BEFORE DELETE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_journal_entries_no_update
BEFORE UPDATE ON journal_entries
BEGIN SELECT RAISE(ABORT, 'journal_entries is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_journal_entries_no_delete
BEFORE DELETE ON journal_entries
BEGIN SELECT RAISE(ABORT, 'journal_entries is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_journal_lines_no_update
BEFORE UPDATE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'journal_lines is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_journal_lines_no_delete
BEFORE DELETE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'journal_lines is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_journal_entries_closed_period
BEFORE INSERT ON journal_entries
WHEN (SELECT status FROM accounting_periods WHERE id = NEW.period_id) = 'closed'
BEGIN SELECT RAISE(ABORT, 'cannot post journal entry to a closed accounting period'); END;

CREATE TRIGGER IF NOT EXISTS trg_payment_method_immutable
BEFORE UPDATE OF payment_method ON order_payments
WHEN OLD.payment_method <> NEW.payment_method
BEGIN SELECT RAISE(ABORT, 'payment_method is immutable'); END;

CREATE TRIGGER IF NOT EXISTS trg_manual_86_requires_approval_insert
BEFORE INSERT ON item_availability
WHEN NEW.reason = 'manual_86'
 AND (NEW.approved_by_user_id IS NULL
      OR (SELECT r.code FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = NEW.approved_by_user_id) NOT IN ('owner', 'manager'))
BEGIN SELECT RAISE(ABORT, 'manual_86 requires manager or owner approval'); END;

CREATE TRIGGER IF NOT EXISTS trg_manual_86_requires_approval_update
BEFORE UPDATE OF reason, approved_by_user_id ON item_availability
WHEN NEW.reason = 'manual_86'
 AND (NEW.approved_by_user_id IS NULL
      OR (SELECT r.code FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = NEW.approved_by_user_id) NOT IN ('owner', 'manager'))
BEGIN SELECT RAISE(ABORT, 'manual_86 requires manager or owner approval'); END;

CREATE TRIGGER IF NOT EXISTS trg_settle_only_cod
BEFORE INSERT ON courier_settlements
WHEN (SELECT payment_method FROM order_payments WHERE id = NEW.payment_id) <> 'cod'
BEGIN SELECT RAISE(ABORT, 'courier_settlements accepts COD only'); END;

CREATE TRIGGER IF NOT EXISTS trg_refund_same_payment_method
BEFORE INSERT ON order_payments
WHEN NEW.payment_kind = 'refund'
 AND NEW.payment_method <> (SELECT payment_method FROM order_payments WHERE id = NEW.reversal_of_payment_id)
BEGIN SELECT RAISE(ABORT, 'refund payment_method must match original payment_method'); END;
`;

/**
 * Mandatory SQL Seeds from Appendix E.5 (7 roles, 66 permissions, role_permissions,
 * default organization/branch/tax_policy, default server device & owner user, 35 accounts).
 */
export const SEEDS_SQL = `
INSERT OR IGNORE INTO roles (id, code, name, max_order_discount_bps) VALUES
  ('role_owner',      'owner',      'مالك المنشأة',       10000),
  ('role_manager',    'manager',    'مدير الفرع',         10000),
  ('role_cashier',    'cashier',    'كاشير نقطة البيع',     500),
  ('role_barista',    'barista',    'باريستا / شيف مطبخ',    0),
  ('role_courier',    'courier',    'طيار توصيل دليفري',     0),
  ('role_accountant', 'accountant', 'محاسب مالي',            0),
  ('role_ai_agent',   'ai_agent',   'وكيل ذكاء اصطناعي',     0);

INSERT OR IGNORE INTO permissions (code, module, description) VALUES
  ('system.ping.exec',            'core',       'تشغيل أمر فحص النظام'),
  ('core.org.manage',             'core',       'إدارة بيانات المنشأة'),
  ('core.branch.manage',          'core',       'إدارة الفروع'),
  ('core.tax.manage',             'core',       'إضافة سياسة ضريبية جديدة للفرع'),
  ('core.device.manage',          'core',       'تسجيل وإدارة الأجهزة'),
  ('core.user.manage',            'core',       'إدارة المستخدمين وأكواد الـ PIN'),
  ('core.auth.login',             'core',       'التحقق من الـ PIN وتسجيل الدخول'),
  ('core.rbac.override',          'core',       'تفويض المدير للعمليات المقيدة وفك القفل'),
  ('core.module.manage',          'core',       'تفعيل وتعطيل الإضافات'),
  ('core.audit.read',             'core',       'استعراض سجل التدقيق'),
  ('core.outbox.manage',          'core',       'إعادة تشغيل أحداث الـ dead_letter'),
  ('core.mcp.manage',             'core',       'إصدار وإلغاء توكنات الـ MCP'),
  ('core.backup.manage',          'core',       'تشغيل النسخ الاحتياطي الدوري واليومي والشهري'),
  ('core.backup.read',            'core',       'التحقق من سلامة النسخ الاحتياطية'),
  ('core.backup.restore',         'core',       'استرجاع قاعدة البيانات من نسخة احتياطية'),
  ('inventory.supplier.manage',   'inventory',  'إضافة وتعديل الموردين'),
  ('inventory.item.manage',       'inventory',  'إضافة وتعديل الخامات والأصناف ومجموعات الإضافات'),
  ('inventory.recipe.manage',     'inventory',  'تحديد وتعديل مقادير الأصناف'),
  ('inventory.stock.manage',      'inventory',  'إدخال الأرصدة الافتتاحية للمخزون'),
  ('inventory.purchase.record',   'inventory',  'تسجيل فواتير المشتريات'),
  ('inventory.purchase.reverse',  'inventory',  'عكس فاتورة مشتريات'),
  ('inventory.purchase.settle',   'inventory',  'سداد فواتير الموردين'),
  ('inventory.waste.record',      'inventory',  'تسجيل الهالك والتالف المخزني'),
  ('inventory.stock.reconcile',   'inventory',  'اعتماد الجرد الفعلي وتسوية الفروق'),
  ('inventory.availability.set',  'inventory',  'حجب وفك حجب الأصناف 86'),
  ('inventory.stock.read',        'inventory',  'استعراض أرصدة المخزون والكميات المتاحة للبيع'),
  ('accounting.journal.post',     'accounting', 'ترحيل قيود اليومية'),
  ('accounting.expense.manage',   'accounting', 'إدارة فئات المصروفات'),
  ('accounting.expense.record',   'accounting', 'تسجيل مصروف يومي'),
  ('accounting.safe.transfer',    'accounting', 'التحويل بين الخزن والبنوك'),
  ('accounting.period.manage',    'accounting', 'إدخال الأرصدة الافتتاحية المالية'),
  ('accounting.period.close',     'accounting', 'إقفال الفترة المحاسبية الشهرية'),
  ('accounting.reports.read',     'accounting', 'قراءة التقارير المالية والضريبية ومطابقة الـ Outbox'),
  ('accounting.reports.export',   'accounting', 'تصدير التقارير اليومية والشهرية CSV/XLSX'),
  ('pos.shift.open',              'pos',        'فتح وردية كاشير'),
  ('pos.shift.handover',          'pos',        'تسليم الوردية بالعد الأعمى'),
  ('pos.shift.deposit',           'pos',        'توريد نقدية من الدرج للخزنة'),
  ('pos.shift.reverse_deposit',   'pos',        'عكس توريد نقدية خاطئ'),
  ('pos.shift.tip_payout',        'pos',        'صرف الإكراميات للموظفين'),
  ('pos.zreport.record',          'pos',        'تسجيل تقرير ماكينة الدفع Z-Report'),
  ('pos.zreport.correct',         'pos',        'تصحيح تقرير Z-Report بموافقة مدير'),
  ('pos.shift.close',             'pos',        'التقفيل الأعمى للوردية'),
  ('pos.shift.close_exceptions',  'pos',        'إغلاق الوردية مع تصعيد أحداث مستعصية'),
  ('pos.shift.resolve_discrepancy','pos',       'اعتماد تسوية عجز أو زيادة الوردية'),
  ('pos.order.create',            'pos',        'فتح طلب صالة أو تيك أواي أو دليفري أو منصة'),
  ('pos.order.edit',              'pos',        'إضافة أصناف للطلب'),
  ('pos.order.fire',              'pos',        'إرسال الأصناف للتحضير في المطبخ/البار'),
  ('pos.order.refire',            'pos',        'إعادة إرسال تذكرة تحضير مفقودة بموافقة مدير'),
  ('pos.order.transfer_table',    'pos',        'نقل طلب بين ترابيزتين'),
  ('pos.order.merge_tables',      'pos',        'دمج ترابيزتين'),
  ('pos.order.split',             'pos',        'تقسيم الشيك'),
  ('pos.order.merge',             'pos',        'دمج طلبات مفتوحة'),
  ('pos.order.discount',          'pos',        'تطبيق خصم على الطلب'),
  ('pos.order.pay',               'pos',        'تحصيل وسداد الطلب'),
  ('pos.order.void_item',         'pos',        'إلغاء صنف من الطلب'),
  ('pos.order.void_order',        'pos',        'إلغاء طلب كامل'),
  ('pos.order.refund',            'pos',        'استرجاع فاتورة مسددة'),
  ('pos.delivery.assign',         'pos',        'تعيين طيار لطلب دليفري'),
  ('pos.delivery.settle',         'pos',        'تحصيل وتسوية عهدة الطيار'),
  ('pos.delivery.shortage',       'pos',        'تسجيل عجز طيار دليفري'),
  ('pos.aggregator.reconcile',    'pos',        'تسوية مستحقات وعمولات منصات التوصيل'),
  ('pos.order.read',              'pos',        'استعراض الطلبات وأثر الأصناف المحجوبة'),
  ('pos.print.reprint',           'pos',        'إعادة طباعة إيصال العميل أو Z-Report'),
  ('kds.ticket.read',             'kds',        'عرض تذاكر شاشة المطبخ والبار'),
  ('kds.ticket.update',           'kds',        'تحديث حالة تحضير الصنف في المطبخ/البار'),
  ('kds.ticket.recall',           'kds',        'استدعاء تذكرة تحضير على الشاشة');

INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
  SELECT 'role_owner', code FROM permissions;
INSERT OR IGNORE INTO role_permissions (role_id, permission_code)
  SELECT 'role_manager', code FROM permissions WHERE code NOT IN ('core.org.manage', 'core.backup.restore');
INSERT OR IGNORE INTO role_permissions (role_id, permission_code) VALUES
  ('role_cashier', 'system.ping.exec'),
  ('role_cashier', 'core.auth.login'),
  ('role_cashier', 'inventory.stock.read'),
  ('role_cashier', 'pos.shift.open'),
  ('role_cashier', 'pos.shift.handover'),
  ('role_cashier', 'pos.shift.deposit'),
  ('role_cashier', 'pos.zreport.record'),
  ('role_cashier', 'pos.shift.close'),
  ('role_cashier', 'pos.order.create'),
  ('role_cashier', 'pos.order.edit'),
  ('role_cashier', 'pos.order.fire'),
  ('role_cashier', 'pos.order.transfer_table'),
  ('role_cashier', 'pos.order.merge_tables'),
  ('role_cashier', 'pos.order.split'),
  ('role_cashier', 'pos.order.merge'),
  ('role_cashier', 'pos.order.discount'),
  ('role_cashier', 'pos.order.pay'),
  ('role_cashier', 'pos.order.void_item'),
  ('role_cashier', 'pos.order.void_order'),
  ('role_cashier', 'pos.delivery.assign'),
  ('role_cashier', 'pos.delivery.settle'),
  ('role_cashier', 'pos.order.read'),
  ('role_cashier', 'pos.print.reprint'),
  ('role_barista', 'system.ping.exec'),
  ('role_barista', 'core.auth.login'),
  ('role_barista', 'inventory.stock.read'),
  ('role_barista', 'inventory.waste.record'),
  ('role_barista', 'kds.ticket.read'),
  ('role_barista', 'kds.ticket.update'),
  ('role_barista', 'kds.ticket.recall'),
  ('role_courier', 'system.ping.exec'),
  ('role_courier', 'core.auth.login'),
  ('role_courier', 'pos.order.read'),
  ('role_accountant', 'system.ping.exec'),
  ('role_accountant', 'core.auth.login'),
  ('role_accountant', 'core.audit.read'),
  ('role_accountant', 'inventory.supplier.manage'),
  ('role_accountant', 'inventory.purchase.record'),
  ('role_accountant', 'inventory.purchase.settle'),
  ('role_accountant', 'inventory.stock.reconcile'),
  ('role_accountant', 'inventory.stock.read'),
  ('role_accountant', 'accounting.journal.post'),
  ('role_accountant', 'accounting.expense.manage'),
  ('role_accountant', 'accounting.expense.record'),
  ('role_accountant', 'accounting.safe.transfer'),
  ('role_accountant', 'accounting.period.manage'),
  ('role_accountant', 'accounting.period.close'),
  ('role_accountant', 'accounting.reports.read'),
  ('role_accountant', 'accounting.reports.export'),
  ('role_accountant', 'pos.aggregator.reconcile'),
  ('role_ai_agent', 'system.ping.exec'),
  ('role_ai_agent', 'core.audit.read'),
  ('role_ai_agent', 'core.backup.read'),
  ('role_ai_agent', 'inventory.stock.read'),
  ('role_ai_agent', 'accounting.reports.read'),
  ('role_ai_agent', 'pos.order.read'),
  ('role_ai_agent', 'kds.ticket.read');

INSERT OR IGNORE INTO organizations (id, name, default_currency, created_at) VALUES
  ('org_default', 'NexCore Default Organization', 'EGP', '2026-01-01T00:00:00Z');

INSERT OR IGNORE INTO branches (id, organization_id, code, name, is_active, is_local_server, shift_shortage_tolerance_piasters, cashier_max_shift_discount_piasters, drawer_expense_max_piasters, created_at) VALUES
  ('branch_br1', 'org_default', 'BR1', 'الفرع الرئيسي', 1, 1, 1000, 20000, 50000, '2026-01-01T00:00:00Z');

INSERT OR IGNORE INTO branch_tax_policies (id, branch_id, policy_version, tax_rate_bps, service_charge_bps, service_charge_scope, service_base_config, price_includes_tax, cash_rounding_step_piasters, effective_from, created_by, created_at) VALUES
  ('tax_policy_br1_v1', 'branch_br1', 1, 1400, 1200, 'dine_in', 'net_after_discount', 1, 5, '2026-01-01T00:00:00Z', 'SYSTEM_SEED', '2026-01-01T00:00:00Z');

INSERT OR IGNORE INTO devices (id, branch_id, code, name, device_type, device_token_hash, last_sequence_number, is_active, created_at) VALUES
  ('device_srv_br1', 'branch_br1', 'SRV-BR1', 'السيرفر المحلي للفرع الرئيسي', 'server', 'seeded_unprovisioned_device_token_hash', 0, 1, '2026-01-01T00:00:00Z');

INSERT OR IGNORE INTO users (id, organization_id, branch_id, name, email, password_hash, pin_code_hash, pin_failed_attempts, pin_locked_until, role_id, is_active, created_at) VALUES
  ('user_owner_default', 'org_default', 'branch_br1', 'مالك المنشأة الافتراضي', NULL, NULL, 'seeded_unprovisioned_pin_hash', 0, NULL, 'role_owner', 1, '2026-01-01T00:00:00Z');

INSERT OR IGNORE INTO accounts (id, code, name, account_type, system_role, is_active) VALUES
  ('acc_1010', '1010', 'درج الكاشير النقدي',                 'asset',     'cash_drawer',                  1),
  ('acc_1020', '1020', 'الخزنة الرئيسية للمحل',              'asset',     'main_safe',                    1),
  ('acc_1030', '1030', 'حساب ماكينات الفيزا البنكية POS',    'asset',     'bank_card_pos',                1),
  ('acc_1040', '1040', 'حساب المحافظ الإلكترونية',            'asset',     'mobile_wallet',                1),
  ('acc_1050', '1050', 'حساب تطبيق إنستاباي InstaPay',       'asset',     'instapay',                     1),
  ('acc_1110', '1110', 'عهدة طياري التوصيل (COD)',           'asset',     'driver_custody',               1),
  ('acc_1120', '1120', 'ذمم منصات التوصيل (طلبات/المنيوز)',   'asset',     'aggregator_receivable',        1),
  ('acc_1130', '1130', 'ذمم عجز الكاشير والطيارين على الموظفين','asset',   'employee_shortage_receivable', 1),
  ('acc_1140', '1140', 'ذمم العملاء',                        'asset',     'customer_receivable',          1),
  ('acc_1210', '1210', 'مخزون الخامات والأصناف الجاهزة',      'asset',     'inventory_asset',              1),
  ('acc_1310', '1310', 'ضريبة القيمة المضافة على المشتريات',  'asset',     'vat_input_receivable',         1),
  ('acc_2010', '2010', 'ذمم الموردين الدائنة',               'liability', 'supplier_payable',             1),
  ('acc_2020', '2020', 'ضريبة القيمة المضافة على المبيعات',   'liability', 'vat_output_payable',           1),
  ('acc_2030', '2030', 'أمانات إكراميات الموظفين (Tips)',     'liability', 'tips_payable',                 1),
  ('acc_2040', '2040', 'مصروفات مستحقة وأجور مستحقة',        'liability', 'accrued_liabilities',          1),
  ('acc_3010', '3010', 'رأس مال المالك والأرصدة الافتتاحية', 'equity',    'owner_capital',                1),
  ('acc_3020', '3020', 'المسحوبات الشخصية للمالك',           'equity',    'owner_drawings',               1),
  ('acc_3030', '3030', 'الأرباح المبقاة والمدورة',           'equity',    'retained_earnings',            1),
  ('acc_4010', '4010', 'إيراد مبيعات الصالة (Dine-in)',      'revenue',   'sales_revenue_dine_in',        1),
  ('acc_4020', '4020', 'إيراد مبيعات التيك أواي (Takeaway)', 'revenue',   'sales_revenue_takeaway',       1),
  ('acc_4030', '4030', 'إيراد مبيعات الدليفري المباشر',       'revenue',   'sales_revenue_delivery',       1),
  ('acc_4040', '4040', 'إيراد مبيعات منصات التوصيل',          'revenue',   'sales_revenue_aggregator',     1),
  ('acc_4050', '4050', 'إيراد خدمة الصالة (Service Charge)', 'revenue',   'service_charge_revenue',       1),
  ('acc_4060', '4060', 'إيراد رسوم التوصيل (Delivery Fee)',   'revenue',   'delivery_fee_revenue',         1),
  ('acc_5010', '5010', 'تكلفة البضاعة المباعة (Food Cost)',  'expense',   'cogs_food_cost',               1),
  ('acc_5020', '5020', 'مصروف الهالك والتالف والملغى تحضيره', 'expense',   'waste_expense',                1),
  ('acc_5030', '5030', 'تسويات فروق الجرد المخزني',           'expense',   'inventory_waste_adjustment',   1),
  ('acc_5040', '5040', 'الخصومات المسموح بها على المبيعات',  'expense',   'discounts_allowed',            1),
  ('acc_6010', '6010', 'المصروفات التشغيلية والعمومية للفرع', 'expense',   'operating_expense',            1),
  ('acc_6020', '6020', 'عمولات منصات التوصيل',               'expense',   'aggregator_commission_expense',1),
  ('acc_6030', '6030', 'عمولات ومصروفات ماكينات البنوك',      'expense',   'bank_fees_expense',            1),
  ('acc_6040', '6040', 'فروق تقريب الكسور النقدية',          'expense',   'rounding_gain_loss',           1),
  ('acc_6050', '6050', 'تسوية فروق الورديات العامة',         'expense',   'shift_over_short',             1),
  ('acc_6060', '6060', 'فروق عجز/زيادة النقدية بالدرج',       'expense',   'variance_cash',                1),
  ('acc_6070', '6070', 'فروق عجز/زيادة وسائل الدفع الإلكتروني','expense',  'variance_electronic',          1);

INSERT OR IGNORE INTO warehouses (id, branch_id, name, is_default_prep_warehouse, is_active, created_at) VALUES
  ('wh_br1_main', 'branch_br1', 'المخزن الرئيسي للفرع الرئيسي', 1, 1, '2026-01-01T00:00:00Z');

INSERT OR IGNORE INTO categories (id, name, sort_order) VALUES
  ('cat_default', 'عام', 0);
`;

export const MIGRATION_V2_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_idem ON audit_logs (action_name, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_event_outbox_status_seq ON event_outbox (status, sequence_num, created_at);
CREATE INDEX IF NOT EXISTS idx_users_role_id ON users (role_id);
CREATE INDEX IF NOT EXISTS idx_backups_log_branch_created ON backups_log (branch_id, created_at);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_hash ON mcp_tokens (token_hash);
CREATE INDEX IF NOT EXISTS idx_stock_movements_wh_item ON stock_movements (warehouse_id, item_id, created_at);
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_supplier_num ON purchase_invoices (supplier_id, invoice_number);
CREATE INDEX IF NOT EXISTS idx_item_availability_item_branch ON item_availability (item_id, branch_id);
`;

export const ROLLBACK_V2_INDEXES_SQL = `
DROP INDEX IF EXISTS idx_item_availability_item_branch;
DROP INDEX IF EXISTS idx_purchase_invoices_supplier_num;
DROP INDEX IF EXISTS idx_stock_movements_wh_item;
DROP INDEX IF EXISTS idx_mcp_tokens_hash;
DROP INDEX IF EXISTS idx_backups_log_branch_created;
DROP INDEX IF EXISTS idx_users_role_id;
DROP INDEX IF EXISTS idx_event_outbox_status_seq;
DROP INDEX IF EXISTS idx_audit_logs_action_idem;
`;

/**
 * Verifies that all 35 mandatory account system_role entries exist and are active.
 */
export function verifyBootGuard(db: DatabaseSync): void {
  const rows = db
    .prepare('SELECT system_role FROM accounts WHERE system_role IS NOT NULL AND is_active = 1')
    .all() as Array<{ system_role: string }>;
  const activeRoles = new Set(rows.map((r) => r.system_role));
  const missingRoles = REQUIRED_ACCOUNT_SYSTEM_ROLES.filter((role) => !activeRoles.has(role));
  if (missingRoles.length > 0) {
    throw new Error(
      `Boot guard failure: missing or inactive required account system_role(s): ${missingRoles.join(', ')}`,
    );
  }
}

function getSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
  return row ? row.user_version : 0;
}

/**
 * Applies the full 61-table schema, 16 triggers, mandatory seeds, v2 indexes, and boot guard idempotently.
 * Fresh installs (v0 -> v2) leave audit_logs empty; upgrades from rolled-back state (v1 -> v2) record db.migrate with duration_ms in audit_logs.
 */
export function applySchemaAndSeeds(db: DatabaseSync): { fromVersion: number; toVersion: number; durationMs: number } {
  const startMs = performance.now();
  const fromVersion = getSchemaVersion(db);
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(SCHEMA_DDL_SQL);
    db.exec(TRIGGERS_DDL_SQL);
    db.exec(SEEDS_SQL);
    db.exec(MIGRATION_V2_INDEXES_SQL);
    verifyBootGuard(db);
    db.exec('PRAGMA user_version = 2;');
    const durationMs = Math.max(0, Math.round(performance.now() - startMs));
    if (fromVersion === 1) {
      const timestamp = new Date().toISOString();
      db.prepare(
        `INSERT INTO audit_logs (
          id, timestamp, actor_type, actor_id, device_id,
          action_name, entity_type, entity_id,
          before_json, after_json, reason, idempotency_key, deduplicated_of_audit_id
        ) VALUES (?, ?, 'system', NULL, NULL, 'db.migrate', 'schema', 'v2', ?, ?, 'Phase 1 forward migration', ?, NULL)`,
      ).run(
        `aud_${crypto.randomUUID()}`,
        timestamp,
        JSON.stringify({ user_version: fromVersion }),
        JSON.stringify({ from_version: fromVersion, to_version: 2, duration_ms: durationMs }),
        `db_migrate_v2_${crypto.randomUUID()}`,
      );
    }
    db.exec('COMMIT;');
    return { fromVersion, toVersion: 2, durationMs };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

/**
 * Rolls back Phase 1 v2 migration back to v1 and records the rollback duration in audit_logs.
 */
export function rollbackSchema(db: DatabaseSync): { fromVersion: number; toVersion: number; durationMs: number } {
  const startMs = performance.now();
  const fromVersion = getSchemaVersion(db);
  if (fromVersion < 2) {
    return { fromVersion, toVersion: fromVersion, durationMs: 0 };
  }
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(ROLLBACK_V2_INDEXES_SQL);
    db.exec('PRAGMA user_version = 1;');
    const durationMs = Math.max(0, Math.round(performance.now() - startMs));
    const timestamp = new Date().toISOString();
    db.prepare(
      `INSERT INTO audit_logs (
        id, timestamp, actor_type, actor_id, device_id,
        action_name, entity_type, entity_id,
        before_json, after_json, reason, idempotency_key, deduplicated_of_audit_id
      ) VALUES (?, ?, 'system', NULL, NULL, 'db.rollback', 'schema', 'v1', ?, ?, 'Phase 1 schema rollback', ?, NULL)`,
    ).run(
      `aud_${crypto.randomUUID()}`,
      timestamp,
      JSON.stringify({ user_version: fromVersion }),
      JSON.stringify({ from_version: fromVersion, to_version: 1, duration_ms: durationMs }),
      `db_rollback_v1_${crypto.randomUUID()}`,
    );
    db.exec('COMMIT;');
    return { fromVersion, toVersion: 1, durationMs };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

/**
 * Drops all tables and triggers completely for isolated test teardown.
 */
export function dropAllSchemaObjects(db: DatabaseSync): void {
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const trigger of ALL_TRIGGER_NAMES) {
      db.exec(`DROP TRIGGER IF EXISTS ${trigger};`);
    }
    const v27Tables = [
      'custody_transactions',
      'custody_revenue_sources',
      'custody_wallets',
      'fixed_assets',
      'supplier_bill_payment_allocations',
      'supplier_bill_lines',
      'supplier_bills',
      'backoffice_expenses',
    ];
    for (const table of v27Tables) {
      db.exec(`DROP TABLE IF EXISTS ${table};`);
    }
    const v26Tables = [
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
    ];
    for (const table of v26Tables) {
      db.exec(`DROP TABLE IF EXISTS ${table};`);
    }
    for (const table of ALL_TABLE_NAMES_DROP_ORDER) {
      db.exec(`DROP TABLE IF EXISTS ${table};`);
    }
    db.exec('PRAGMA user_version = 0;');
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}
