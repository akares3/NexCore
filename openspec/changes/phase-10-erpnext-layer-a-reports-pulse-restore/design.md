# Phase 10 Technical Design: `NexReports` + ERPNext Layer A + `/pulse` + `Verify & Restore`

## 1. Architectural Boundaries (`Kernel -> Harness/Runtime -> 8 Official Plugins`)

Phase 10 strictly preserves `AGENTS.md` workspace boundaries (`scripts/lint-plugin-boundaries.mjs` and `scripts/lint-agent-parity.mjs`):

```text
packages/database (UNTOUCHED: 61 tables, 16 triggers, 35 accounts, 7 roles, 66 perms)
        │
packages/core (Backup Verify/Restore helpers, defineAction, dryRun ledger preview, CLI/MCP loader)
        │
modules/accounting · modules/inventory · modules/pos
  ├── Layer A read-only report actions (6 core reports + dry-run preview payloads)
  ├── Operational read-list actions (recipes, modifiers, dining tables, driver custody, aggregators)
  └── Export helpers (generic offline CSV & binary XLSX workbook generator for dynamic reports)
        │
packages/plugin-harness
  ├── Official 8th plugin manifest: `nexcore.plugin.nexreports` (default_enabled: true in all 6 presets)
  ├── Action Entitlement Guard: `reports.*` -> `nexcore.plugin.nexreports` (+ per-report required_plugin check!)
  └── `CustomReportStore` + `SafeDynamicReportEngine` (isolated `<NEXCORE_HOME>/reports/custom-reports.json`, 100% read-only over whitelisted datasets)
        │
packages/nexpilot
  └── `ReportCreator` (`nexpilot.report.design` / `buildCustomReportDefinition`) -> Developer PIN gated creation of dynamic filtered custom reports inside `NexReports`
        │
apps/web-shell (Server: 8 Runtime Plugins + `/pulse` hosting + `/api/backups/{verify,restore}` + `/api/audit`)
  └── Client (`ClientPluginRegistry` lazy pages: new `ReportsPage` + clean tabs in existing pages, full AR/EN, fixed `52px` left rail)
```

> **Zero Circular Dependencies:** `packages/plugin-harness` already depends on `@nexcore/core`, `@nexcore/database`, and `@nexcore/sync-engine`. `NexReports` dataset queries run via pure read-only SQL/action helpers registered cleanly inside `modules/accounting` + `packages/plugin-harness` (and loaded in `packages/core/src/cli.ts` so CLI & MCP expose 100% of `reports.*` actions!).
> **Protected Table Rule (`lint:boundaries`):** `packages/plugin-harness` and `apps/web-shell/src/plugins/**` NEVER write to protected tables (`journal_entries`, `journal_lines`, `accounts`, `stock_movements`, `audit_logs`, `users`, `roles`, `role_permissions`, `branch_tax_policies`). All reads in `apps/web-shell/src/plugins/**` MUST execute via `executeRegisteredAction(...)` (zero direct `SELECT FROM orders/journal_entries/shifts/...` in server plugin files).

---

## 2. Exact `defineAction` Registry Additions (100% Web / CLI / MCP Parity)

### A. `NexReports` Plugin (`nexcore.plugin.nexreports`, prefix `reports.*`)
All `reports.*` actions enforce:
1. `nexcore.plugin.nexreports` enabled for branch (`403 PLUGIN_DISABLED` if disabled via `action-entitlement-guard.ts` mapping `reports.* -> nexcore.plugin.nexreports`).
2. Per-report `required_plugins` check **inside the `reports.*` action handlers themselves** (so BOTH Web Shell AND MCP enforce `403 PLUGIN_DISABLED` identically!): e.g., `pos_register` requires `nexcore.plugin.nexcash`; `stock_ledger` requires `nexcore.plugin.nexstock`; `balance_sheet` / `gl_detail` / `ar_ap_aging` require `nexcore.plugin.nexbooks`; `gross_profit` requires `nexcore.plugin.nexbooks` + `nexcore.plugin.nexcash`. Disabled dependencies throw `PLUGIN_DISABLED` and hide the report from `reports.catalog.list`.
3. Strict RBAC reusing seeded 66-permission codes (`permissionCode: 'accounting.reports.read'`, and `'accounting.reports.export'` with `additionalPermissionCodes: ['accounting.reports.read']` for export — granting `owner`, `accountant`, `manager`, `ai_agent` and denying `cashier`, `barista`, `courier` with `403 RBAC_DENIED`) and strict branch isolation (`manager` restricted to their assigned branch).
4. Integer `piasters` precision (`0` floating-point drift) and canonical `acc_1210` (`1210`, `inventory_asset`) for Stock-vs-GL parity.
5. Preset & Registry Parity: Register `'nexcore.plugin.nexreports'` in `BUILTIN_NEXCORE_PLUGINS`, all 6 `VERTICAL_PRESET_DEFINITIONS`, BOTH `disableOrder` and `enableOrder` inside `applyVerticalPreset` (`packages/plugin-harness/src/plugin-registry.ts`), and `DEFAULT_ENABLED_BUILTIN_PLUGINS` (`modules/accounting/src/actions/accounting-actions.ts`).

| Action Name | Type | Description & Dynamic Filters |
| :--- | :--- | :--- |
| `reports.catalog.list` | Read | Lists all built-in (6) + saved custom reports filtered by enabled plugins & caller role, including each report's dynamic filter schema (`date_range`, `branch_id`, `account_id`, `category_id`, `item_id`, `party_type`, `party_id`, `payment_method`, `user_id`, `status`, `min_amount_piasters`, `max_amount_piasters`, `group_by`, `sort_by`, `sort_dir`, `limit`). |
| `reports.builtin.balanceSheet` | Read | **Balance Sheet (الميزانية العمومية):** Assets (`1xxx`) = Liabilities (`2xxx`) + Equity (`3xxx` + live Net P&L = Revenue `4xxx` - Expenses `5xxx`/`6xxx`), verifying `assets_piasters === liabilities_piasters + equity_with_pnl_piasters` (`variance_piasters === 0`). Filters: `as_of_date`, `branch_id` (or `all` for owner). |
| `reports.builtin.glDetail` | Read | **General Ledger Detail (كشف حساب الأستاذ التفصيلي):** Chronological lines from `journal_entries` + `journal_lines` with opening balance before `from_date`, running balance per row, closing balance. Filters: `from_date`, `to_date`, `branch_id`, `account_id` / `account_code`, `party_type` (`supplier`/`customer`/`courier`/`employee`/`bank`/`tax_authority`), `party_id`, `reference_type`, `search`, `limit`. |
| `reports.builtin.aging` | Read | **AR/AP Aging & Party Ledger (أعمار الديون وكشف حساب الموردين والعملاء):** Buckets `0-30`, `31-60`, `61-90`, `90+` days as of `as_of_date` across suppliers (`acc_2010` + `purchase_invoices`), customers (`acc_1140`), couriers (`acc_1110`), and aggregators (derived from `orders` where `order_type = 'aggregator'` / `order_payments` with `payment_method = 'aggregator_app'` grouped by `aggregator_name` minus `aggregator_settlements`, reconciled to `acc_1120` — since `journal_lines.subledger_entity_type` does not contain `'aggregator'`). Filters: `party_type`, `branch_id`, `party_id`, `only_outstanding`. |
| `reports.builtin.grossProfit` | Read | **Gross Profit & Item-Wise Margin (تحليل الربحية والهامش لكل صنف):** Ex-VAT net revenue, COGS (`order_items.line_food_cost_milli_piasters / 1000` or `stock_movements` `movement_type IN ('sale_deduction', 'sale_reversal')` cost), gross profit piasters, margin bps (`0..10000`), share % of total profit. Filters: `from_date`, `to_date`, `branch_id`, `category_id`, `item_id`, `group_by` (`item` / `category` / `branch` / `day`), `sort_by`, `sort_dir`, `limit`. |
| `reports.builtin.stockLedger` | Read | **Stock Ledger & Stock-vs-GL Reconciliation (حركة المخزون ومطابقة الدفتر العام):** Running qty & valuation from `stock_movements` + continuous live parity verification comparing current physical inventory valuation (computed from `stock_movements` + `items.avg_cost_milli_piasters`) against `acc_1210` (`inventory_asset`) GL balance (`variance_piasters === 0`). Filters: `from_date`, `to_date`, `branch_id`, `warehouse_id`, `category_id`, `item_id`, `movement_type`. |
| `reports.builtin.posRegister` | Read | **POS Register & Payment Summary (سجل نقاط البيع وطرق الدفع):** Shift/cashier/order/payment-method breakdown (Cash, Card, Wallet, InstaPay, COD, Aggregator), refunds, discounts, service charge, VAT, and shift variance (strictly respecting RBAC — cashiers blocked `403`). Filters: `from_date`, `to_date`, `branch_id`, `shift_id`, `cashier_id`, `payment_method`, `order_type`, `status`. |
| `reports.custom.run` | Read | Executes any saved custom report blueprint by `report_id` (or dry-run preview blueprint for Developer Studio) with dynamic runtime `filters`, returning typed columns, summary KPI cards, rows, and metadata. |
| `reports.export.generate` | Read | Reuses existing `modules/accounting/src/export-engine.ts` (`buildCsvContent` with UTF-8 BOM `'\uFEFF'` + `buildXlsxBuffer` binary `PK` ZIP) for any built-in or custom report with the exact applied filters. |

> **Developer-PIN-Gated Custom Report Lifecycle (Outside direct `/api/action` bypass — exact same security model as `PluginEntitlementProvider`):**
> - Endpoints: `POST /api/reports/custom/preview` (dry-run preview with filters, requires `Developer PIN` or `owner`), `POST /api/reports/custom` (create/save custom report — **requires `Developer PIN`**), `PUT /api/reports/custom/:id` (**requires `Developer PIN`**), `DELETE /api/reports/custom/:id` (**requires `Developer PIN`**), and `POST /api/nexpilot/reports/generate` (natural-language Arabic/English request -> NexPilot generates declarative report blueprint + preview; saving to `NexReports` **requires `Developer PIN`**).
> - Storage: Isolated JSON file `<NEXCORE_HOME>/reports/custom-reports.json` (or sibling to `dbPath` when non-memory), validated against a strict TypeScript schema (whitelisted `dataset`: `sales_items` | `orders_payments` | `gl_lines` | `stock_movements` | `purchases` | `expenses` | `shifts` | `customers`; whitelisted filter fields, columns, aggregations `sum|count|avg|min|max`, `group_by`, `sort_by`, `allowed_roles`, `required_plugins`). **Zero raw SQL strings allowed anywhere in blueprints.**

### B. Operational Read/List & Preview Actions (`modules/inventory`, `modules/pos`, `modules/accounting`, `packages/core`)
Every new UI screen/tab uses registered `defineAction` calls so `lint:parity` stays 100% green:
- `inventory.recipe.list` (`NexStock`): Lists menu items with their `recipes`, `recipe_lines`, `yield_factor_bps`, ingredient costs, computed milli-piaster food cost, sale price, and gross margin bps.
- `inventory.modifier.list` (`NexStock`): Lists `modifier_groups`, `modifiers`, and item links (`item_modifier_groups`).
- `inventory.modifier.attachToItem` (`NexStock`): Links/unlinks modifier groups to menu items atomically.
- `pos.table.list` & `pos.table.upsert` (`NexKitchen` — mapped explicitly via `normalized.startsWith('pos.table.') -> nexcore.plugin.nexkitchen` in `action-entitlement-guard.ts`): Lists and manages `dining_tables` with live occupied status & active dine-in order summary (active only when `nexcore.plugin.nexkitchen` is enabled).
- `pos.delivery.custodyList` (`NexKitchen` — preserving canonical `pos.delivery.*` / `pos.aggregator.* -> nexcore.plugin.nexkitchen` ownership and `pre-phase10-plugin-runtime.test.ts` parity): Lists `driver_custody`, `courier_settlements`, `courier_shortages`, and `aggregator_settlements`, joining `shifts`/`orders` for strict branch isolation (since `driver_custody` has `shift_id`/`order_id` rather than direct `branch_id`).
- `pos.shift.zReportSummary` (`NexCash`): Reads full Shift Z-Report data (`shifts`, payment breakdown, deposits, tips, drawer expenses, `device_z_reports`) — strictly masking expected/variance fields if caller is `cashier` on an open shift (`Blind Close` preserved!).
- `accounting.ledgerPreview` (`NexBooks` + `packages/core/src/define-action.ts`): Uses a new optional `onBeforeDryRunRollback?: (ctx: ActionTransactionContext, output: TOutput) => void` hook on `ActionExecutionOptions` in `define-action.ts` (invoked right before `ROLLBACK` on `dryRun: true`). Records `MAX(rowid)` of `journal_lines` and `stock_movements` prior to invoking the target action (`accounting.journal.post`, `accounting.expense.record`, `accounting.safe.transfer`, `inventory.purchase.recordWithGl`, `inventory.stock.reconcile`, `inventory.transfer.dispatch`, `inventory.transfer.confirmReceive`) with `dryRun: true`, captures the exact newly inserted uncommitted rows inside `onBeforeDryRunRollback`, and lets `defineAction` roll back atomically — zero DB mutations and zero duplicated accounting math!
- `inventory.duplicateGuard.check` (`NexStock`): Pure read action checking for duplicate supplier invoice numbers (`supplier_id + invoice_number`) or matching in-transit branch transfers (`from_warehouse_id + to_warehouse_id + overlapping items`) before submission.
- **Sensitive Action RBAC Guard in `POST /api/action` & Dedicated Endpoints (`apps/web-shell/src/server.ts`):** Because the 66 seeded permissions in `ddl.ts` cannot be modified (and `role_manager` inherits `accounting.journal.post`, `accounting.safe.transfer`, `accounting.period.manage`), `server.ts` explicitly enforces: `accounting.journal.post` and `accounting.safe.transfer` restricted to `['owner', 'accountant']`, and `accounting.openingBalance.set` restricted to `['owner']` with mandatory `owner_pin` re-verification (`403 OWNER_PIN_REQUIRED`), blocking any bypass via `POST /api/action`.
- `core.backup.verify` & `core.backup.restore` (already registered in `packages/core/src/actions/core-actions.ts`): Add `additionalPermissionCodes: ['accounting.reports.read']` on `core.backup.verify` so `accountant` can verify backups cleanly without touching `ddl.ts`.

---

## 3. Live Backup `Verify & Restore` Flow (`apps/web-shell/src/server.ts` + `packages/core/src/backup-engine.ts`)

1. **`POST /api/backups/verify` (`owner`, `accountant`, `manager` with branch check):**
   - Calls `core.backup.verify` + performs isolated temp-DB decryption & `PRAGMA integrity_check` + verifies all 61 core tables exist in the decrypted temp file, then deletes the temp file cleanly. Returns `{ verified, checksum_valid, decryption_verified, integrity_check: 'ok', table_count: 61, verified_at }`.
2. **`POST /api/backups/restore` (`owner` ONLY + mandatory `owner_pin` re-verification):**
   - Step 1: Verify `session.roleCode === 'owner'` and verify `owner_pin` against owner's Argon2id hash (rate-limited / progressive lockout preserved).
   - Step 2: Reject with `409 OPEN_SHIFT_BLOCKS_RESTORE` if `SELECT COUNT(*) FROM shifts WHERE status = 'open'` > 0 across any branch.
   - Step 3: Decrypt & verify target backup into an isolated temp SQLite file (`PRAGMA integrity_check === 'ok'`, table count >= 61, valid `organizations` row). If invalid, abort cleanly with `422 BACKUP_CORRUPT` and zero impact on live DB.
   - Step 4: Automatically create a `pre_migration` safety backup of the current live database (`core.backup.run` with `backup_type: 'pre_migration'`).
   - Step 5: Atomically swap live database (`dbRef.current.close()`, copy verified temp file over `dbPath`, clean stale `-wal`/`-shm`, reopen `openDatabase(dbPath)` into `dbRef.current`, rebuild `syncEngine`), returning `{ restored: true, backup_id, safety_backup_id, safety_backup_path, integrity_check: 'ok' }`. Note: `backup-engine.ts:assertNotActiveDatabasePath` remains strictly enforced on direct `restoreBackup` calls; the server handles the controlled close -> copy -> reopen swap after isolated verification.
   - Step 6: Wipe `sessionStore` (every terminal logged out) and emit `Clear-Cookie` (`Max-Age=0`) so no stale session survives restore.
   - HTTP Error Mapping in `apps/web-shell/src/server.ts` (`mapErrorToHttpStatus`): `OPEN_SHIFT_BLOCKS_RESTORE -> 409`, `BACKUP_CORRUPT` / `BACKUP_CHECKSUM_MISMATCH` / `BACKUP_DECRYPTION_FAILED -> 422`, `OWNER_PIN_REQUIRED -> 403`.

---

## 4. Owner-Only Live Mobile PWA (`NexPulse /pulse`)

- **Static PWA Hosting in `apps/web-shell/src/server.ts` (Intercepted BEFORE Step 1 SPA Fallback & Step 3 Auth Gate!):**
  - `GET /pulse`, `GET /pulse/`, `GET /pulse/manifest.webmanifest`, `GET /pulse/sw.js`, `GET /pulse/icons/icon-192.png`, `GET /pulse/icons/icon-512.png`:
    - Checked explicitly before the main Web Shell SPA fallback (`!pathname.startsWith('/api/')`) and before the `/api/*` auth gate so an unauthenticated mobile browser can load the offline PWA shell, manifest, service worker (preserving `'nexcore-owner-pwa-v1'` for `owner-pwa.test.ts` parity), and real bundled offline PNG icons (`192x192` & `512x512`, zero CDN requests).
    - Enforces `nexcore.plugin.nexpulse` enabled (`403 PLUGIN_DISABLED` if disabled for default branch).
    - Unauthenticated mobile browser sees a clean mobile Owner PIN Login screen (AR/EN, Espresso-Fiori palette) posting to `/api/auth/login`; authenticated non-`owner` session sees a clear locked notice.
- **API Routes in `nexpulseServerPlugin` (`apps/web-shell/src/plugins/nexpulse.ts`):**
  - Preserves existing `GET /api/owner/summary` (`['owner', 'manager', 'accountant']`) for 100% backwards compatibility with signed `web-shell.test.ts`.
  - Adds strict **`owner`-only** endpoints (`403 RBAC_DENIED`, `OWNER_ONLY_PULSE` for any non-owner role):
    - `GET /api/pulse/summary`: Calls `pulse.owner.summary` across all active branches (`0`-piaster parity report + KPI totals + open shifts + stock alerts).
    - `GET /api/pulse/proposals`, `POST /api/pulse/proposals/:id/approve`, `POST /api/pulse/proposals/:id/reject`: Strict `owner`-only; approval binds `approverUserId = session.userId`, verifies `nexcore.plugin.nexpilot` is enabled, and enforces `owner_pin` verification via `ProposalGate` before executing the proposed action.

---

## 5. Client UI Structure (Fixed `52px` Left Rail, Full AR/EN, Concise Microcopy `1–3` Words)

- **New Lazy Route in `ClientPluginRegistry` + `@nexcore/ui` Router:** `/reports` (`ReportsPage.tsx`) owned by `nexcore.plugin.nexreports`, registered in `packages/ui/src/router.ts`, `apps/web-shell/client/src/lib/uxHelpers.ts`, `apps/web-shell/client/src/components/Layout.tsx`, and `OFFICIAL_CLIENT_PLUGIN_METADATA` with icon `bar-chart` and `Ctrl+K` shortcuts for all 6 core reports + custom reports.
- **Clean Tabs Inside Existing Pages (No New Sidebar Clutter; Reusing Existing UX Primitives):**
  - `CatalogPage.tsx` / `StockPage.tsx` (`NexStock`): Tab **الوصفات والإضافات (`Recipes`)** + Scan-Mode toggle & audio beep option in Stock Reconcile + Duplicate Guard warning modal/banner + **معاينة القيد (`Ledger Preview`)** button.
  - `KdsPage.tsx` (`NexKitchen`): Tab **خريطة الطاولات (`Tables`)** with visual table cards, dine-in open order, split check, and merge tables (hidden & `403` when `NexKitchen` disabled).
  - `OrdersPage.tsx` / `PosPage.tsx` (`NexCash` + `NexKitchen`): Tab **المناديب والتطبيقات (`Delivery & COD`)** in `OrdersPage` (shown only when `NexKitchen` is enabled, matching canonical `pos.delivery.*`/`pos.aggregator.*` ownership); in `PosPage`: upgrade existing `F4` **تعليق (`Hold Cart`)** with max-10 cap and auto-clear on shift close, add **Auto-Fill Remaining** button on split payment, and **18h Aged-Shift Warning** non-blocking banner (preserving all Phase 8 assertions).
  - `ShiftsPage.tsx` (`NexCash`): **تقرير Z (`Z-Report`)** modal/print view + **تسليم الوردية (`Handover`)** + **صرف البقشيش (`Tips`)** (strictly honoring Blind Close for cashiers).
  - `AccountingPage.tsx` (`NexBooks`): Tab **العمليات المتقدمة (`Operations`)** with Manual Journal Entry (with mandatory `Ledger Preview`), Safe Transfer (`owner`/`accountant`), Opening Balances (`owner` + `Owner PIN`), plus quick button **فتح التقارير (`NexReports`)**.
  - `SettingsPage.tsx` (`Kernel`): Tab **سجل الرقابة (`Audit Log`)** (`owner`/`accountant`/`manager`-branch-scoped) + upgraded **النسخ الاحتياطي (`Verify & Restore`)** with Verify status badge and PIN-gated Restore confirmation modal (preserving all Phase 8/9 assertions).
- **Strict UX Microcopy & AR/EN Parity:** All new buttons `1–3` words max, zero code jargon (`Argon2id`, `PluginErrorBoundary`, `Dry-Run`, `JSON-RPC`, `SQLite`) in `packages/ui/src/i18n.ts` / `apps/web-shell/client/src/lib/i18n.tsx`, every new string in both `ar` and `en`, fixed `52px` left rail geometry unchanged on language toggle.
