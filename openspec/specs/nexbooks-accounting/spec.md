# NexBooks Accounting, Tax & Offline Financial Reporting Specification

## Purpose
Define integer-exact (`piasters` / `milli-piasters`) double-entry ledger integrity, Egyptian 5-step VAT calculation, drawer expense caps, period closing, and offline `XLSX`/`CSV` reporting.

## Requirements

### Requirement: Zero Floating-Point Drift & Balanced Journal Invariant
All currency values SHALL be stored as `INTEGER` piasters (with `milli-piasters` and remainder carry-forward for recipe unit costing). Every posted journal entry SHALL balance `SUM(debit_piasters) = SUM(credit_piasters)` across the 35 protected chart-of-accounts rows.

#### Scenario: Sale, refund, purchase, or transfer shortage posts to ledger
- **WHEN** an inventory or POS financial event completes
- **THEN** its GL journal lines SHALL balance to `0` piaster variance inside the exact SQLite transaction as the operational mutation

### Requirement: Role-Restricted Accounting Access & Offline Exports
Only `owner`, `manager`, and `accountant` roles SHALL access `/api/accounting/overview` and `/api/accounting/export` (`format=xlsx|csv`), with `cashier` strictly blocked (`403`) and download headers sanitized (`Content-Disposition`).

#### Scenario: Accountant exports offline XLSX workbook
- **WHEN** an authenticated accountant requests `/api/accounting/export?format=xlsx`
- **THEN** the server SHALL generate an offline binary XLSX (`PK` header) containing Trial Balance, P&L, VAT summary, and GL data

### Requirement: Unified Plugin Ledger Bridge (`accounting.journal.postFromPlugin`) *(Signed — `phase-9-accepted`)*
External and generated plugins SHALL NEVER write directly to protected SQLite accounting tables (`journal_entries`, `journal_lines`). All plugin-originated financial postings SHALL go exclusively through `accounting.journal.postFromPlugin`, verifying that the source plugin is installed and enabled for the target branch (`PLUGIN_NOT_ENABLED` otherwise), validating every account against the protected 35-account COA, enforcing integer `piasters` with `SUM(debit_piasters) = SUM(credit_piasters) > 0`, honoring closed fiscal period triggers and `idempotency_key`, and recording `source_plugin_id` (`reference_type = 'plugin'`) in `audit_logs`.

### Requirement: ERPNext Layer A Financial Reports, Dry-Run `Ledger Preview` & Sensitive Accounting Ops *(Signed — `phase-10-accepted`)*
- **Dry-Run `Ledger Preview` (`accounting.ledgerPreview` via `onBeforeDryRunRollback`):** Authorized users can simulate Manual Journals, Safe Transfers, Expenses, Purchases, Stock Reconciliations, and Branch Transfers inside an automatically rolled-back SQLite transaction (`dryRun: true`) returning exact balanced GL journal lines (`SUM(debit) === SUM(credit)`) and stock deltas with zero DB mutations, strictly enforcing actor role and cross-branch containment (including nested `payload` targets).
- **Sensitive Accounting Operations RBAC & Owner PIN:** `accounting.journal.post` and `accounting.safe.transfer` enforce `owner` / `accountant` RBAC in handlers, HTTP endpoints, and `ProposalGate` (`owner`-only approval); `accounting.openingBalance.set` is restricted exclusively to `owner` with mandatory direct `Owner PIN` re-verification (`403 OWNER_PIN_REQUIRED`) and is blocked from AI/MCP proposals.
- **Branch-Scoped Audit Log Viewer (`GET /api/audit` / `core.audit.list`):** Read-only for `owner` and `accountant` (company-wide), strictly scoped to `actor.branch_id` for `manager` (even when `branch_id` is omitted via `POST /api/action`), and forbidden (`403`) for `cashier`.
- **ERPNext Layer A Analytical Reports:** Delivered via the 8th official plugin [`nexreports-analytics`](../nexreports-analytics/spec.md).
- **Phase 12 VAT, Closing & Control-Account Hardening *(Signed — `phase-12-accepted` — `ADR-023`)*:** `accounting.reports.vat` defaults `year`/`month` to current month with non-overlapping period/date filters; `accounting.reports.balances` supports `exclude_closing` (`include_closing: false`) alongside default post-closing Trial Balance; `accounting.journal.post` protects control accounts (`1210`, `2010`, `1140`) on manual entries while preserving reversals and subledger posts; `accounting.expense.record` enforces `approved_by_user_id !== shift.cashier_user_id`.
- **`Phase 13` (`v2.6` Waves `13A`–`13C` — Planned):** Additive forward-only migrations for `Period Closing Voucher`, `Cost Centers`, `1220 stock_in_transit`, bank reconciliation, and `V1.1` `ETA e-Receipt`.
