# Design: Phase 13-Core (`v2.6` Additive Schema, ERPNext Parity & Clean Module Boundaries)

## 1. Forward-Only Additive Migration Strategy (`packages/database/src/migrations-v26.ts`)
- **`packages/database/src/ddl.ts` (v0→v2) remains 100% immutable** so `P0-T01` (`61` tables, `16` triggers, `35` accounts, `7` roles, `66` permissions) and `P1-T04` (`v0→v2→v1→v2`) remain untouched.
- **`applyV26CoreMigrations(db)` (`user_version = 3`)** runs idempotently inside a single `BEGIN IMMEDIATE` transaction (never altering or dropping any of the 16 triggers):
  1. **Additive columns (checked via `PRAGMA table_info(...)` before `ALTER TABLE`):**
     - `accounts`: `parent_account_id TEXT REFERENCES accounts(id)`, `is_group INTEGER NOT NULL DEFAULT 0 CHECK (is_group IN (0, 1))`
     - `journal_lines`: `cost_center_id TEXT`
     - `purchase_invoices`: `docstatus INTEGER NOT NULL DEFAULT 1 CHECK (docstatus IN (0, 1, 2))`, `amended_from TEXT`, `reversal_journal_entry_id TEXT`, `cancel_reason TEXT`, `cancelled_by TEXT`, `cancelled_at TEXT`, `cost_center_id TEXT`
     - `expenses`: `docstatus INTEGER NOT NULL DEFAULT 1 CHECK (docstatus IN (0, 1, 2))`, `amended_from TEXT`, `reversal_journal_entry_id TEXT`, `cancel_reason TEXT`, `cancelled_by TEXT`, `cancelled_at TEXT`, `cost_center_id TEXT`
     - `stock_counts`: `docstatus INTEGER NOT NULL DEFAULT 1 CHECK (docstatus IN (0, 1, 2))`, `amended_from TEXT`, `reversal_journal_entry_id TEXT`, `cancel_reason TEXT`, `cancelled_by TEXT`, `cancelled_at TEXT`, `cost_center_id TEXT`
     - `accounting_periods`: `fiscal_year_id TEXT`, `reopened_at TEXT`, `reopened_by TEXT`, `reopen_reason TEXT`
  2. **New Additive Tables (9 SQL tables):**
     - `user_delegated_permissions` — Owner-managed per-user capability grants (`erp.document.cancel`, `erp.document.amend`, `erp.credit.sale`, `erp.payment.entry`, `erp.coa.manage`, `erp.fiscal.manage`, `erp.period.reopen`, plus any base permission code).
     - `cost_centers` — Tree-capable branch cost centers (`id`, `branch_id`, `code`, `name`, `parent_cost_center_id`, `is_group`, `is_default`, `is_active`, `created_at`). Seeds one default active cost center (`cc_<branch_id>`) per existing branch.
     - `journal_vouchers` — Document-lifecycle wrapper for manual journals (`id`, `voucher_number`, `branch_id`, `entry_date`, `description`, `cost_center_id`, `lines_json`, `docstatus`, `amended_from`, `posted_journal_entry_id`, `reversal_journal_entry_id`, `cancel_reason`, `cancelled_by`, `cancelled_at`, `idempotency_key`, `created_by`, `created_at`, `submitted_at`). Keeps `journal_entries` 100% append-only (`trg_journal_entries_no_update` untouched).
     - `payment_entries` — ERPNext-aligned AR/AP Payment Entry header (`id`, `voucher_number`, `branch_id`, `payment_type` `'receive' | 'pay'`, `party_type` `'customer' | 'supplier'`, `party_id`, `payment_account_role`, `cost_center_id`, `posting_date`, `paid_amount_piasters`, `allocated_amount_piasters`, `unallocated_amount_piasters`, `docstatus`, `amended_from`, `journal_entry_id`, `reversal_journal_entry_id`, `notes`, `cancel_reason`, `cancelled_by`, `cancelled_at`, `idempotency_key`, `created_by`, `created_at`, `submitted_at`).
     - `payment_entry_references` — Invoice allocations (`id`, `payment_entry_id`, `reference_type` `'purchase_invoice' | 'sales_order'`, `reference_id`, `allocated_piasters`, `created_at`).
     - `stock_transfers` — Official SQL header replacing `settings` JSON (`id`, `transfer_number`, `from_warehouse_id`, `from_branch_id`, `to_warehouse_id`, `to_branch_id`, `status` `'draft' | 'in_transit' | 'received' | 'received_with_variance' | 'cancelled'`, `docstatus`, `amended_from`, `shortage_cost_center_id`, `notes`, `receive_notes`, `cancel_reason`, `dispatched_by`, `dispatched_at`, `received_by`, `received_at`, `cancelled_by`, `cancelled_at`, `dispatch_journal_entry_id`, `receive_journal_entry_id`, `shortage_journal_entry_id`, `cancel_journal_entry_id`, `idempotency_key`, `created_at`).
     - `stock_transfer_lines` — Official SQL transfer lines (`id`, `transfer_id`, `item_id`, `dispatched_quantity_base_units`, `received_quantity_base_units`, `shortage_quantity_base_units`, `unit_cost_milli_piasters`, `dispatched_cost_piasters`, `received_cost_piasters`).
     - `warehouse_item_costs` — Per-warehouse moving-average valuation ledger projection (`warehouse_id`, `item_id`, `qty_base_units`, `avg_cost_milli_piasters`, `cost_remainder_milli_piasters`, `total_valuation_piasters`, `updated_at`, `PRIMARY KEY (warehouse_id, item_id)`). Backfilled deterministically from `stock_movements` on migration.
     - `fiscal_years` — Non-overlapping fiscal year master (`id`, `name`, `year_start_date`, `year_end_date`, `is_short_year`, `status` `'open' | 'closed'`, `is_default`, `created_at`).
     - `period_closing_vouchers` — Formal ERPNext-aligned closing voucher (`id`, `voucher_number`, `branch_id`, `fiscal_year_id`, `period_start_date`, `period_end_date`, `closing_account_id`, `docstatus`, `amended_from`, `net_income_piasters`, `journal_entry_id`, `reversal_journal_entry_id`, `remarks`, `cancel_reason`, `cancelled_by`, `cancelled_at`, `idempotency_key`, `created_by`, `created_at`, `submitted_at`).
  3. **Additive COA Seeds (preserving all 35 original leaf accounts untouched):**
     - Group accounts (`is_group = 1`): `acc_grp_1000` (`1000` الأصول), `acc_grp_1001` (`1001` النقدية والبنوك), `acc_grp_1100` (`1100` الذمم والعهد), `acc_grp_1200` (`1200` المخزون والبضاعة بالطريق), `acc_grp_1300` (`1300` الأصول الضريبية), `acc_grp_2000` (`2000` الالتزامات), `acc_grp_3000` (`3000` حقوق الملكية), `acc_grp_4000` (`4000` الإيرادات), `acc_grp_5000` (`5000` التكاليف المباشرة والخصومات), `acc_grp_6000` (`6000` المصروفات التشغيلية والفروق).
     - Leaf account (`is_group = 0`): `acc_1220` (`1220` بضاعة بالطريق - تحويلات مخازن, `account_type = 'asset'`, `system_role = 'stock_in_transit'`, `parent_account_id = 'acc_grp_1200'`).
     - Link all 35 baseline leaf accounts' `parent_account_id` to their matching group account without modifying `code`, `account_type`, `system_role`, or `is_active`.
  4. **Legacy Data Migration:** Copy any existing `settings` rows matching `stock_transfer:*` into `stock_transfers` + `stock_transfer_lines` idempotently.

## 2. Exact ERPNext Mathematical & Accounting Invariants
1. **Per-Warehouse Moving Average (`modules/inventory/src/costing-engine.ts`):**
   - Maintained strictly per `(warehouse_id, item_id)` in `warehouse_item_costs`.
   - Inbound (`delta > 0`): if `prev_qty <= 0` then `avg = incoming_rate`; else `avg = Math.round((prev_qty * prev_avg + delta * incoming_rate) / (prev_qty + delta))`.
   - Outbound (`delta < 0`): at standard avg cost, `avg` stays unchanged; on explicit-rate outbound (e.g., purchase invoice cancellation at original unit cost), if `new_qty > 0`, `avg = Math.max(0, Math.round((prev_qty * prev_avg + delta * explicit_rate) / new_qty))`.
   - `items.avg_cost_milli_piasters` is updated as the positive-qty weighted average across warehouses for display/catalog compatibility.
2. **Stock Transfers & `1220 stock_in_transit`:**
   - Dispatch (same-branch OR cross-branch):
     - Deduct from source warehouse (`transfer_out`) at **source warehouse** `avg_cost_milli_piasters`.
     - Post GL (source branch): `DR 1220 stock_in_transit` = `dispatched_cost_piasters` / `CR 1210 inventory_asset` = `dispatched_cost_piasters`.
   - Confirm Receive:
     - Add `received_qty` to destination warehouse (`transfer_in`) at dispatched unit cost (`received_cost_piasters`).
     - Shortage cost: `shortage_cost = dispatched_cost_piasters - received_cost_piasters` (zero rounding leak!).
     - Same-branch GL: `DR 1210` (`received_cost`) + `DR 5030` (`shortage_cost` if `> 0`) / `CR 1220` (`dispatched_cost`).
     - Cross-branch GL: destination branch posts `DR 1210` (`received_cost`) + `DR 5030` (`shortage_cost` if `> 0`) / `CR 1220` (`dispatched_cost`) — company-wide `1220` nets to exact `0` while per-branch Stock-vs-GL for `1210` equals exact on-hand warehouse stock value (`0` variance)!
     - Cancel while `in_transit`: appends positive `transfer_in` reversal (`void_of_movement_id`) to source warehouse + posts reversal GL (`DR 1210 / CR 1220`, `reversal_of_entry_id`), zeroing `1220` cleanly.
3. **Immutable Reversals & Amendments:**
   - Cancelling any submitted document appends reversal `journal_entries`/`journal_lines` (`debit ↔ credit`, `reversal_of_entry_id`) and reversal `stock_movements` (`-quantity_delta`, `void_of_movement_id`), rebuilds per-warehouse cost projection, and sets `docstatus = 2`.
   - Amending a cancelled document (`docstatus = 2`) creates a new Draft (`docstatus = 0`) with `amended_from = original.id`.
4. **AR/AP Payment Allocations:**
   - `payment_entries` (`docstatus = 1`):
     - `pay` (Supplier): `DR 2010 supplier_payable` (subledger=supplier) / `CR paid_from_account_role`.
     - `receive` (Customer): `DR paid_to_account_role` / `CR 1140 customer_receivable` (subledger=customer).
   - Every `payment_entry_references` row validates: invoice belongs to `party_id`, invoice `docstatus = 1` (or unpaid credit order), `allocated_piasters <= invoice_outstanding`, and `SUM(allocated_piasters) <= paid_amount_piasters`.
   - Legacy `inventory.purchase.settleWithGl` remains backward-compatible and writes matching `payment_entries` + `payment_entry_references` when v2.6 schema is active so AP Aging & Party Statement stay unified (`0` variance vs GL `2010` and `1140`).
5. **Fiscal Years & Period Closing Voucher (`3030`) & Safe Reopen:**
   - `accounting.periodClosing.submit` validates: `closing_account_id` is non-group Equity/Liability (default `3030`), no earlier unclosed gaps / no later submitted closing voucher, `computeStockVsGlParity(branch).variance_piasters === 0`, zero unbalanced GL, closes all P&L accounts (`4xxx/5xxx/6xxx`) grouped by `(account_id, cost_center_id)` to `3030 retained_earnings`, and locks included monthly `accounting_periods`.
   - `accounting.period.reopen` requires `owner` role + direct `Owner PIN` re-verification + non-empty `reason`, refuses if any later closed period/PCV exists, posts reversal GL for any linked closing journal entry (`reversal_of_entry_id`), sets `accounting_periods.status = 'open'`, and records full `audit_logs` metadata.

## 3. Module Boundaries & Parity
- Zero circular dependencies (`@nexcore/database` -> `@nexcore/core` -> `@nexcore/accounting` / `@nexcore/inventory` / `@nexcore/pos` -> `@nexcore/plugin-harness` -> `@nexcore/web-shell`).
- All new capabilities are registered via `defineAction` and automatically exposed in Web Shell, CLI, and MCP (`pnpm lint:parity` & `pnpm lint:boundaries` exit `0`).
- Zero edits inside `packages/nexpilot/**` (`NexPilot` remains frozen).
