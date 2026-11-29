# ADR-021: Phase 10 — `NexReports` (8th Business OS Plugin), `ERPNext Layer A`, `NexPulse /pulse` & Backup `Verify & Restore`

- **Status:** Implemented (Pending Independent Phase 10 Review & Signoff)
- **Date:** 2026-11-29
- **Scope:** `packages/core/src/{define-action,backup-engine,actions/core-actions}.ts`, `packages/plugin-harness/src/{types,plugin-registry,action-entitlement-guard,custom-report-engine,plugins/nexreports-plugin}.ts`, `packages/nexpilot/src/report-creator.ts`, `modules/accounting/src/{export-engine,actions/layer-a-preview,actions/accounting-actions}.ts`, `modules/inventory/src/actions/phase10-ops-actions.ts`, `modules/pos/src/actions/phase10-ops-actions.ts`, `apps/owner-pwa/public/**`, `apps/web-shell/src/**`, `apps/web-shell/client/src/**`
- **Related:** [OWNER_VISION.md](../../../OWNER_VISION.md) · [ADR-017](./ADR-017-erpnext-inspired-erp-core-expansion.md) · [06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md](../06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md) · [OpenSpec Change](../../../openspec/changes/phase-10-erpnext-layer-a-reports-pulse-restore/proposal.md)

---

## Context
Following `phase-9-accepted` and the Pre-Phase 10 Hardening baseline (`d552bf8`), NexCore already contained rich operational database tables and registered `defineAction` capabilities (milli-piaster BOM recipes, dining floor tables, split/merge checks, courier COD custodies & shortages, aggregator reconciliations, manual journals, safe transfers, opening balances, dual-PIN shift handovers, tip payouts, and `audit_logs`), yet lacked the analytical reporting surface, several high-value ERPNext Layer A safety guards, live mobile access at `/pulse`, and verifiable backup recovery.

Phase 10 delivers these capabilities cleanly **without modifying `packages/database/src/ddl.ts`** (keeping the 61 tables, 16 SQLite triggers, 35 GL accounts, 7 roles, and 66 permissions completely immutable) and **without cluttering the fixed `52px` slim left icon rail**.

---

## Decisions

### 1. `NexReports` (`nexcore.plugin.nexreports`) — Official 8th Business OS Plugin
- **Dedicated Reporting Hub (`/reports`):** Registered across all 6 vertical presets (`retail`, `cafe`, `restaurant`, `hybrid`, `service`, `custom`), `disableOrder`, `enableOrder`, `DEFAULT_ENABLED_BUILTIN_PLUGINS`, and `NexCorePluginRuntime` (`nexreportsServerPlugin`). Disabled `NexReports` returns `403 PLUGIN_DISABLED` across Web Shell REST routes and MCP JSON-RPC tools (`reports.*`).
- **6 Dynamic Filtered ERPNext Layer A Reports (`reports.builtin.*`):**
  1. `balance_sheet` — Assets vs Liabilities + Equity + Period Net Profit (`0` variance check).
  2. `gl_detail` — General Ledger Detail with opening, running, and closing balances (`from_date`, `to_date`, `branch_id`, `account_id`, `party_type`, `party_id`).
  3. `ar_ap_aging` — Customer receivables and supplier payables bucketed across `0-30`, `31-60`, `61-90`, and `90+` days (`party_kind`, `branch_id`, `as_of_date`).
  4. `gross_profit` — Revenue, COGS, Gross Profit, and Gross Margin (`bps`) dynamically grouped by `item`, `category`, or `branch`.
  5. `stock_ledger` — Inventory valuation & ledger plus automated `Stock-vs-GL Parity` verification against GL inventory account `acc_1210` (`0` piaster variance).
  6. `pos_register` — POS sales register and tender breakdown (`cash`, `card`, `wallet`, `instapay`, `cod`, `aggregator_app`).
- **Dynamic Per-Report Entitlement Gating:** Each report declares `required_plugins` inside both the catalog listing (`reports.catalog.list`) and individual execution handlers (`posRegister` -> `nexcore.plugin.nexcash`; `stockLedger` -> `nexcore.plugin.nexstock`), automatically hiding unavailable reports in the UI and rejecting disabled-dependency calls with `403 PLUGIN_DISABLED`.
- **Safe Declarative Custom Report Studio (`CustomReportStore` + `NexPilotReportCreator`):**
  - Creating, modifying, or deleting custom reports (manually or via `NexPilot` prompt synthesis) is strictly gated behind **`Developer PIN`** (`LocalDeveloperPinProvider`, `403 DEVELOPER_PIN_REQUIRED`).
  - Custom reports execute strictly as **validated JSON blueprints** (`dataset`, `columns`, `filters`, `group_by`, `sort_by`, `sort_dir`, `limit`) against whitelisted read queries — **zero raw SQL strings** and **zero SQL injection surface**.
  - Blueprints are stored outside the 61 protected tables in `<NEXCORE_HOME>/reports/*.json` (`custom-reports.json`) with path containment inside `reportsDir`.

### 2. Zero-Schema ERPNext Layer A Tabs & Productivity Guardrails
- **True Transactional Dry-Run `Ledger Preview` (`accounting.ledgerPreview`):** Added `onBeforeDryRunRollback` to `defineAction` (`packages/core/src/define-action.ts`). During `dryRun: true`, SQLite executes inside a transaction that captures newly inserted `journal_lines` and `stock_movements` right before rolling back (`ROLLBACK`), surfacing exact balanced GL & stock previews with zero database mutations.
- **Owning-Plugin Tabs (Fixed `52px` Rail Preserved):**
  - `NexBooks` (`AccountingPage.tsx`): Manual Journal Entry & Safe Transfer (`owner`/`accountant`), Opening Balances (`owner` + mandatory `owner_pin` re-verification), Ledger Preview, and deep link to `NexReports`.
  - `NexStock` (`CatalogPage.tsx`, `StockPage.tsx`, `PurchasesPage.tsx`): Recipes & Modifiers BOM costing tab (`inventory.recipe.list`, `inventory.modifier.list`, `inventory.modifier.attachToItem`), Barcode `Scan Mode` Reconcile + offline Web Audio feedback, Duplicate Supplier Invoice / In-Transit Transfer Guard (`inventory.duplicateGuard.check`), and Ledger Preview on purchase/settlement/transfer/reconcile.
  - `NexKitchen` (`KdsPage.tsx`, `OrdersPage.tsx`): Dining Floor Plan + Transfer/Merge/Equal Split (`pos.table.list`, `pos.table.upsert`, `pos.order.*`) and Courier COD Custody & Aggregator Settlement tab (`pos.delivery.custodyList`) gated strictly on `nexcore.plugin.nexkitchen`.
  - `NexCash` (`PosPage.tsx`, `ShiftsPage.tsx`): `F4` Local Held Carts capped at 10 per device and auto-cleared on shift close, non-blocking 18-hour aged-shift warning banner, Auto-Fill Remaining Split Payment button, `Z-Report` modal/print (`pos.shift.zReportSummary`, preserving `Blind Close` masking for `cashier`), Dual-PIN Shift Handover, and Manager-PIN Tip Payouts.
  - Kernel Settings (`SettingsPage.tsx`): Read-only `Audit Log` tab (`owner`/`accountant`, and `manager` branch-scoped via `GET /api/audit`).

### 3. Owner-Only Live Mobile PWA (`NexPulse /pulse`)
- Served directly by `apps/web-shell` at `/pulse` (pre-SPA fallback, returning `403 PLUGIN_DISABLED` when `NexPulse` is disabled) with offline manifest, service worker (preserving `'nexcore-owner-pwa-v1'`), real offline `192x192` & `512x512` PNG icons, and zero external CDNs.
- `/api/pulse/summary`, `/api/pulse/proposals`, `/api/pulse/proposals/:id/approve`, and `/api/pulse/proposals/:id/reject` enforce strict **`owner`-only RBAC** (`403 RBAC_DENIED` for `manager`, `accountant`, `cashier`), `Owner PIN` verification bound to the authenticated session (`approverUserId = session.userId`), and `NexPilot` entitlement checks for proposal approvals, while keeping `GET /api/owner/summary` backwards-compatible for existing tests.

### 4. Encrypted Backup Deep `Verify & Restore`
- **`verifyBackupDeep` (`packages/core/src/backup-engine.ts`):** Validates non-plaintext header, AES-256-GCM decryption, SHA-256 checksum integrity, and SQLite `PRAGMA integrity_check === 'ok'` (plus >= 61 table verification) inside an isolated temporary database without ever risking live state.
- **`POST /api/backups/restore` (`apps/web-shell/src/server.ts`):**
  1. Enforces `owner` role + valid `Owner PIN`.
  2. Rejects restore if any shift is `open` (`409 OPEN_SHIFT_BLOCKS_RESTORE`).
  3. Runs `verifyBackupDeep` on the target backup first (`422 BACKUP_CORRUPT_OR_INTEGRITY_FAILED`).
  4. Automatically captures a fresh `pre_migration` encrypted safety backup of the live database before touching disk files.
  5. Atomically swaps live SQLite files, re-binds server `dbRef`, clears all active HTTP sessions (`sessionStore.clearAll()`), and logs recovery.

---

## Consequences
- **Zero DDL Drift & Signed History Preserved:** `packages/database/src/ddl.ts` and tags `phase-0-accepted` through `phase-9-accepted` are 100% untouched.
- **Unbreakable Agent-Native & Plugin Boundaries:** Every new endpoint routes through `executeRegisteredAction` and `scripts/lint-agent-parity.mjs`; all 8 official plugins enforce `403 PLUGIN_DISABLED` uniformly across Web Shell and MCP.
- **Clean-Room 100% TypeScript:** Zero GPLv3 (`erpnext`) or AGPLv3 (`twenty`) code copied; zero `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, or `jest.mock`.
