# ERPNext Layer A Operational Screens, Ledger Preview & POS/Stock UX Specification

## Purpose
Define the Phase 10 operational tabs unlocked across existing plugins (`NexBooks`, `NexStock`, `NexKitchen`, `NexCash`, `Kernel Settings`), Dry-Run Ledger Preview, RBAC enforcement for sensitive financial actions, and POS/Stock UX productivity patterns.

## Requirements

### Requirement: Dry-Run Accounting & Stock Ledger Preview (`ledger_preview`)
Before submitting a Manual Journal, Safe Transfer, Expense, Supplier Purchase, Stock Reconciliation, or Branch Transfer, authorized users SHALL be able to invoke **معاينة القيد (`Preview Ledger`)** via `dryRun: true` (`accounting.ledgerPreview`).

#### Scenario: Previewing a Purchase Invoice does not mutate SQLite
- **WHEN** an accountant previews a supplier purchase with VAT input before confirmation
- **THEN** the system SHALL return balanced preview journal lines (`SUM(debit) === SUM(credit)`) and expected stock movement deltas while committing **zero** rows to `purchase_invoices`, `stock_movements`, or `journal_entries`

### Requirement: Sensitive Financial Operations RBAC & Audit Attribution
- **Manual Journal Entry (`accounting.journal.post`) & Safe Transfer (`accounting.safe.transfer`):** SHALL be restricted to `owner` and `accountant` (`manager` and `cashier` blocked `403 RBAC_DENIED`), MUST require balanced integer piasters (`SUM(debit) === SUM(credit) > 0`), and MUST reject closed accounting periods.
- **Opening Balances (`accounting.openingBalance.set`):** SHALL be restricted to `owner` ONLY and SHALL require valid `owner_pin` re-verification on the HTTP endpoint (`403 OWNER_PIN_REQUIRED` otherwise).
- **Audit Log Viewer (`GET /api/audit` -> `core.audit.list`):** SHALL be read-only for `owner` and `accountant` (all accessible branches) and `manager` (strictly filtered to their own `branch_id`); `cashier` SHALL be blocked (`403 RBAC_DENIED`).

#### Scenario: Branch Manager attempts Opening Balance or cross-branch Audit Log read
- **WHEN** a `manager` calls Opening Balances or requests `GET /api/audit?branch_id=other_branch`
- **THEN** the server SHALL reject the request with HTTP `403`

### Requirement: Unlocked Operational Tabs Inside Owning Plugins (Zero Sidebar Bloat)
All operational screens SHALL execute 100% through registered `defineAction` endpoints and respect plugin toggles (`403 PLUGIN_DISABLED`):
1. **Recipes & Modifiers (`NexStock`):** Manage `recipes`, `recipe_lines`, `yield_factor_bps`, `modifier_groups`, and `modifiers` with live milli-piaster food-cost and gross-margin display.
2. **Dining Floor Plan & Split/Merge (`NexKitchen`):** Manage `dining_tables`, open dine-in orders, split check, and merge tables — hidden in UI and blocked (`403 PLUGIN_DISABLED`) when `nexcore.plugin.nexkitchen` is disabled.
3. **Courier COD Custody & Aggregator Settlements (`Orders` tab gated by `NexKitchen`):** Assign courier, settle COD custody, record automatic shortages (`acc_1130`), and reconcile aggregator settlements (`acc_1120` / `acc_6020`), strictly hidden and blocked (`403 PLUGIN_DISABLED`) when `nexcore.plugin.nexkitchen` is disabled.
4. **Shift Z-Report, Handover & Tip Payout (`NexCash`):** View/print Shift Z-Report (`pos.shift.zReportSummary`), record Z-report, handover shift, and pay out tips (`acc_2030`) while strictly preserving Blind Close masking for `cashier` on open shifts.

### Requirement: ERPNext POS & Stock UX Productivity Patterns
1. **Hold / Park Cart (`F4`):** Cashiers SHALL be able to hold up to 10 carts locally on their terminal and restore them intact; held carts SHALL clear automatically when the shift closes.
2. **Aged Open Shift Warning:** Whenever an open shift's age exceeds **18 hours**, `PosPage` and `ShiftsPage` SHALL display a clear, non-blocking warning banner (AR/EN) without halting checkout.
3. **Auto-Fill Remaining Split Payment:** In multi-tender checkout, clicking the remaining-amount helper SHALL fill the exact unpaid piaster remainder into the active payment line.
4. **Barcode Scan-Mode Stock Reconciliation:** `StockPage` reconciliation SHALL support continuous barcode scan increments with optional local audio feedback (Web Audio API, 100% offline).
5. **Duplicate Invoice & In-Transit Transfer Guard:** Before creating a supplier purchase or dispatching a branch transfer, `inventory.duplicateGuard.check` SHALL warn if an identical supplier invoice number or matching in-transit transfer already exists.
