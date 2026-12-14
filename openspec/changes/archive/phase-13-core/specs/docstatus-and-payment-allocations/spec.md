# Delta Spec: Document Lifecycle (`docstatus 0/1/2` + `amended_from`) & AR/AP Payment Allocations

## Requirements

### Requirement: ERPNext Document Lifecycle with Immutable Ledger Reversals
Purchase Invoices, Expenses, Stock Counts, Manual Journal Vouchers (`journal_vouchers`), and Stock Transfers SHALL support `docstatus` (`0` Draft, `1` Submitted, `2` Cancelled) and `amended_from`.
- Draft (`0`) SHALL post zero GL entries and zero stock movements.
- Default operational actions SHALL submit immediately (`docstatus = 1`) unless `save_as_draft: true` is passed.
- Cancelling (`docstatus = 2`) SHALL require `owner` or `erp.document.cancel` delegation + non-empty `cancel_reason`, SHALL verify the target period is open, and SHALL append exact reversal `journal_entries` (`reversal_of_entry_id`) and reversal `stock_movements` (`void_of_movement_id`) without ever updating or deleting append-only ledger rows or altering the 16 SQLite triggers.
- Amending (`amended_from`) SHALL require `owner` or `erp.document.amend` delegation, SHALL only accept a `docstatus = 2` source document, and SHALL produce a new `docstatus = 0` draft referencing the cancelled source.

### Requirement: Credit AR/AP & Multi-Invoice Payment Allocations (`payment_entries`)
Credit sales creating `1140 customer_receivable` SHALL require a registered `customer_id` and `owner` or `erp.credit.sale` delegation. `payment_entries` + `payment_entry_references` SHALL allow allocating a single `pay` (supplier) or `receive` (customer) voucher across one or more submitted invoices plus optional unallocated advance, enforcing `SUM(allocated_piasters) <= paid_amount_piasters` and `allocated_piasters <= invoice_outstanding`. Cancelling a submitted Payment Entry SHALL reverse its GL entry and restore each allocated invoice's outstanding balance atomically. AR/AP Aging and Party Statement SHALL reconcile to `0` piaster variance against GL `1140` and `2010`.

### Requirement: Owner-First Delegatable Permissions (`user_delegated_permissions`)
All Phase 13 sensitive capabilities SHALL default to `owner`-only. Only an active `owner` SHALL grant or revoke user-level capability delegations via `core.permission.grant` and `core.permission.revoke` (recorded in `audit_logs`). `ai_agent` SHALL remain strictly read-only regardless of delegations.
