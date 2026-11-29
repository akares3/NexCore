# ADR-009: POS Void-Stage Derivation, Split/Merge Exclusion, COD Lifecycle & CloseBlind Guards

- **Status:** Accepted (Final)
- **Date:** 2026-11-19
- **Scope:** `modules/pos/src/helpers.ts`, `modules/pos/src/shift-math.ts`, `modules/pos/src/actions/*.ts`

## Context
NexCore POS and KDS operate offline-first with strict double-entry integrity (`@nexcore/accounting`), recipe-level costing (`@nexcore/inventory`), and SQLite triggers protecting payment immutability, COD settlement integrity, and same-method refunds. Operational actions must prevent gaming (manual `void_stage`, silent discount cap bypass, double-counted split parents, or closing shifts with unsettled delivered COD / unresolved financial outbox events).

## Decisions
1. **Automatic `void_stage` Derivation (`deriveVoidStage`):**
   - `pos.order.voidItem` and `pos.order.voidOrder` explicitly reject any manual `void_stage` field in input validation (`MANUAL_VOID_STAGE_FORBIDDEN`).
   - `deriveVoidStage` inspects target `order_items.sent_to_prep` and `kds_ticket_items.status`:
     - Any line `'served'` yields `'served'`.
     - Any line with `sent_to_prep = 1` or KDS status in `('queued', 'firing', 'ready')` yields `'after_prep'`.
     - Unfired lines yield `'before_prep'`.
   - Voids with `void_stage !== 'before_prep'` require active `owner` or `manager` approval (`approved_by_user_id`), matching `order_voids` SQLite CHECK constraints.

2. **`'split_parent'` and `'merged'` Revenue Exclusion & Line-Level Tax Snapshots:**
   - `pos.order.splitCheck` marks the original parent order `status = 'split_parent'` (`amount_due_piasters = 0`), frees any occupied table, and creates open child orders whose totals sum exactly to the parent invoice.
   - `pos.order.mergeOrders` / `mergeTables` mark source orders `status = 'merged'` linked via `merged_into_order_id`.
   - Neither `'split_parent'` nor `'merged'` ever emits revenue payments or GL entries; all revenue/shift aggregations filter `status NOT IN ('split_parent', 'merged', 'voided_before_prep', 'voided_after_prep')`.
   - `order_items` persists `tax_policy_id`, `tax_rate_bps`, `vat_applicable`, `line_service_piasters`, and `line_tax_piasters` at item add time so later `branch_tax_policies` versions never alter historical/open lines (`recalculateOrderTotals` evaluates each line against its own snapshotted `tax_policy_id`).

3. **COD Custody & Settlement Pipeline (`driver_custody`, `trg_settle_only_cod`, `courier_shortages`):**
   - Paying by `cod` creates an `order_payments` row with `settlement_status = 'pending'`, posts `DR driver_custody` in GL, and upserts `driver_custody`.
   - `pos.delivery.settleCourier` inserts directly into `courier_settlements` so SQLite trigger `trg_settle_only_cod` raises `ABORT` on any non-COD payment ID.
   - When `collected_amount_piasters < payment.amount_piasters`, `settleCourier` automatically creates a `courier_shortages` record for the difference, posting `DR employee_shortage_receivable / CR driver_custody` (`subledger_entity_type = 'courier'`).

4. **Shift `closeBlind` COD & Financial Outbox Guards + `closeWithExceptions`:**
   - `checkCloseBlindGuards` blocks `pos.shift.closeBlind` if any order in the shift has `payment_method = 'cod'`, `settlement_status = 'pending'`, and `delivery_status = 'delivered'`.
   - In-transit COD orders (`delivery_status = 'out_for_delivery'`) do **not** block close or `pos.shift.handover`; instead `handover` updates `driver_custody.handover_shift_id` to the incoming shift.
   - `closeBlind` blocks only on financial `event_outbox` rows (`pos.sale_completed`, `pos.order.voided`, `accounting.sale_posted`) in states `('pending', 'processing', 'dead_letter')`. Poisoned events require manager action `pos.shift.closeWithExceptions` to transition them to `'escalated'` before close.

5. **CLI Control Flag Forwarding (`packages/core/src/cli.ts`):**
   - `runCli` forwards `--device-id` and `--reason` into payload keys `device_id` and `reason` when not already set in payload, allowing actions with required `device_id` or `reason` parameters to reuse standard CLI flags cleanly without breaking audit logging.

## Consequences
- All 33 Phase 4 actions (#42–#74) share exact validation, idempotency, dry-run rollback, RBAC enforcement, and dual CLI + MCP registration via `defineAction`.
- Shift expected equations (`expected_cash_piasters` and electronic channels) reconcile 1:1 with GL accounts down to single piasters.
