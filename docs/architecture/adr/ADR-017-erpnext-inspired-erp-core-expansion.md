# ADR-017: ERPNext-Inspired ERP Core Expansion (Zero-Schema Layer A vs. Additive v2.6 Layer B)

- **Status:** Proposed (Approved — Phased Across Phase 10 Layer A & Phase 13 `v2.6` Waves 13A..13D)
- **Date:** 2026-11-22
- **Scope:** `modules/accounting/**`, `modules/inventory/**`, `modules/pos/**`, `packages/database/**`, `apps/web-shell/**`
- **Related:** `ADR-001`, `ADR-007`, `ADR-008`, `ADR-009`, `ADR-015`, `ADR-016`

## Context
A systematic source-level audit of **ERPNext** (`D:\Brave Downloads\Gits\erpnext` — 21 modules, 500+ DocTypes, 190+ reports, POS JS controllers, and core `AccountsController` / `StockController` / `BOM` engines) benchmarked against **NexCore v2.5** (61 tables, 16 triggers, 35 accounts, 81 `defineAction` endpoints) confirmed that NexCore already outperforms ERPNext on database-enforced financial immutability (`16 SQLite Triggers`), milli-piaster recipe costing, offline-first latency (`~21ms`), Egyptian F&B controls (blind close, courier COD, VAT+service charge), and AI safety (`Dry-Run Proposal Gate`).

However, the audit identified two categories of high-value ERP gaps:
1. **Zero-Schema Gaps (Immediately Unlockable):** Capabilities where the 61-table schema or backend actions already exist, or where pure read reports / dry-run previews / POS UX features require zero DDL changes.
2. **Additive Schema Gaps (`v2.6`):** Mature ERP workflows (Submittable Draft→Submit→Cancel lifecycle, PO→GRN→Invoice 3-way matching, Batch/Expiry FEFO, Sub-Recipes/Batch Prep, Promotions/Loyalty Ledger, Year-End Closing, Cost Centers, Light HR, Custom Roles, ETA e-Receipt) that require additive SQLite migrations without altering historical `phase-0-accepted` through `phase-6-accepted` tags.

## Decisions

### Layer A — Immediate Zero-Schema Integration (Final Sprint — Preserves Exact 61-Table DDL)
1. **Unlock All Already-Built Backend Actions in the Espresso-Fiori UI:**
   - **Recipes & Modifiers Manager:** Full UI for `recipes`, `recipe_lines`, `modifier_groups`, `modifiers`, and `yield_factor_bps` with live milli-piaster food-cost and gross-margin calculation.
   - **F&B Dining Floor Plan & Split/Merge Check:** Visual table map (`dining_tables`), dine-in order lifecycle, item/seat split check, and table merge (active when `nexkitchen` is enabled).
   - **Courier COD Custody & Aggregator Reconciliation:** Dedicated screens for `driver_custody`, `courier_settlements`, automatic shortages, and `aggregator_settlements` (Talabat / Elmenus).
   - **Advanced Accounting Operations:** Manual Journal Entry form, Safe Transfer, Opening Balances wizard, Shift Z-Report / Handover / Tip Payouts, Audit Log Viewer, and Encrypted Backup `Verify & Restore`.

2. **ERPNext-Inspired Financial & Stock Intelligence Reports (Pure Read Queries on Existing 61 Tables):**
   - **Balance Sheet (الميزانية العمومية):** Assets = Liabilities + Equity (including live net P&L retained calculation), exportable to CSV/XLSX.
   - **General Ledger Detail (كشف حساب الأستاذ العام التفصيلي):** Filterable by account, branch, date range, and subledger party (`supplier`, `customer`, `courier`, `employee`, `bank`, `tax_authority`) with running balance.
   - **AR/AP Aging & Party Ledger Summary (أعمار الديون وكشف حساب الموردين والعملاء):** 0–30 / 31–60 / 61–90 / 90+ day buckets.
   - **Gross Profit & Item-Wise Margin Report (تحليل الربحية والهامش لكل صنف):** Inspired by ERPNext `gross_profit` & `item_wise_sales_register` (revenue, COGS, net margin %, contribution by category/branch).
   - **Stock Ledger & Stock-vs-GL Reconciliation Check:** Inspired by ERPNext `stock_ledger` and `stock_and_account_value_comparison` — continuously verifies 0-piaster parity between physical `stock_movements` valuation and `acc_1210` (`inventory_asset`) GL balance.
   - **POS Register & Payment Summary (`pos_register`):** Detailed shift/cashier/payment-mode audit report.

3. **Dry-Run Accounting & Stock Ledger Preview (`ledger_preview.js` Pattern):**
   - Leverage NexCore's existing `executeRegisteredAction(..., { dryRun: true })` to add a **"معاينة القيد وحركة المخزن" (Preview GL & Stock Impact)** button on Purchase Invoices, Stock Reconciliations, Manual Journals, Expenses, and Transfers before final submission.

4. **ERPNext POS & Warehouse UX Patterns (`pos_controller.js`, `barcode_scanner.js`, `stock_reconciliation`):**
   - **Hold / Park Cart (تعليق الفاتورة واسترجاعها)** for multi-customer cashier queues.
   - **Outdated Open Shift Warning** when a shift stays open past business day rollover.
   - **Auto-Fill Remaining Split Payment** on multi-tender checkouts (Cash + Card + InstaPay).
   - **Barcode Scan-Mode Stock Reconciliation (`scan_mode`)** + optional audio beep feedback on valid/invalid scans.
   - **Duplicate Draft/Transfer Guard (`draft_link_guard` pattern)** warning before creating duplicate supplier invoices or in-transit branch transfers.

### Layer B — Additive Schema `v2.6` Expansion (Post-V1 Launch, Forward-Only Migrations)
*All Layer B additions will be delivered via forward-only migrations (`v2.6+`), leaving `phase-0-accepted`..`phase-6-accepted` immutable and keeping all 16 existing financial/stock SQLite triggers intact:*
1. **Submittable Document Lifecycle (`docstatus: 0 Draft | 1 Submitted | 2 Cancelled`, `amended_from`):** Applied to Purchase Invoices, Manual Journals, Expenses, Stock Reconciliations, and Transfers so teams can draft, review, approve, cancel, and amend with full audit lineage.
2. **Full Procurement Cycle (`Material Request → Purchase Order → Goods Receipt Note → Purchase Invoice`):** 3-way quantity/price matching, automated low-stock Reorder Rules, and **Landed Cost Allocation** (shipping/customs distributed across received item valuation).
3. **Batch / Lot & Expiry Tracking (`FEFO`):** Batch IDs, manufacturing/expiry dates, automated FEFO deduction preference, and **Batch Expiry Alert Report** (critical for F&B perishables and retail expiry control).
4. **Multi-Level Sub-Recipes & Central Kitchen Batch Prep (`BOM + Prep Work Order`):** Recursive semi-finished items (e.g., 5kg house sauce prepped centrally, consumed in grams across menu recipes) with process-loss tracking.
5. **Promotions, Pricing Rules, Coupons & Loyalty Ledger:** Time-bound rules, buy-X-get-Y combos, coupon codes with usage limits, and a real double-entry Loyalty Point earning/redemption ledger.
6. **Enterprise Accounting Upgrades:** Hierarchical Chart of Accounts (`parent_account_id`), Fiscal Year & **Period Closing Voucher** (auto-sweeping P&L to `retained_earnings`), **Cost Centers / Accounting Dimensions**, **Cash Flow Statement**, and **Bank / Card Settlement Reconciliation**.
7. **First-Class SQL Tables for Transfers & Proposals:** Graduate Milestone 1 `settings` JSON blobs (`stock_transfers`, `ai_proposals`) into normalized SQL tables with foreign keys and indexes.
8. **Light HR, Custom Roles, Multi-UOM & ETA e-Receipt:** PIN-based attendance clock-in/out + advances/payroll run; user-defined RBAC roles (removing the fixed 7-role `CHECK` constraint); general multi-UOM conversion table; and live **Egyptian ETA e-Receipt** signing/submission (`orders.tax_sync_status`).

### Explicitly Excluded ERPNext Scope (Anti-Bloat Guardrail)
To keep NexCore fast, offline-first, and focused on Retail & F&B SMEs, we explicitly **exclude** ERPNext modules that add complexity without domain fit: Subcontracting, Plant Floor / Workstations / Job Cards, Projects & Timesheets, Telephony / Call Popups, Shareholding, Dunning, and Complex Multi-Currency FX Revaluation in V1.

## Consequences
- NexCore captures the highest-leverage 20% of ERPNext's 15 years of ERP battle-testing that delivers 80% of real operational value for Egyptian Retail and F&B operators.
- Layer A ships immediately inside the Final Sprint with **zero risk to the 61-table schema or cryptographic phase signoffs**.
- Layer B gives a disciplined, non-bloated `v2.6` roadmap for scaling from single-shop SMEs to multi-branch chains and central commissaries.
