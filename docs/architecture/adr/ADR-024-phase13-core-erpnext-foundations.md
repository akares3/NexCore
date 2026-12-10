# ADR-024: Phase 13-Core — ERPNext-Aligned Accounting & Inventory Foundations (`v2.6` Additive Migrations)

- **Status:** Proposed for Independent Sign-Off (`phase-13-core`)
- **Date:** 2026-12-10
- **Scope:** `packages/database/src/migrations-v26.ts`, `packages/core/src/{define-action,actions/delegation-actions,cli}.ts`, `modules/accounting/src/**`, `modules/inventory/src/**`, `modules/pos/src/actions/order-actions.ts`, `packages/plugin-harness/src/plugins/nexreports-plugin.ts`, `apps/web-shell/{src,client/src,test}/**`, `e2e/golden-accounting-day.spec.ts`
- **Related:** [OWNER_VISION.md](../../../OWNER_VISION.md) · [ADR-017](./ADR-017-erpnext-inspired-erp-core-expansion.md) · [ADR-023](./ADR-023-phase12-surgical-hardening-ops-and-hybrid-nexpilot.md)

---

## Context

Following the sealed `phase-12-accepted` baseline (`61` baseline SQLite tables, `16` append-only/security triggers, `35` system-role GL accounts, `7` roles, `66` base permissions), NexCore requires core ERPNext-grade accounting and inventory primitives before field rollout, `NexCash` shadow-day migration, and `Phase 14` (`NexCore-Setup.exe`):

1. Hierarchical Chart of Accounts (`parent_account_id`, `is_group`) with strict group posting prevention and rolled-up balances.
2. Optional Cost Centers (`cost_centers`, `journal_lines.cost_center_id`) with zero-friction branch defaults for cashiers and subtree-aware P&L reporting.
3. Full ERPNext document lifecycle (`docstatus: 0 Draft | 1 Submitted | 2 Cancelled` + `amended_from`) with immutable ledger reversals across Purchase Invoices, Expenses, Stock Counts, Manual Journal Vouchers, and Stock Transfers.
4. Credit Sales (`1140`) & Credit Purchases (`2010`) with multi-invoice AR/AP Payment Allocations (`payment_entries`, `payment_entry_references`) reconciling to `0` piaster variance against GL `1140`/`2010`.
5. Official SQL `stock_transfers` + `1220 stock_in_transit` two-entry transit/shortage accounting + independent per-warehouse moving average valuation (`warehouse_item_costs`).
6. Non-overlapping `fiscal_years`, formal `period_closing_vouchers` closing P&L dimension-wise to `3030 retained_earnings`, and `Owner PIN`-gated safe period reopening.

All domain formulas were audited against `D:\Brave Downloads\Gits\erpnext` and written 100% clean-room in strict TypeScript using integer `piasters` and `milli-piasters`, while leaving `packages/nexpilot/**` completely frozen and keeping all 16 baseline SQLite triggers untouched.

---

## Decisions

### 1. Forward-Only Additive Schema (`v2.6` -> `PRAGMA user_version = 3`)
- `packages/database/src/ddl.ts` (v0→v2) remains untouched so `P0-T01` (`61` tables, `16` triggers, `35` accounts, `7` roles, `66` permissions) and `P1-T04` (`v0→v2→v1→v2`) remain 100% preserved.
- `applyV26CoreMigrations(db)` executes inside a SQLite `SAVEPOINT` and upgrades idempotently to `PRAGMA user_version = 3`:
  - Adds additive columns (checked via `PRAGMA table_info`) to `accounts` (`parent_account_id`, `is_group`), `journal_lines` (`cost_center_id`), `purchase_invoices`, `expenses`, `stock_counts` (`docstatus`, `amended_from`, `reversal_journal_entry_id`, `cancel_reason`, `cancelled_by`, `cancelled_at`, `cost_center_id`), and `accounting_periods` (`fiscal_year_id`, `reopened_at`, `reopened_by`, `reopen_reason`).
  - Creates 10 additive SQL tables: `user_delegated_permissions`, `cost_centers`, `journal_vouchers`, `payment_entries`, `payment_entry_references`, `stock_transfers`, `stock_transfer_lines`, `warehouse_item_costs`, `fiscal_years`, and `period_closing_vouchers`.
  - Seeds 10 COA group accounts (`acc_grp_1000`..`acc_grp_6000`), leaf transit account `acc_1220` (`1220`, `system_role = 'stock_in_transit'`), branch default cost centers (`cc_<branch_id>`), default calendar fiscal years (`fy_<YYYY>`), backfills `warehouse_item_costs` deterministically from `stock_movements`, and migrates legacy `settings` `stock_transfer:*` records into SQL tables idempotently.

### 2. Owner-First Delegatable Permissions (`user_delegated_permissions`)
- Sensitive Phase 13 capabilities (`erp.document.cancel`, `erp.document.amend`, `erp.credit.sale`, `erp.payment.entry`, `erp.coa.manage`, `erp.fiscal.manage`, `erp.period.reopen`) default strictly to active `owner` actors (`OWNER_OR_DELEGATION_REQUIRED` for un-delegated staff).
- The Owner can explicitly grant or revoke capabilities per active human user via `core.permission.grant`, `core.permission.revoke`, and `core.permission.listDelegated`.
- `role_ai_agent` is unconditionally blocked from receiving delegated write capabilities (`CANNOT_DELEGATE_TO_AI_AGENT`).

### 3. Hierarchical COA, Optional Cost Centers & Immutable Document Lifecycle
- `postBalancedJournalEntry` and `postBalancedInventoryJournalEntry` reject any GL line targeting an account where `is_group = 1` (`GROUP_ACCOUNT_POSTING_FORBIDDEN`) and auto-fill `journal_lines.cost_center_id` from the branch's default cost center when omitted.
- `accounting.account.tree` recursively rolls up leaf debits, credits, and net balances into parent group totals with exact `0` variance; `accounting.reports.pnl` filters by leaf or group `cost_center_id` subtrees.
- Instant Submit (`docstatus = 1`) remains default for daily operational speed, while `save_as_draft: true` (`docstatus = 0`) supports review before posting.
- Cancellation (`docstatus = 1 -> 2`) NEVER modifies or deletes `journal_entries`, `journal_lines`, or `stock_movements`; it appends exact balanced reversal GL entries (`reversal_of_entry_id`) and opposite stock movements (`void_of_movement_id`), enforces open accounting periods, blocks cancelling purchase invoices that have active payments, and allows amending (`docstatus = 2 -> new draft docstatus = 0` with `amended_from`). Manual journals use `journal_vouchers` so `journal_entries` stays strictly append-only under `trg_journal_entries_no_update`.

### 4. AR/AP Credit Sales, Payment Allocations & Zero-Variance Reconciliation
- `pos.order.payAndComplete` with `allow_credit_sale: true` requires `erp.credit.sale` authority and a registered `customer_id` (`CREDIT_SALE_REQUIRES_CUSTOMER`), posting `DR 1140 customer_receivable` with customer subledger tagging.
- `accounting.paymentEntry.{create,submit,cancel,amend,list}` allocates a single supplier payment (`pay`) or customer receipt (`receive`) across multiple invoices/orders plus optional unallocated advances, rejects over-allocation (`ALLOCATION_EXCEEDS_OUTSTANDING`), and restores invoice/order balances atomically on cancellation.
- `inventory.purchase.settleWithGl` stays backward-compatible and mirrors into `payment_entries` + `payment_entry_references` under v2.6 so `accounting.party.statement` and `reports.builtin.aging` (`ar_ap_aging`) reconcile to `0` piaster variance against GL `1140` and `2010` (`gl_reconciliation.ok === true`).

### 5. Official SQL Stock Transfers, `1220 stock_in_transit` & Per-Warehouse Moving Average
- `modules/inventory/src/costing-engine.ts` maintains independent moving-average unit cost per `(warehouse_id, item_id)` in `warehouse_item_costs` using exact ERPNext `get_moving_average_values` semantics (`avg = round((prev_qty * prev_avg + delta * rate) / (prev_qty + delta))`), while keeping `items.avg_cost_milli_piasters` synchronized as the weighted display average.
- `inventory.transfer.dispatch` / `submit` deducts stock from the source warehouse at the source warehouse's exact moving average cost and posts `DR 1220 stock_in_transit / CR 1210 inventory_asset`.
- `inventory.transfer.confirmReceive` receives stock into the destination warehouse at the dispatched unit cost (recalculating the destination warehouse's independent moving average), clears `CR 1220`, debits `DR 1210` for received cost, and debits `DR 5030` on `shortage_cost_center_id` for any transit shortage (`dispatched_cost - received_cost`, zero rounding leak).
- Cancelling an `in_transit` transfer appends a `transfer_in` reversal (`void_of_movement_id`) and reversal GL (`DR 1210 / CR 1220`), returning `1220` to exact `0` (`computeTransitParity().variance_piasters === 0` and `computeStockVsGlParity().variance_piasters === 0`).
- `inventory.warehouseCost.list` enforces role-based cost masking (`null` for cashiers, visible for owner/manager/accountant).

### 6. Fiscal Years, Period Closing Voucher (`3030`) & Safe Owner-PIN Reopen
- `accounting.fiscalYear.{create,list}` manages non-overlapping fiscal years (`FISCAL_YEAR_OVERLAP`) with automatic calendar-year provisioning (`Jan 1 – Dec 31`).
- `accounting.periodClosing.{create,submit,cancel,list}` enforces `Stock-vs-GL = 0` and balanced GL, closes revenue/expense balances dimension-wise by `(account_id, cost_center_id)` into `3030 retained_earnings` (or validated leaf Equity/Liability account), and locks included monthly `accounting_periods`.
- `accounting.period.reopen` enforces `erp.period.reopen` authority, mandatory live `Owner PIN` verification via `verifyDbUserPinWithLockout`, mandatory `reason`, sequential-order safety (`FUTURE_PERIOD_OR_PCV_CLOSED`), reopens the period, posts clean reversal GL (`reversal_of_entry_id`) for linked closing entries, cancels linked PCVs, and writes an immutable `audit_logs` entry.

---

## Consequences
- Every Phase 13 capability is registered via `defineAction`, ensuring 1:1 Web Shell, CLI, and MCP parity (`pnpm lint:parity`) and full `403 PLUGIN_DISABLED` plugin entitlement isolation (`nexcore.plugin.nexbooks` / `nexcore.plugin.nexstock`).
- All 16 baseline SQLite triggers and `packages/nexpilot/**` remain untouched; `P0..P12` acceptance tests remain 100% green alongside `P13-T01..P13-T08`.
- The accounting and inventory kernel is now structurally aligned with ERPNext ahead of field shadow-day migration and `Phase 14` Windows `.exe` packaging.
