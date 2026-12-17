# ADR-025: Phase 14 — NexCustody, Non-POS NexBooks Foundations & Manual Plugin Architecture

## Status
Accepted (Phase 14 — `Protected Track`)

## Context
Previously, several core accounting workflows (expenses in `AccountingPage`, payment entries, safe transfers, Dashboard KPIs, and AwesomeBar enrichment) implicitly assumed an active `NexCash (POS)` shift or hardcoded the 5 cash-drawer/safe roles. Additionally, the UI bundled sector Presets instead of allowing pure Manual Mode toggle control, and `NexCustody` (`nexcore.plugin.nexcustody`) was marked `coming_soon`.

## Decision
1. **Additive `v2.7` Schema (`user_version = 4`)**:
   - Preserve all 61 base tables, 16 baseline triggers, 35 original system accounts, 7 roles, 66 base permissions, and `v2.6` tables intact.
   - Add forward-only columns (`branches.operational_day_cutoff_time`, `payment_entries.paid_account_id`) and 8 additive tables (`backoffice_expenses`, `supplier_bills`, `supplier_bill_lines`, `supplier_bill_payment_allocations`, `fixed_assets`, `custody_wallets`, `custody_revenue_sources`, `custody_transactions`).
   - Seed Fixed Assets hierarchy (`1500`..`1540`), Employee Advances (`1150`), Owner Financing Payable (`2050`), and Operating Miscellaneous Revenue (`4070`).
2. **Shift-Free & Arbitrary-Account `NexBooks` Foundations**:
   - Add `accounting.backofficeExpense.*`, `accounting.supplierBill.*` (non-stock services/contracting/fixed assets reconciled into GL `2010` and `15xx`), `accounting.fixedAsset.*`, and `accounting.branchCutoff.*`.
   - Upgrade `safe.transfer`, `paymentEntry.*`, `party.statement`, and `reports.builtin.aging` to support any cash/bank/custody leaf COA account and non-stock `supplier_bills`.
3. **Official Ninth Plugin — `NexCustody` (`nexcore.plugin.nexcustody`)**:
   - Implement all 15 `custody.*` actions using the unified ledger bridge (`accounting.account.create`, `accounting.journal.postFromPlugin`, `accounting.paymentEntry.*`, `accounting.fixedAsset.*`) inside `defineAction` nested `SAVEPOINT` transactions with zero direct protected SQL writes.
   - Enforce `Owner PIN` on `custody.ownerFinancing.record` (`2050`), optional per-wallet `allow_negative` guards, and reversal-only cancellations (`docstatus = 2`).
4. **Pure Manual Plugin Mode & Adaptive Non-POS Shell**:
   - Remove the sector Presets grid from `SettingsPage`; fresh installs start with all 9 official plugins active and individually toggleable via `Developer PIN`.
   - Adapt `DashboardPage`, `AccountingPage`, and `App.tsx` AwesomeBar when `NexCash`/`NexKitchen` are disabled (`0` HTTP `403` errors).
5. **General Onboarding Importer Expansion**:
   - Support 5 optional Excel sheets (`الحسابات`, `الخزائن_والعهد`, `مصادر_الإيراد`, `الأصول_الثابتة`, `أرصدة_الموردين`) idempotently with zero project-specific hardcoding.

## Consequences
- Any service, contracting, property-management, entertainment, or hybrid F&B business can run full accounting, custody settlement, non-stock AP/assets, and operational revenue tracking in NexCore with or without `NexCash (POS)`.
- `packages/nexpilot/**` remains untouched/frozen until post-`.exe` packaging in Phase 15+.
