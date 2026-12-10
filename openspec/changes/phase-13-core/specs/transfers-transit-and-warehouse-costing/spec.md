# Delta Spec: SQL Stock Transfers, `1220 stock_in_transit` & Per-Warehouse Moving Average

## Requirements

### Requirement: Official SQL `stock_transfers` & `1220 stock_in_transit`
Inter-warehouse and inter-branch stock transfers SHALL be stored in `stock_transfers` and `stock_transfer_lines` (migrating any legacy `settings` JSON transfers on upgrade).
- On dispatch (`docstatus = 1`, `status = 'in_transit'`): stock SHALL deduct from the source warehouse at the source warehouse's moving-average rate and post `DR 1220 stock_in_transit / CR 1210 inventory_asset` in exact integer piasters.
- On confirm receive (`status = 'received'` or `'received_with_variance'`): stock SHALL enter the destination warehouse at the dispatched unit cost and post `DR 1210 inventory_asset` (received cost) + `DR 5030 inventory_waste_adjustment` (shortage cost when `shortage > 0`, charged to `shortage_cost_center_id` defaulting to destination branch cost center) / `CR 1220 stock_in_transit` (full dispatched cost), returning `1220` to `0` for the transfer.
- On cancel while `in_transit`: stock SHALL return to source warehouse via `void_of_movement_id` and GL SHALL reverse (`DR 1210 / CR 1220`).

### Requirement: Per-Warehouse Moving Average Valuation (`warehouse_item_costs`)
Inventory valuation SHALL be tracked independently per `(warehouse_id, item_id)` in `warehouse_item_costs` using ERPNext's `get_moving_average_values` algorithm in integer `milli-piasters` with remainder carry-forward. Stock-vs-GL parity SHALL maintain `0` piaster variance between on-hand warehouse stock valuation and GL `1210 inventory_asset`, and between open in-transit transfer value and GL `1220 stock_in_transit`.
