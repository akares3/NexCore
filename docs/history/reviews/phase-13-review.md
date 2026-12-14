# Independent Two-Axis Acceptance Review — Phase 13-Core (Round 3)

- **Phase:** `13` (`phase-13-core` — ERPNext-Aligned Accounting & Inventory Foundations `v2.6`)
- **Signed Baseline Preceding This Review:** `phase-12-accepted` (`605bfdfcec859f07b0f649fe41a0773ca93ab4d2`)
- **Base Commit Diff Range:** `e47bd2d..b388fe2` (`47` files changed, `17924` insertions(+), `867` deletions(-); commits `d767c99 -> 7d0ef87 -> b388fe2`)
- **Audited Code HEAD:** `b388fe243dd9c01e64bbbdd10efbb0b78fb30dc1` (`fix(phase-13-core): close Round 2 P1/P2 findings (per-warehouse POS ready_item cost, expense docstatus filters, branch-resolver parity)`)
- **Reviewer:** `antigravity-reviewer` (Fresh Independent Review per `docs/architecture/PROCESS.md`)
- **Acceptance Script Exit Code:** `0` (`acceptance/phase-13/run` executed live on clean `b388fe2`)
- **Findings Summary:** **0 P0**, **0 P1**, **2 P2 (non-blocking observations)**

---

## Axis A — Security, Standards, Governance & Baseline Freeze Audit

1. **RBAC, Owner PIN & HTTP 403 Mapping**
   - Checked all Phase 13 accounting actions (`modules/accounting/src/actions/phase13-accounting-actions.ts`) and POS payment completion (`modules/pos/src/actions/order-actions.ts`): no cross-domain `additionalPermissionCodes` privilege escalations exist (only `inventory.purchase.cancel` carries `additionalPermissionCodes: ['inventory.purchase.record']` within purchasing, still guarded by `erp.document.cancel`).
   - `pos.order.payAndComplete` credit sales (`allow_credit_sale`) enforce `pos.order.pay`, `erp.credit.sale`, and a registered `customer_id`.
   - `apps/web-shell/src/server.ts:525-547` consistently maps `RBAC_DENIED`, `OWNER_OR_DELEGATION_REQUIRED`, `OWNER_ONLY`, `OWNER_PIN_REQUIRED`, `OWNER_PIN_INVALID`, `CROSS_BRANCH`, and `PLUGIN_DISABLED` to HTTP `403`.

2. **Branch Resolution & `403 PLUGIN_DISABLED` Agent-Native Parity**
   - `packages/core/src/branch-resolver.ts:173-266` (`resolveBranchIdFromPayload`), `apps/web-shell/src/server.ts:373-485`, and `packages/core/src/mcp-server.ts:432-565` all resolve document IDs (`expense_id`, `stock_count_id`, `period_id`, `journal_voucher_id`, `payment_entry_id`, `period_closing_voucher_id`, and SQL `stock_transfers` `from_branch_id`/`to_branch_id`) before evaluating plugin entitlement and branch scope. Unscoped Web/CLI/MCP calls therefore enforce `403 PLUGIN_DISABLED` and `CROSS_BRANCH` on the owning branch.
   - `pnpm lint:parity` passed across `198` registered actions across Web Shell, CLI/MCP, and NexPilot Skills.

3. **Immutable Baseline, Schema Additive Safety & `NexPilot` Freeze**
   - Forward-only additive v2.6 schema migrations (`packages/database/src/migrations-v26.ts`, `PRAGMA user_version = 3`) add 10 new SQL tables while preserving all `61` baseline tables, `16` SQLite triggers, `35` baseline accounts, `7` roles, and `66` base permissions (`packages/database/src/ddl.ts:1398-1412` only adds v2.6 tables to `dropAllSchemaObjects`).
   - `git diff --name-only e47bd2d..HEAD -- packages/nexpilot acceptance/phase-0 acceptance/phase-1 acceptance/phase-2 acceptance/phase-3 acceptance/phase-4 acceptance/phase-5 acceptance/phase-6 acceptance/phase-7 acceptance/phase-8 acceptance/phase-9 acceptance/phase-10 acceptance/phase-11 acceptance/phase-12 scripts/sign-phase.mjs` returned `0` files (`PROTECTED_DIFF_COUNT=0`).

4. **Strict TypeScript, Forbidden Pattern & Offline Zero-CDN Audit**
   - `node scripts/lint-forbidden.mjs` scanned `230` source/test files with `0` violations.
   - `git diff e47bd2d..HEAD | rg -n "^\+.*(: any\b|as any\b|<any>|@ts-ignore|@ts-expect-error|eslint-disable|vi\.mock|jest\.mock)"` returned `0` matches (`exit 1`).
   - Client UI audit (`apps/web-shell/client/src/pages/PurchasesPage.tsx`, `SettingsPage.tsx`) confirmed migration to `callKernelAction`, zero external CDN dependencies, and bilingual AR/EN concise labeling.

---

## Axis B — OpenSpec Compliance, ERPNext Parity & Round 1 -> Round 2 -> Round 3 Closure

1. **Per-Warehouse Moving Average Across POS `ready_item` / `raw_ingredient`, Recipes & Transfers**
   - **Verified Closure:** `modules/pos/src/actions/order-actions.ts:613-659` (`posOrderAddItemsAction`) and `1908-1965` (`deductReadyItemInventory`) read per-warehouse moving-average unit cost via `getWarehouseItemCost` (`modules/inventory/src/costing-engine.ts`) and atomically call `rebuildItemCostProjection` so `warehouse_item_costs` stays synchronized.
   - `P13-T06` verifies two warehouses holding differing `ready_item` unit costs produce exact COGS, per-warehouse unit costs, and `Stock-vs-GL = 0` variance; moving-average math matches `D:\Brave Downloads\Gits\erpnext\erpnext\stock\stock_ledger.py:2421-2445` (`get_moving_average_values`).

2. **Expense `docstatus` Filtering Across Shift Math, Outbox Reconcile, Owner Dashboard, Custom Reports & Overview**
   - **Verified Closure:** Draft (`docstatus = 0`) and cancelled (`docstatus = 2`) expenses are excluded from cash/expected totals in `modules/pos/src/shift-math.ts:79-88` (`computeShiftExpectedTotals` `AND docstatus = 1`), `packages/sync-engine/src/owner-dashboard.ts:227-234` (`AND docstatus = 1`), and `packages/plugin-harness/src/custom-report-engine.ts:827-842` (`AND e.docstatus = 1`).
   - `modules/accounting/src/actions/accounting-actions.ts:1484-1494` (`reconcile.outbox`) filters `AND docstatus <> 0`, and `2428-2435` (`overview.read`) projects `e.docstatus, e.reversal_journal_entry_id`.

3. **Branch Resolution & `403 PLUGIN_DISABLED` Parity Across Unscoped Calls**
   - **Verified Closure:** `packages/core/src/branch-resolver.ts:173-266`, `apps/web-shell/src/server.ts:373-485`, and `packages/core/src/mcp-server.ts:432-565` consistently resolve `expense_id`, `journal_voucher_id`, `payment_entry_id`, `period_closing_voucher_id`, `period_id`, `stock_count_id`, and SQL `stock_transfers` (`from_branch_id`) when explicit `branch_id` is absent.

4. **PCV Cancel & Period Reopen Guards (ERPNext Sequential Order & Live Owner PIN)**
   - **Verified Closure:** `modules/accounting/src/actions/phase13-accounting-actions.ts:4342-4497` (`accounting.periodClosing.cancel`) enforces `accounting.period.close`, `erp.document.cancel`, `erp.period.reopen`, live `owner_pin` via `verifyDbUserPinWithLockout`, `FUTURE_CLOSING_VOUCHER_EXISTS` for later submitted PCVs, and `FUTURE_PERIOD_OR_PCV_CLOSED` for later closed monthly `accounting_periods`.
   - `submitPeriodClosingVoucherInternal` (`phase13-accounting-actions.ts:3726-3865`) enforces sequential closing (`PREVIOUS_PERIOD_NOT_CLOSED`) and `assertStockVsGlParityZeroForBranch` (`STOCK_GL_MISMATCH_BEFORE_CLOSE`), aligned with `D:\Brave Downloads\Gits\erpnext\erpnext\accounts\doctype\period_closing_voucher\period_closing_voucher.py:62-253`.
   - `accounting.period.reopen` (`phase13-accounting-actions.ts:4590-4886`) enforces `accounting.period.close`, `erp.period.reopen`, live `owner_pin`, non-empty `reason`, sequential order, closing JE reversal (`reversal_of_entry_id`), PCV cancellation, and `audit_logs` recording.

5. **Specs, AP/AR Allocations & Reporting Parity**
   - Verified compliance with `openspec/changes/phase-13-core/proposal.md`, `design.md`, `tasks.md`, `ADR-024`, and all three delta specs (`coa-cost-centers-and-fiscal`, `docstatus-and-payment-allocations`, `transfers-transit-and-warehouse-costing`), including zero-variance `1140`/`2010` AP/AR reconciliation (`packages/plugin-harness/src/nexreports-plugin.ts`).

---

## Live Verification Evidence (Executed on Clean `b388fe2`)

Command executed: `"D:\Tools\cmder\vendor\git-for-windows\bin\bash.exe" acceptance/phase-13/run` -> **exited `0`**

| Check | Result | Observed Output Summary |
| --- | --- | --- |
| `verify-signoff --phase 12` | PASS | Verified baseline `phase-12-accepted` (`605bfdf`) & manifest snapshot |
| `pnpm typecheck` | PASS | 12 workspace packages + `e2e/tsconfig.json` cleanly compiled |
| `pnpm lint` (`lint:forbidden`, `lint:boundaries`, `scan:dead`) | PASS | `230` files (`0` forbidden violations), `55` files (`0` boundary violations), `0` unreachable src files |
| `pnpm lint:parity` | PASS | `198` registered actions verified across CLI/MCP, Web Shell, and NexPilot Skills |
| `pnpm test` (Vitest) | PASS | `Test Files 52 passed (52)`, `Tests 131 passed (131)` |
| `pnpm build` & `pnpm weigh:dist` | PASS | `web-shell/dist/public` `3.88 MB / max 5.00 MB`, largest chunk `426.08 KB / max 1.50 MB` |
| `pnpm test:mutation` | PASS | `5/5` mutants killed, `0` survived |
| `pnpm docs:sync` & `pnpm docs:check` | PASS | `docs:sync OK` & `docs:check OK — all docs aligned to phase-12-accepted` |
| `pnpm test:e2e` (Playwright) | PASS | `6 passed (36.3s)` (including `golden-accounting-day.spec.ts` and `warehouses-and-recipes.spec.ts`) |
| `phase13-core-erp-foundations.test.ts` | PASS | `Test Files 1 passed (1)`, `Tests 8 passed (8)` (`P13-T01` through `P13-T08`) |
| `verify-manifest` (`0..13`) | PASS | All phases `0..13` `{"ok":true,...}` |

---

## Non-Blocking Observations (P2 — Informational for Future Cleanup)

1. `openspec/changes/phase-13-core/design.md:13` section header states `9 SQL tables` whereas 10 additive tables are listed and implemented in `packages/database/src/migrations-v26.ts` and `ADR-024`.
2. `packages/plugin-harness/src/proposal-gate.ts:45-47` (`OWNER_PIN_DIRECT_ONLY_ACTIONS`) currently includes `accounting.openingBalance.set`; adding `accounting.periodClosing.cancel` and `accounting.period.reopen` there in a future cleanup would block storing `owner_pin` inside AI proposal JSONs (live PIN enforcement inside both `defineAction` handlers already prevents any execution bypass).

---

**VERDICT: ACCEPTED**
