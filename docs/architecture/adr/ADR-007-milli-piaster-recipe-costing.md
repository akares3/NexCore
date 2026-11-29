# ADR-007: Milli-Piaster Recipe Costing & Remainder Carry (`stock_movements`)

- **Status:** Accepted (Final)
- **Date:** 2026-11-18
- **Scope:** `modules/inventory/src/costing-engine.ts`, `modules/inventory/src/actions/inventory-actions.ts`

## Context
F&B recipes consume small ingredient quantities (e.g., 18g coffee beans with yield waste factor `9500 bps`) whose per-order cost is fractional in piasters. Rounding per-order costs directly to whole integer piasters without sub-piaster tracking produces cumulative drift exceeding 90 piasters over 300 orders.

## Decision
1. **Append-Only Source of Truth:** `stock_movements` stores every inventory quantity delta (`quantity_delta_base_units`) and booked cost (`cost_piasters_total`). `items.avg_cost_milli_piasters` is a materialized projection rebuilt deterministically via `rebuildItemCostProjection`.
2. **Fractional Order-Level Effective Quantity:** Effective ingredient consumption is computed fractionally as `(quantity_base_units * order_qty * 10000) / yield_factor_bps` without per-line `Math.ceil`.
3. **Sub-Piaster Remainder Carry (`cost_remainder_milli_piasters`):** On each `sale_deduction`, `accumulated_milli = Math.round(exact_cost_milli) + items.cost_remainder_milli_piasters`, `booked_piasters = Math.max(0, Math.round(accumulated_milli / 1000))`, and `items.cost_remainder_milli_piasters = accumulated_milli - booked_piasters * 1000` (bounded within `[-500, +500]` milli-piasters per ingredient).

## Consequences
- Cumulative absolute drift between booked `stock_movements.cost_piasters_total * 1000` and exact theoretical recipe cost stays `<= 1000` milli-piasters (`<= 1` piaster) across 300+ orders.
- Historical inventory valuations are captured in `stock_valuations` upon `inventory.stock.reconcile`.
