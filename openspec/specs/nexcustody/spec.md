# NexCustody Official Plugin Specification (`nexcore.plugin.nexcustody`)

## Purpose
Define independent, plugin-isolated management of safes, personal custody wallets, inter-wallet transfers, 4-mode custody spending, employee advances, non-POS revenue sources with operational day cutoff, Owner Financing (`Owner PIN`), immutable reversal-only cancellations, and printable Custody Settlement reports integrated with `NexBooks`.

## Requirements

### Requirement: 9th Official Built-in Plugin Lifecycle & Ledger Boundary *(Signed — `phase-14-accepted` — `ADR-025`)*
`nexcore.plugin.nexcustody` SHALL be registered as the 9th official built-in plugin (`availability: 'builtin'`, `requires: ['nexcore.plugin.nexbooks']`, `action_prefixes: ['custody.']`), enforcing `Developer PIN`, offline Ed25519 licensing, cross-branch ownership isolation (`403 CROSS_BRANCH`), and `403 PLUGIN_DISABLED` across HTTP, unified `/api/action`, CLI, and MCP (`15` `custody.*` actions) when disabled. All GL postings SHALL execute exclusively through `accounting.journal.postFromPlugin` (`0` piaster variance) and all COA child accounts through `accounting.account.create`.

### Requirement: Safes, Personal Custodies & Negative Balance Governance *(Signed — `phase-14-accepted`)*
`custody.wallet.{create,update,list}` SHALL create main safes, sub-safes, and personal custody holders each linked to an isolated child leaf account under Cash/Banks (`1001`) or Custody (`1100`), optionally accepting atomic `Owner PIN`-gated opening balances (`accounting.openingBalance.set`) inside the same transaction. Custody wallets SHALL allow negative balances by default (`allow_negative = 1`) to support out-of-pocket spending, while enforcing `INSUFFICIENT_CUSTODY_BALANCE` when `allow_negative = 0`. `custody.transfer.record` SHALL transfer funds between wallets within the branch with zero P&L impact.

### Requirement: 4-Mode Custody Spend, Employee Advances & Reversal-Only Cancellations *(Signed — `phase-14-accepted`)*
`custody.spend.record` SHALL support `expense`, `fixed_asset`, `supplier_payment` (via `accounting.paymentEntry.create` on `2010`), and `employee_advance` (via `1150 employee_advances`, isolated from supplier subledgers), alongside `custody.advance.recover`. `custody.transaction.cancel` SHALL NEVER delete rows and SHALL post immutable reversal GL entries (`docstatus = 2`).

### Requirement: Owner Financing (`Owner PIN`) & Non-POS Daily Revenue with Cutoff *(Signed — `phase-14-accepted`)*
`custody.ownerFinancing.record` SHALL post `2050 owner_financing_payable` inflows/outflows strictly gated on `owner`/delegated RBAC, live `Owner PIN` (preferring active logged-in owner `ctx.actorId` with progressive lockout persistence), and direct-only MCP/proposal exclusion (`403 OWNER_PIN_REQUIRED`). `custody.revenueSource.*` and `custody.revenue.record` SHALL record non-POS revenues per source/tenant (`4xxx`) into any wallet, computing default `operational_date` from `branches.operational_day_cutoff_time`. `custody.summary.read` SHALL report monthly operating revenue, OpEx, and net operating profit excluding period-closing journal entries (`period_close`, `period_closing_voucher`, and their reversals).

### Requirement: Printable Custody Settlement Report (`custody.report.settlement`) *(Signed — `phase-14-accepted`)*
`custody.report.settlement` SHALL calculate opening balance + inflows by source - outflows by category/subcategory + direct GL adjustments + running-balance transaction ledger = closing balance matching the wallet's COA GL account balance to `0` piaster variance.

### Requirement: NexPilot Dry-Run Proposal Safety & Flexible Owner Delegation
All `custody.*` write actions SHALL execute inner `NexBooks` calls inside the enclosing outer `dryRun` transaction/savepoint rollback (`dryRun: false` on nested calls) so `NexPilot` dry-run previews validate SQLite foreign keys with `0` persisted rows prior to PIN approval. `custody.ownerFinancing.record`, `accounting.openingBalance.set`, `custody.wallet.create` (with non-zero opening balance), `accounting.journal.post`, and `accounting.safe.transfer` SHALL be proposable and PIN-approvable through `NexPilot` exclusively by the active `owner` or a user explicitly granted both `nexpilot.proposal.approve` (or `manager` role for approve) and the matching capability (`erp.owner.financing`, `erp.opening.balance`, `erp.fiscal.manage`, `erp.payment.entry`), rejecting plaintext credential fields inside proposal payloads; external MCP proposals without human delegation SHALL remain denied (`-32003`).
