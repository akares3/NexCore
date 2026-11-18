# ADR-008: Integer 5-Step VAT Engine, Cash Rounding, Period Lock & Offline XLSX Export

- **Status:** Accepted (Final)
- **Date:** 2026-11-18
- **Scope:** `modules/accounting/src/tax-and-rounding.ts`, `modules/accounting/src/export-engine.ts`, `modules/accounting/src/actions/accounting-actions.ts`

## Context
NexCore ERP requires exact double-entry accounting across 35 seeded system roles with strict offline determinism (zero external runtime network or npm dependencies for spreadsheet exports), exact piaster arithmetic without floating-point drift, immutability enforced both by SQLite triggers and action validation, and cross-period reversal support after monthly period close.

## Decisions
1. **Integer-Only 5-Step Tax & Service Pipeline (`calculateFiveStepTaxAndService`):**
   - Step 1 extracts pre-tax net subtotal using basis-points integer division `Math.round((gross * 10000) / (10000 + tax_rate_bps))` when `price_includes_tax = 1` (or accepts explicit pre-tax net).
   - Step 2 subtracts invoice discount to yield `net_after_discount`.
   - Step 3 applies `service_charge_bps` strictly when `service_charge_scope = 'dine_in'` and `order_type = 'dine_in'`.
   - Step 4 applies `tax_rate_bps` to `net_after_discount + service_charge_piasters`.
   - Step 5 sums `net_after_discount + service_charge + vat` (plus optional delivery fee). On a `10000` net dine-in check with `12%` service and `14%` VAT, service = `1200`, VAT = `1568`, total = `12768` piasters.
2. **Invoice-Level Half-Up Cash Rounding (`applyInvoiceCashRounding`):**
   - Applied once on the final invoice total using pure integer modulo remainder (`rem * 2 >= step`) rather than per-line rounding.
   - Any non-zero delta between rounded cash collected and invoice total posts to `rounding_gain_loss` (`acc_6040`) to keep every journal entry strictly balanced (`SUM(debit) === SUM(credit)`).
3. **Drawer Expense Cap Governance:**
   - Expenses funded from `cash_drawer` exceeding `branches.drawer_expense_max_piasters` (`50000` piasters) reject unconditionally unless `approved_by_user_id` resolves to an active `owner` or `manager` user.
4. **Closed-Period Enforcement + Cross-Period Refunds:**
   - Period resolution binds entries to `(branch_id, year, month)` in `accounting_periods` without bypassing `journal_entries` insertion, allowing SQLite trigger `trg_journal_entries_closed_period` to abort direct inserts/posts to closed periods.
   - Refund/reversal entries carrying `reversal_of_entry_id` post into a subsequent `'open'` period while leaving the original entry untouched in its closed period.
5. **100% Offline CSV & OOXML `.xlsx` Generation (`export-engine.ts`):**
   - Zero third-party spreadsheet packages or remote calls.
   - CSV writes RFC 4180 UTF-8 text.
   - XLSX constructs a standard PKZIP 2.0 archive compressed via Node built-in `zlib.deflateRawSync` with IEEE CRC32 checksums (`[Content_Types].xml`, `_rels/.rels`, `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/worksheets/sheet1.xml` using `inlineStr` and numeric cells), accompanied by `readExportedXlsxRows` for self-verification.

## Consequences
- Zero external runtime dependencies or binary blobs are introduced.
- Every accounting action validates chart integrity across all 35 `accounts.system_role` rows, writes balanced `journal_entries`/`journal_lines`, respects `idempotency_key` + `--dry-run`, and is exposed uniformly across CLI and MCP.
