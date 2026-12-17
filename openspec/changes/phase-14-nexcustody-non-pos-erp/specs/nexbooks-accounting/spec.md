# Delta Spec: NexBooks Non-POS Accounting Upgrades

## ADDED Requirements

### Requirement: Shift-Free Back-Office Expenses (`backoffice_expenses`)
`accounting.backofficeExpense.{create,submit,cancel,amend,list}` SHALL allow authorized users (`owner`, `accountant`, or delegated `manager`) to record operational and administrative expenses WITHOUT requiring `NexCash` or an open POS shift, selecting any active non-group expense account (`6xxx`) and any active non-group cash/bank/custody asset account (`1001`/`1100` subtree). Every entry SHALL enforce integer `piasters`, closed-period locks, `docstatus 0/1/2` + `amended_from`, and immutable GL reversals (`reversal_of_entry_id`).

### Requirement: Non-Stock Supplier Bills & Fixed Asset Register (`supplier_bills`, `fixed_assets`)
`accounting.supplierBill.{create,submit,cancel,amend,list}` SHALL operate independently of `NexStock` inside `NexBooks`, supporting `service_expense` (`6xxx`) and `fixed_asset` (`15xx` + automatic `fixed_assets` row creation) lines plus optional input VAT (`1310`), crediting `2010 supplier_payable` with `subledger_entity_type = 'supplier'`. `accounting.party.statement`, `ar_ap_aging`, and `accounting.paymentEntry.*` SHALL unify `purchase_invoices` and `supplier_bills` to `0` piaster variance against GL `2010`.

### Requirement: Arbitrary Cash/Bank/Custody Accounts on Transfers & Payment Entries
`accounting.safe.transfer` and `accounting.paymentEntry.{create,submit,cancel,amend}` SHALL accept any active non-group cash/bank/custody leaf account (`from_account_id`, `to_account_id`, `paid_account_id`) while preserving backward compatibility with legacy 5-role tenders and blocking `is_group = 1` accounts.
