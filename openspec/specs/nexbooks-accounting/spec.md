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

### Requirement: ERPNext Layer A Financial Reports & Ledger Preview *(Planned — Phase 10)*
- **`Phase 10`:** Add read-only reports (`Balance Sheet`, `GL Detail`, `AR/AP Aging`, `Gross Profit by Item`, `Stock-vs-GL Parity`, `POS Register`), UI for manual journals/safe transfers/opening balances, `Audit Log Viewer`, and **`Ledger Preview`** (`dryRun: true`) prior to posting.
- **`Phase 12` (`v2.6`):** Additive forward-only migrations for `Period Closing Voucher`, `Cost Centers`, bank reconciliation, and `ETA e-Receipt`.
