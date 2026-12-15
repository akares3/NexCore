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
- **Phase 13-Core ERPNext Accounting Foundations *(Signed — `phase-13-accepted` — `ADR-024`, `v2.6` Additive Migrations)*:**
  - **COA Hierarchy (`parent_account_id`, `is_group`, `1220 stock_in_transit`):** Group accounts roll up child leaf balances via `accounting.account.tree`; `accounting.account.create` (`erp.coa.manage`) validates group parent & matching type; direct GL posting to `is_group = 1` is rejected (`GROUP_ACCOUNT_POSTING_FORBIDDEN`).
  - **Optional Cost Centers (`cost_centers`, `journal_lines.cost_center_id`):** Every branch auto-provisions a default cost center (`cc_<branch_id>`); `journal_lines.cost_center_id` auto-fills silently from branch default when omitted (zero cashier friction) and filters `accounting.reports.pnl` by cost center or subtree.
  - **Document Lifecycle (`docstatus 0/1/2` + `amended_from`):** Instant Submit remains default with optional `save_as_draft: true`; Expenses (`expenses`) and Manual Journal Vouchers (`journal_vouchers`, keeping `journal_entries` append-only) support `submit`, `cancel` (immutable reversal GL via `reversal_of_entry_id`, open-period guard), and `amend` (`amended_from`). Shift cash math, outbox reconciliation, Owner Dashboard, and custom expense reports filter strictly on active submitted expenses (`docstatus = 1`).
  - **Credit AR/AP & Payment Allocations (`payment_entries`, `payment_entry_references`):** Credit sales on `1140` require registered `customer_id` (`CREDIT_SALE_REQUIRES_CUSTOMER`) + `erp.credit.sale`; `accounting.paymentEntry.{create,submit,cancel,amend,list}` allocates single supplier/customer payments across multiple invoices + unallocated advances with atomic cancellation restoration, and `accounting.party.statement` + `ar_ap_aging` reconcile to `0` piaster variance against GL `1140` and `2010`.
  - **Fiscal Years, Period Closing Voucher (`3030`) & Safe Owner-PIN Reopen:** Non-overlapping `fiscal_years` (auto calendar year + custom years via `accounting.fiscalYear.{create,list}`); `accounting.periodClosing.{create,submit,cancel,list}` enforces sequential closing (`PREVIOUS_PERIOD_NOT_CLOSED`) and `Stock-vs-GL = 0`, closing P&L dimension-wise by `(account_id, cost_center_id)` into `3030 retained_earnings`; `accounting.period.reopen` and `accounting.periodClosing.cancel` enforce live `Owner PIN` (`verifyDbUserPinWithLockout`), sequential future-period guards (`FUTURE_PERIOD_OR_PCV_CLOSED`), clean `3030` GL reversal, and full `audit_logs`.
- **Station 3 Back-Office UI Completion *(Fast Track above `phase-13-accepted`)*:**
  - `AccountingPage` dynamically displays the live Trial Balance account count (`overview.balances.accounts.length`), wires `accounting.journalVoucher.{list,create,submit,cancel,amend}` with Draft/Submit/Cancel/Amend workflow, and exposes optional `cost_center_id` selection across Expenses, Payment Entries, and Manual Journal Vouchers.
  - `PurchasesPage` renders human-readable duplicate invoice alerts without exposing internal system error codes (`SIMILAR_SUPPLIER_INVOICE_EXISTS`).
