# Proposal: Phase 14 — NexCustody (9th Official Plugin) & Non-POS Business OS Foundations (`v2.7`)

## 1. Alignment with `OWNER_VISION.md`
- **Target Phase:** `Phase 14` (Protected Track, forward-only additive migrations `v2.7` -> `PRAGMA user_version = 4`). `Phase 15` now holds the one-time `NexCore-Setup.exe` Windows desktop wrapper.
- **Business OS Alignment:** Proves `NexCore` is a universal `Everything-is-a-Plugin` Business OS — not a POS-only cashier app — by enabling full financial, safe/custody, non-POS revenue source, service/contracting/fixed-asset supplier billing, and Excel onboarding workflows with `NexCash (POS)` and `NexKitchen` disabled, while keeping `Zero Hardcoding` (100% general-purpose design).
- **Immutable Baseline Guarantee:** Zero modifications to the 61 baseline tables' `ddl.ts` definitions, zero alterations to the 16 SQLite append-only/security triggers, zero changes to the 35 protected `system_role` accounts, 7 roles, 66 base permissions, `acceptance/phase-0..13`, signed tags `phase-0-accepted..phase-13-accepted`, or `packages/nexpilot/**` (`NexPilot` remains frozen).

## 2. ERPNext Clean-Room Benchmark Summary (`D:\Brave Downloads\Gits\erpnext`)
All accounting, payment, fixed-asset, and custody flows follow `D:\Brave Downloads\Gits\erpnext` (`purchase_invoice.py`, `payment_entry.py`, `journal_entry.py`, `asset.py`, `employee_advance.py`, `expense_claim.py`, `general_ledger.py`) implemented 100% clean-room in strict TypeScript with integer `piasters`:

1. **Back-Office Expenses without POS Shift:** Mirrors ERPNext `Journal Entry` / `Expense Claim` without `POS Opening Entry` — supports any active non-group expense account (`6xxx`) paid from any active non-group cash/bank/custody asset account (`1001`/`1100` subtree) with full `docstatus 0/1/2` + `amended_from`.
2. **Non-Stock Supplier Bills (`supplier_bills`):** Mirrors ERPNext `Purchase Invoice` with `update_stock = 0` and `is_fixed_asset` — supports service/contracting expenses (`6xxx`) and fixed-asset acquisitions (`15xx` + `fixed_assets` register) plus VAT input (`1310`) crediting `2010 supplier_payable` with `subledger_entity_type = 'supplier'`. Reconciles seamlessly in `accounting.party.statement` and `ar_ap_aging` alongside `NexStock` `purchase_invoices` (`0` piaster variance against GL `2010`).
3. **Arbitrary Cash/Bank/Custody Accounts on `Payment Entry` & `Safe Transfer`:** Extends `payment_entries` (`paid_account_id`) and `accounting.safe.transfer` (`from_account_id`, `to_account_id`) to accept any active leaf cash/bank/custody account while preserving backward compatibility with the 5 legacy `system_role` tenders.
4. **9th Official Plugin (`NexCustody` — `nexcore.plugin.nexcustody`):**
   - Safes & Personal Custodies (`custody_wallets`) automatically linked to dedicated COA child accounts under `1001` or `1100` via `accounting.account.create`, defaulting to `allow_negative = 1` with optional per-wallet negative lock (`allow_negative = 0`).
   - Wallet-to-wallet custody transfers (zero P&L impact).
   - 4-mode direct Custody Spend (`expense`, `fixed_asset`, `supplier_payment` via `accounting.paymentEntry.create`, `employee_advance` on `1150` isolated from supplier reports) + Advance Recovery.
   - Owner Financing (`2050` in/out) gated strictly on `Owner PIN`.
   - Non-POS Daily Revenue Sources (`custody_revenue_sources`) linked to COA sub-accounts under `4000`, with branch-level `operational_day_cutoff_time` (e.g., `03:30`).
   - Immutable reversal-only cancellations (`docstatus = 2` + `reversal_journal_entry_id`, zero row deletions) and printable offline Custody Settlement Report (`0` piaster variance vs GL).
5. **Pure Manual Plugin Mode & Adaptive Non-POS Shell:** Removes sector presets UI from `SettingsPage`; defaults fresh installs to all 9 official plugins enabled; toggles individually via `Developer PIN`; adapts `DashboardPage` and `Ctrl+K` AwesomeBar when `NexCash`/`NexKitchen` are disabled (`0` spurious `403` errors).

## 3. Clarify Gate Decisions Confirmed by Founder (`2026-12-17` — Q1..Q12)
- **Q1 (Manual Mode):** Remove sector presets UI; start all 9 official plugins enabled; toggle individually via `Developer PIN` with safe dependent cascade warning.
- **Q2 (Custody COA + Negative Balance):** Auto-create COA child account per wallet (`1001`/`1100`); allow negative custody balances by default with clear owed-to-holder indicator and optional `allow_negative = false` lock.
- **Q3 (Owner Financing):** Independent liability/current account `2050` (`جاري المالك وتمويل الشركاء`) with `Owner PIN`-protected in/out actions.
- **Q4 (Fixed Assets & Licenses):** Add `1500` Fixed Assets group (`1510`..`1540`) + simple `fixed_assets` register without automated monthly depreciation in Phase 14; flexible routing of major licenses (`1540` or `6xxx`).
- **Q5 (Custody Spend & Employee Advances):** 4 explicit spend paths + dedicated `1150` Employee Advances account isolated from supplier subledgers + advance recovery action.
- **Q6 (Non-POS Revenue Sources & Cutoff):** Dedicated `4xxx` child account per revenue source + branch `operational_day_cutoff_time` (default `00:00`, configurable to `03:30`) for automatic operational date suggestion.
- **Q7 (RBAC & Security):** Owner/Accountant daily access, Manager via `user_delegated_permissions`, Owner-only + `Owner PIN` for Owner Financing, reversal-only cancellations.
- **Q8 (Excel Importer & Shadow Month):** Expand offline Excel importer with optional general sheets (`accounts`, `custody_wallets`, `revenue_sources`, `fixed_assets`, `supplier_opening_balances`) + automated `Shadow Month` verification matching finalized October figures at `0` piaster variance.
- **Q9 (Non-Stock Supplier Bills Location):** Dedicated tab inside `NexBooks` (`AccountingPage`) working even when `NexStock` is disabled, unified with `2010`.
- **Q10 (Adaptive Non-POS Dashboard):** Replace POS/shift/drawer cards & links with Liquidity, Monthly Revenue, OpEx & Net Operating Profit, and Supplier Payables when `NexCash` is disabled.
- **Q11 (`NexCustody` Sub-Nav):** 5 concise tabs (`ملخص السيولة`, `الخزائن والعهد`, `الصرف والسلف`, `الإيراد اليومي`, `تصفية العهدة`).
- **Q12 (Phase Numbering):** Number this work as `Phase 14` (`phase-14-accepted`) and move `.exe` packaging to `Phase 15`.
