# NexCash (POS) & NexKitchen (F&B) Specification

## Purpose
Define point-of-sale checkout, Egyptian pricing/VAT/service-charge accuracy, anti-theft controls (price lock, discount caps, same-method refunds, Blind Shift Close), and F&B kitchen workflows (`NexKitchen`).

## Requirements

### Requirement: Retail Price Lock & Ex-VAT Below-Cost Guard
Cashiers SHALL NOT override an item's unit price or sell below cost without verified Manager/Owner PIN approval matching `approverId`. `overrideItemPrice` SHALL avoid double-multiplying `modifiers_total_piasters` when `quantity > 1` and SHALL compare ex-VAT net unit price against `unitCostPiasters`.

#### Scenario: Cashier overrides price of multi-quantity item with modifiers
- **WHEN** a cashier with valid Manager/Owner PIN overrides unit price on a line with `quantity > 1` and existing modifiers
- **THEN** `line_total` SHALL equal `new_unit_price_piasters * quantity + modifiers_total_piasters`

### Requirement: Recipe Below-Cost Discount Protection & Dine-In Service Charge
`pos.order.applyDiscount` SHALL evaluate `order_items.line_food_cost_milli_piasters` on F&B recipe items (comparing discounted ex-VAT subtotal against total order cost) before permitting a discount without Manager/Owner PIN. Dine-in orders SHALL calculate the `12%` service charge accurately in backend and POS UI estimates.

#### Scenario: Below-cost discount on F&B recipe item without Manager PIN
- **WHEN** a cashier tries to apply a discount that drops a recipe order's net subtotal below its `line_food_cost_milli_piasters` cost
- **THEN** the kernel SHALL reject the discount with `BELOW_COST_SALE_BLOCKED` unless a verified Manager/Owner PIN is provided

### Requirement: Blind Shift Close & Same-Method Refunds
Open shifts and any shift list read by a `cashier` SHALL mask expected tender totals (`expected_*`), variances (`variance_*`), and `sales_total_piasters`. Order refunds SHALL be forced by `trg_refund_same_payment_method` to use the original payment method.

#### Scenario: Cashier views shift register before closing
- **WHEN** a cashier requests `GET /api/shifts`
- **THEN** expected cash/card/wallet totals and variance fields SHALL be masked (`null`) until blind count submission by authorized supervisors

### Requirement: Unified Espresso-Fiori Touch UX & Phase 10 Operational Flows *(Signed — `phase-10-accepted`)*
- **`Phase 8` (`phase-8-accepted`):** POS & KDS screens adopt `packages/ui` `Cozy` (`44px`) touch density, light Espresso-Fiori palette + Dark Mode, and `F2`/`F4`/`F9`/`Esc` shortcuts.
- **`Phase 10` (`phase-10-accepted`):**
  - **`NexKitchen` Floor Plan & Delivery COD Tabs:** Dining Floor Plan (`pos.table.list`, `pos.table.upsert`, table transfer/merge, equal N-way check split) and Courier COD Custody & Aggregator Settlement (`pos.delivery.custodyList`) are strictly hidden and gated (`403 PLUGIN_DISABLED`) when `nexcore.plugin.nexkitchen` is disabled.
  - **`NexCash` Z-Report, Handover & Tip Payout (`ShiftsPage`):** Shift `Z-Report` (`pos.shift.zReportSummary`) with print and strict `Blind Close` masking for `cashier`, Dual-PIN Shift Handover (`pos.shift.handover`), and Manager-PIN Tip Payout (`pos.shift.tipPayout`).
  - **POS Ergonomics & Safeguards:** `F4` local Held Carts capped at 10 per terminal and cleared automatically on `!open_shift`, non-blocking 18-hour aged-shift warning banner in `PosPage`/`ShiftsPage`, and Split-Payment `Fill Remaining` auto-fill button.
- **`Phase 11` *(Signed — `phase-11-accepted` — `ADR-022`)*:** Dual-transport production ESC/POS thermal printing (`80mm`/`58mm`, `[0x1b, 0x40]` `ESC @`, cash drawer kick, `GS V 0`) via `TcpThermalPrintTransport` (`TCP 9100`) and `WindowsSpoolerPrintTransport` (`USB Windows Print Spooler` with `WINDOWS_PRINTER_NAME_REGEX`, `shell: false`, `-NoProfile -NonInteractive -Command`, and sanitized child env stripping `NEXCORE_*` secrets), non-blocking POS checkout queue + idempotent retry, strict cross-branch isolation on `core.printer.*` (`getHardwareConfig`, `saveHardwareConfig`, `testPrint`, `queueList`, `retryFailed`, `order_id`, `job_id`), and Settings hardware panel + Test Print.
- **`Phase 12` *(Signed — `phase-12-accepted` — `ADR-023`)*:**
  - **Anti-Theft Shift & Drawer Controls:** Strict denomination array sum matching `counted_cash_piasters`, removal of silent electronic tender fallback on `closeBlind`, explicit `counted_cash_piasters` on `closeWithExceptions`, distinct approver separation of duties (`Owner PIN + reason` for owner self-shifts), configurable `write_off_approval_cap_piasters` (default `500 EGP`) + reason/attachment or `1130` cashier receivable charge, drawer balance validation on `pos.shift.deposit` + configurable `5,000 EGP` alert, single open shift per cashier, and `dryRun` expected/variance masking.
  - **H2 Partial Payment, KDS/Recipe Integrity & Live Dual-Station Printing:** Atomic initial partial payment GL/COGS/stock + `1140` receivable and idempotent settlement without double-posting + `on_hold` pending electronic payment review guard; `dine_in` `Auto-Fire` default on payment (editable strict toggle), `prep_station = 'none'` skip, blocking recipe-less `recipe_item`, priced `raw_ingredient` sale, structured `prep_ticket` print payloads, background `ThermalPrintWorker` dispatching dual-station `profiles` (`receipt`, `kitchen`, `bar` with Arabic `CP1256`/`CP864` encoding + per-station Test Print), and truthful `browser_preview` (`preview_only` stays `queued`).
- **Station 3 Pre-`.exe` Field Operational Polish *(Fast Track above `phase-13-accepted`)*:**
  - **Open Dine-In Table Lifecycle:** Cashiers can reopen occupied dine-in tables directly from the `PosPage` open-tables strip or 1-click **«فتح بالكاشير»** in `KdsPage` Floor Plan, append Round 2+ items to the same open order and fire them to `KDS`, print a non-paid **«شيك مبدئي» (Pre-Check)** slip, settle & free the table, or void an open order with reason via `pos.order.voidOrder` (also available in `OrdersPage`).
  - **Touch Modifiers & Kitchen Notes:** Tapping items with attached modifier groups opens a touch modal (respecting `min_select`/`max_select`) with a kitchen/bar note field; inline per-line notes are available on all cart items; modifiers and notes propagate cleanly across `pos.order.list`, `kds.ticket.list`, `prep_ticket`, `PrintPortal`, and `escpos-formatter`.
  - **Fixed EGP Discount & Fast Delivery:** `PosPage` discount modal supports both `%` and fixed `ج.م` (`discount_type: 'amount'`) with identical cost/cap/Manager-PIN guards; Delivery mode pre-fills branch `default_delivery_fee_piasters` (configurable in `core.printTemplate.save`), performs debounced 3+ digit partial-phone auto-lookup via `crm.customer.lookup`, and auto-saves/updates customer address via `crm.customer.upsert` on checkout.
  - **Z-Report Channel Breakdown:** `pos.shift.zReportSummary` includes `channel_totals` (dine-in, takeaway, delivery, aggregator, delivery fees, service charge, discounts, paid/voided/open counts) rendered in `ShiftsPage` and thermal `Z-Report` slips, and strictly masked to `null` whenever `blind_masked === true`.
