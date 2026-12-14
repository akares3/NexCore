# Delta Spec: COA Hierarchy, Cost Centers & Fiscal Years / Period Closing

## Requirements

### Requirement: Hierarchical Chart of Accounts (`parent_account_id`, `is_group`)
`accounts` SHALL support `parent_account_id` and `is_group` (`0` = posting leaf, `1` = group folder). All 35 baseline `system_role` leaf accounts SHALL remain active under ERPNext-aligned parent groups, alongside leaf account `1220` (`system_role = 'stock_in_transit'`).

#### Scenario: Blocking direct posting to a group account
- **WHEN** any journal entry line targets an account with `is_group = 1`
- **THEN** `postBalancedJournalEntry` and `postBalancedInventoryJournalEntry` SHALL reject the transaction with `GROUP_ACCOUNT_POSTING_FORBIDDEN`

#### Scenario: Creating a child account
- **WHEN** an Owner (or user delegated `erp.coa.manage`) calls `accounting.account.create`
- **THEN** the parent account SHALL exist with `is_group = 1` and matching `account_type`, and circular parent chains SHALL be rejected

### Requirement: Optional Cost Centers with Automatic Branch Default
`cost_centers` SHALL seed one default active cost center per branch (and auto-provision one on `inventory.branch.setup`). Every `journal_lines` row SHALL record `cost_center_id`, automatically defaulting to the entry branch's default cost center when omitted so POS cashiers have zero extra prompts.

#### Scenario: Filtering P&L by Cost Center
- **WHEN** an authorized user queries `accounting.reports.pnl` with `cost_center_id`
- **THEN** only journal lines matching that cost center (or its subtree when a group cost center is passed) SHALL be aggregated

### Requirement: Fiscal Years, Period Closing Voucher (`3030`) & Safe Owner-PIN Reopen
`fiscal_years` SHALL enforce non-overlapping date ranges and auto-create a default calendar year (`YYYY-01-01`..`YYYY-12-31`) when needed while supporting custom fiscal years. Submitting a `period_closing_vouchers` record SHALL verify `Stock-vs-GL Parity = 0` piasters and sequential order, then close all P&L accounts (`4xxx/5xxx/6xxx`) grouped by `(account_id, cost_center_id)` into `3030 retained_earnings`. Reopening a closed period via `accounting.period.reopen` SHALL require `owner` role + valid `Owner PIN` + mandatory `reason`, SHALL reject if any later period or closing voucher is closed, SHALL post a clean reversal GL entry for any closing journal entry, and SHALL record full details in `audit_logs`.
