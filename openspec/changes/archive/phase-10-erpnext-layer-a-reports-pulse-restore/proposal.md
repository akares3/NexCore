# Phase 10 Proposal: ERPNext Layer A + NexReports Dynamic Hub + NexPulse `/pulse` + Verify & Restore

- **Change ID:** `phase-10-erpnext-layer-a-reports-pulse-restore`
- **Target Phase:** `Phase 10` (`phase-10-accepted` — **Archived & Signed** at `d8768ba`)
- **Governance Alignment:** [OWNER_VISION.md](../../../OWNER_VISION.md) · [AGENTS.md](../../../AGENTS.md) · [ADR-017](../../../docs/architecture/adr/ADR-017-erpnext-inspired-erp-core-expansion.md) · [06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md](../../../docs/architecture/06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md)
- **Baseline Guarantee:** Zero DDL changes to the protected **61 SQLite tables**, **16 Triggers**, **35 GL accounts**, **7 roles**, and **66 permissions** (`packages/database/src/ddl.ts` untouched); zero changes to signed acceptance harnesses `phase-0-accepted` through `phase-9-accepted`.

---

## 1. Why & Business Value (Aligned with `OWNER_VISION.md`)

After sealing `phase-9-accepted` and completing the Pre-Phase 10 Hardening pass (Perpetual Inventory `0`-piaster Stock-vs-GL parity, real `NexCorePluginRuntime` + `403 PLUGIN_DISABLED`, and full AR/EN Espresso-Fiori UI), **Phase 10** delivers the highest-leverage zero-schema ERP capabilities without bloating the 61-table database or cluttering the fixed `52px` left rail:

1. **`NexReports` — Official 8th Business OS Plugin (Oracle Reports + ERPNext Reports Pattern):**
   - A dedicated, toggleable (`Developer PIN` + `403 PLUGIN_DISABLED`) dynamic reporting hub in the `OS Launcher` and sidebar.
   - Ships with **6 dynamic filtered ERPNext Layer A reports** (`Balance Sheet`, `General Ledger Detail`, `AR/AP Aging & Party Ledger`, `Gross Profit & Item-Wise Margin`, `Stock Ledger & Stock-vs-GL Parity`, `POS Register & Payment Summary`), each supporting live interactive filters, summary KPIs, and offline `CSV` / `XLSX` / `Print` export.
   - Automatically hides reports belonging to disabled plugins (e.g., POS/Stock reports vanish when `NexCash`/`NexStock` are disabled).
   - Includes a **Safe Declarative Custom Report Builder** integrated with **`NexPilot`** and locked strictly behind **`Developer PIN`**: the developer can generate, preview, and permanently save custom dynamic filtered reports for any department without touching core ERP screens, while Owners/Accountants/Managers run and export them according to RBAC and branch isolation.
2. **Unlock Already-Built Operational Capabilities & ERPNext UX Patterns (Clean Tabs Inside Owning Plugins):**
   - **Dry-Run Ledger & Stock Preview (`ledger_preview.js` pattern):** One-click preview of exact GL entries and stock movements (`executeRegisteredAction(..., { dryRun: true })`) before confirming Purchases, Stock Reconciliations, Manual Journals, Expenses, and Branch Transfers.
   - **Recipes & Modifiers Manager (`NexStock` tab):** Live milli-piaster food-cost & gross-margin calculation.
   - **Dining Floor Plan & Split/Merge Check (`NexKitchen` tab):** Active only when `NexKitchen` is enabled (`403 PLUGIN_DISABLED` otherwise).
   - **Courier COD Custody & Aggregator Reconciliation (`Orders` tab gated by `NexKitchen`):** `driver_custody`, `courier_settlements`, automatic shortages, and `aggregator_settlements` (keeps canonical `nexcore.plugin.nexkitchen` ownership intact so `phase-0..9` runtime tests stay 100% green and Retail-only branches stay clean).
   - **Advanced Accounting Operations (`NexBooks` tab) & Shift Z-Report (`Shifts`):** Manual Journal Entry, Safe Transfer, Owner-PIN Opening Balances, Shift Z-Report / Handover / Tip Payouts, and Kernel `Audit Log Viewer` (Settings tab).
   - **POS & Stock Productivity Guards:** Local `Hold / Park Cart` (`F4`, max 10 per device, cleared on shift close), non-blocking 18-hour aged-shift warning, Auto-Fill Remaining Split Payment, Barcode Scan-Mode Stock Reconciliation, and Duplicate Supplier Invoice / In-Transit Transfer warning guard.
3. **Owner-Only Live Mobile PWA (`NexPulse /pulse`):**
   - Hosted directly by the local shop Web Shell server at `/pulse` with offline `192x192` and `512x512` PWA icons, Espresso-Fiori styling, `0`-piaster multi-branch parity, strict **`owner`-only access**, `Owner PIN` approval/rejection of `NexPilot` proposals, and `403 PLUGIN_DISABLED` when `NexPulse` is disabled.
4. **Encrypted Backup `Verify & Restore` (Kernel Settings Tab):**
   - Safe offline verification (decrypt + SQLite `PRAGMA integrity_check` in an isolated temp database) and live Restore protected by: `Owner PIN`, **automatic pre-restore safety backup**, **strict block if any shift is currently open**, isolated verification before swap, atomic live `dbRef` swap, and immediate invalidation of all active sessions.

---

## 2. Clarify Gate Decisions (Locked by Founder — `2026-11-29`)

1. **Navigation & `NexReports` Separation:** Analytical reports live in the dedicated 8th official plugin **`NexReports`** (`/reports`), while operational screens live as clean tabs inside their owning plugins (`NexStock`, `NexKitchen`, `NexCash`, `NexBooks`, `Shifts`, `Settings`) to preserve the uncluttered `52px` slim left rail and `Everything-is-a-Plugin` boundaries.
2. **Custom Reports Governance:** All reports (built-in and custom) MUST be **100% dynamic with interactive filters** and offline `CSV/XLSX/Print` export. Creating, editing, or deleting custom report blueprints (manually or via `NexPilot`) is strictly gated by **`Developer PIN`**; running/exporting follows role & branch RBAC.
3. **Backup `Verify & Restore` Safety:** Restore requires `Owner PIN`, automatically creates a `pre_migration` safety backup of live state first, refuses to run while any POS shift is `open` (`OPEN_SHIFT_BLOCKS_RESTORE`), verifies the decrypted backup in an isolated temp database before replacing live state, and invalidates all active sessions afterward.
4. **Sensitive Financial Operations RBAC:**
   - Manual Journal Entry & Safe Transfer: `owner` and `accountant` only (with Ledger Preview + full `audit_logs` attribution).
   - Opening Balances: `owner` only with mandatory `Owner PIN` re-verification.
   - Audit Log Viewer: read-only for `owner`, `accountant` (all accessible branches), and `manager` (strictly scoped to their assigned branch).
5. **`NexPulse /pulse` Access:** Strictly **`owner`-only** (`403 RBAC_DENIED` for `manager`, `accountant`, `cashier`, etc.) with `Owner PIN` confirmation for `NexPilot` proposal approvals.
6. **POS UX Guardrails:** Local `Hold / Park Cart` (`F4`, max 10 carts per terminal, auto-cleared on shift close) and non-blocking aged-shift warning banner after **18 hours** (visible in POS and Shifts without blocking checkout).

---

## 3. Clean-Room & Anti-Bloat Guardrails

- **Clean-Room 100% TypeScript:** Domain logic inspired by `ERPNext` (GPLv3) and `Oracle Reports` operational patterns only — ZERO GPLv3/AGPLv3 source code copied.
- **Anti-Bloat Report Engine:** Custom reports are safe, validated **declarative JSON report blueprints** querying whitelisted `defineAction` read datasets (zero raw user SQL execution, zero SQL injection surface, zero heavy BI canvas/chart libraries).
- **Zero-Schema & Zero-Regression:** `packages/database/src/ddl.ts` is untouched; all existing 85+ tests and `phase-0..9` signed baselines remain green.
