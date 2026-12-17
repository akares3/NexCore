# Delta Spec: NexCustody Official Plugin (`nexcore.plugin.nexcustody`)

## ADDED Requirements

### Requirement: 9th Official Built-in Plugin Lifecycle & Ledger Boundary
`nexcore.plugin.nexcustody` SHALL be registered as the 9th official built-in plugin (`availability: 'builtin'`, `requires: ['nexcore.plugin.nexbooks']`, `action_prefixes: ['custody.']`), enforcing `Developer PIN`, offline Ed25519 licensing, and `403 PLUGIN_DISABLED` across HTTP, CLI, and MCP when disabled. All GL postings SHALL execute exclusively through `accounting.journal.postFromPlugin` (`0` piaster variance) and all COA child accounts through `accounting.account.create`.

### Requirement: Safes, Personal Custodies & Negative Balance Governance
`custody.wallet.{create,update,list}` SHALL create main safes, sub-safes, and personal custody holders each linked to an isolated child leaf account under `1001` or `1100`. Custody wallets SHALL allow negative balances by default (`allow_negative = 1`) to support out-of-pocket spending, while enforcing `INSUFFICIENT_CUSTODY_BALANCE` when `allow_negative = 0`. `custody.transfer.record` SHALL transfer funds between wallets with zero P&L impact.

### Requirement: 4-Mode Custody Spend, Employee Advances & Reversal-Only Cancellations
`custody.spend.record` SHALL support `expense`, `fixed_asset`, `supplier_payment` (via `accounting.paymentEntry.create` on `2010`), and `employee_advance` (via `1150 employee_advances`, isolated from supplier subledgers), alongside `custody.advance.recover`. `custody.transaction.cancel` SHALL NEVER delete rows and SHALL post immutable reversal GL entries (`docstatus = 2`).

### Requirement: Owner Financing (`Owner PIN`) & Non-POS Daily Revenue with Cutoff
`custody.ownerFinancing.record` SHALL post `2050 owner_financing_payable` inflows/outflows strictly gated on `owner`/delegated RBAC and live `Owner PIN` (`403 OWNER_PIN_REQUIRED`). `custody.revenueSource.*` and `custody.revenue.record` SHALL record non-POS revenues per source/tenant (`4xxx`) into any wallet, computing default `operational_date` from `branches.operational_day_cutoff_time`.

### Requirement: Printable Custody Settlement Report (`custody.report.settlement`)
`custody.report.settlement` SHALL calculate opening balance + inflows by source - outflows by category/subcategory + running-balance transaction ledger = closing balance matching the wallet's COA GL account balance to `0` piaster variance.
