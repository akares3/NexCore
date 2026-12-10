# Tasks: Phase 13-Core — Non-Overlapping Builder Plan

## Acceptance Test IDs (`feature_list.json` Phase 13)
- `P13-T01`: v2.6 forward-only additive migrations (`user_version = 3`), 16 triggers untouched, Owner-First Delegatable Permissions (`core.permission.grant/revoke/listDelegated`).
- `P13-T02`: Chart of Accounts hierarchy (`parent_account_id`, `is_group`, `1220 stock_in_transit`), group posting block, hierarchical Trial Balance roll-up.
- `P13-T03`: Cost Centers (`cost_centers`, branch default auto-fill on `journal_lines.cost_center_id`, P&L filtered by cost center).
- `P13-T04`: Full ERPNext document lifecycle (`docstatus 0/1/2` + `amended_from`) with immutable GL/stock reversals across Purchase Invoices, Expenses, Stock Counts, Manual Journal Vouchers, and Stock Transfers.
- `P13-T05`: Credit Sales/Purchases & AR/AP Payment Allocations (`payment_entries`, `payment_entry_references`), multi-invoice allocation, cancellation reversal, and `0`-piaster AR/AP Aging + Party Statement parity with GL `1140`/`2010`.
- `P13-T06`: Official SQL `stock_transfers` + `1220 stock_in_transit` + Per-Warehouse Moving Average (`warehouse_item_costs`) matching ERPNext `get_moving_average_values` with `Stock-vs-GL = 0`.
- `P13-T07`: Fiscal Years (auto calendar + custom non-overlapping), Period Closing Voucher (`3030 retained_earnings`, `Stock-vs-GL = 0` pre-check), and Owner-PIN Safe Period Reopen with closing reversal + `audit_logs`.
- `P13-T08`: Full `defineAction` CLI/MCP parity, bilingual AR/EN Espresso UI controls, extended Golden Accounting Day Playwright E2E, `ADR-024`, and `acceptance/phase-13/run`.

## Parallel Builder File Ownership (Zero Overlap)

### Track A — Database v2.6 Migrations & Core Owner-First Delegation (`Builder A`)
- `packages/database/src/migrations-v26.ts` *(new)*
- `packages/database/src/index.ts` *(export v2.6 migration helpers)*
- `packages/database/src/ddl.ts` *(ONLY extend `dropAllSchemaObjects` to drop v2.6 tables if present — keep 61 tables, 16 triggers, 35 accounts, 7 roles, 66 permissions untouched)*
- `packages/core/src/define-action.ts` *(Owner-First Delegatable Permission check helper + RBAC delegation support)*
- `packages/core/src/actions/delegation-actions.ts` *(new: `core.permission.grant`, `core.permission.revoke`, `core.permission.listDelegated`)*
- `packages/core/src/index.ts` & `packages/core/src/cli.ts` *(export & auto-apply `applyV26CoreMigrations` in CLI)*

### Track B — Accounting Foundations: COA Tree, Cost Centers, Journal Vouchers, Payment Entries, Fiscal Years, PCV & Safe Reopen (`Builder B`)
- `modules/accounting/src/tax-and-rounding.ts` *(block posting to `is_group = 1`, auto-fill `cost_center_id` from branch default, support `cost_center_id` on `journal_lines`)*
- `modules/accounting/src/actions/phase13-accounting-actions.ts` *(new: COA tree/create, cost centers CRUD, expense draft/submit/cancel/amend, manual `journal_vouchers` draft/submit/cancel/amend, `payment_entries` create/submit/cancel/amend/list, party statement, `fiscal_years` create/list, `period_closing_vouchers` create/submit/cancel/list, `accounting.period.reopen` with Owner PIN)*
- `modules/accounting/src/actions/accounting-actions.ts` *(support optional `save_as_draft` + `cost_center_id` on `accounting.expense.record`, `cost_center_id` filter on P&L & hierarchical balances)*
- `modules/accounting/src/index.ts`
- `modules/pos/src/actions/order-actions.ts` *(enforce Owner/delegated `erp.credit.sale` & registered customer requirement for credit AR sales on `1140`)*
- `packages/plugin-harness/src/plugins/nexreports-plugin.ts` *(reconcile `ar_ap_aging` with `payment_entries` / `payment_entry_references` and GL `1140`/`2010` to `0` variance + cost-center aware reporting)*

### Track C — Inventory Foundations: Per-Warehouse Moving Average, SQL `stock_transfers` + `1220`, Purchase & Stock Count Lifecycle (`Builder C`)
- `modules/inventory/src/costing-engine.ts` *(per-warehouse moving average `warehouse_item_costs` matching ERPNext `get_moving_average_values`)*
- `modules/inventory/src/stock-parity.ts` *(per-warehouse stock valuation + `1220 stock_in_transit` parity helper)*
- `modules/inventory/src/actions/gl-helper.ts` *(block posting to `is_group = 1`, auto-fill `cost_center_id` from branch default)*
- `modules/inventory/src/actions/transfer-actions.ts` *(SQL `stock_transfers` + `stock_transfer_lines`, `1220 stock_in_transit`, `draft/submit(dispatch)/confirmReceive/cancel/amend`, shortage `5030` on configurable/receiving branch cost center)*
- `modules/inventory/src/actions/phase13-inventory-actions.ts` *(new: purchase invoice draft/submit/cancel/amend, stock count draft/submit/cancel/amend, warehouse cost query)*
- `modules/inventory/src/actions/phase7-catalog-purchase-actions.ts` *(auto-create branch default cost center in `inventory.branch.setup`; optional `save_as_draft` & `cost_center_id` on `inventory.purchase.recordWithGl`; sync `inventory.purchase.settleWithGl` with `payment_entries`)*
- `modules/inventory/src/actions/inventory-actions.ts` *(per-warehouse avg cost updates on opening/purchase/waste/reconcile)*
- `modules/inventory/src/index.ts`

### Track D — Web Shell Integration, Bilingual Espresso UI, Unit/E2E Tests, ADR-024 & Acceptance (`Builder D` after A/B/C compile)
- `apps/web-shell/src/server.ts`, `apps/web-shell/src/demo-seed.ts`, `apps/web-shell/src/plugins/nexbooks.ts`, `apps/web-shell/src/plugins/nexstock.ts`
- `apps/web-shell/client/src/lib/i18n.tsx`
- `apps/web-shell/client/src/pages/AccountingPage.tsx`, `PurchasesPage.tsx`, `StockPage.tsx`, `SettingsPage.tsx`
- `apps/web-shell/test/phase13-core-erp-foundations.test.ts` *(P13-T01..P13-T08 comprehensive automated verification)*
- `e2e/golden-accounting-day.spec.ts` *(extended with Phase 13-Core lifecycle, multi-invoice payment entry, 2-warehouse `1220` transfer & avg cost, and PCV `3030` + Owner-PIN reopen)*
- `feature_list.json`, `docs/architecture/adr/ADR-024-phase13-core-erpnext-foundations.md`, `acceptance/phase-13/run`

## Final Verification & Independent Sign-Off
1. Run `pnpm gate:full` until exit `0`.
2. Launch Fresh Independent Reviewer (fresh memory, NO `fork`) to audit security (`Claude-BugHunter`), ERPNext parity, and acceptance tests, write `docs/history/reviews/phase-13-review.md`, and run `node scripts/sign-phase.mjs --phase 13 --signer antigravity-reviewer`.
3. Archive `openspec/changes/phase-13-core/` into `openspec/changes/archive/phase-13-core/`, update `openspec/specs/` and `PROJECT_STATUS.md`, and verify `pnpm docs:check` exits `0`.
