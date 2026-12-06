# NexStock Inventory, Catalog, Purchasing & Multi-Branch Transfers Specification

## Purpose
Define catalog lifecycle, retail `SKU-per-Variant` sizing/colors, multi-branch warehouse stock matrices, two-step branch transfers with shrinkage GL parity, and atomic supplier purchases.

## Requirements

### Requirement: Atomic `defineAction` Catalog & Multi-Branch Setup
All writes for branches (`inventory.branch.setup`), warehouses (`inventory.warehouse.create`), categories (`inventory.category.create`), and item updates (`inventory.item.update`) SHALL run inside registered `defineAction` transactions attributed in `audit_logs` rather than raw SQL handlers.

#### Scenario: Manager updates item sale price from Catalog
- **WHEN** a Manager or Owner updates an item via `PUT /api/items/:id`
- **THEN** the system SHALL invoke `inventory.item.update` attributed to the authenticated session user in `audit_logs`

### Requirement: Atomic Purchases & Supplier Settlement with VAT Input GL
Recording a supplier purchase (`inventory.purchase.recordWithGl`) and settling supplier AP (`inventory.purchase.settleWithGl`) SHALL execute inventory valuation updates and balanced GL journal postings (inventory asset + `vat_input_receivable` vs `supplier_payable` / payment tender) inside one SQLite transaction.

#### Scenario: Purchase recorded in a closed accounting period
- **WHEN** a purchase date falls within a `closed` accounting period
- **THEN** the entire transaction SHALL roll back cleanly with zero orphaned stock movements or invoice rows

### Requirement: Two-Step Multi-Branch Transfers & Shrinkage GL Parity
`transfer.dispatch` SHALL deduct stock into transit (`transfer_out`) and `transfer.confirmReceive` SHALL reject duplicate item lines (`DUPLICATE_TRANSFER_ITEM`) or unknown items (`UNKNOWN_TRANSFER_ITEM`). Whenever received quantity is less than dispatched quantity with shortage value `> 0`, `transfer.confirmReceive` SHALL post a balanced shrinkage entry (`DR inventory_waste_adjustment` / `CR inventory_asset`) in the same SQLite transaction.

#### Scenario: Destination branch receives partial shipment while accounting period is closed
- **WHEN** a branch receives fewer units than dispatched during a closed period
- **THEN** the shrinkage GL trigger rejects the journal entry and the entire `confirmReceive` receipt rolls back atomically

### Requirement: Day-1 Blank Company Persistence
A database initialized via `seedFreshCompanyDatabase` (`fresh` mode) SHALL retain merchant organization settings, custom PINs, and entered items across server restarts without overwriting live data with Cairo Demo fixtures.

#### Scenario: Restarting server on fresh company database
- **WHEN** `cli-start` restarts against a previously initialized `fresh` SQLite database
- **THEN** `seedCairoDemoDatabase` detects an existing organization (`already_seeded: true`) and leaves all live fresh data untouched

### Requirement: Recipes & Modifiers BOM Costing, Barcode Scan-Mode & Duplicate Guards *(Signed — `phase-10-accepted`)*
- **`NexStock` Recipes & Modifiers (`CatalogPage`):** Exposes `inventory.recipe.list`, `inventory.modifier.list`, and `inventory.modifier.attachToItem` with live `milli-piaster` food-cost and gross-margin display.
- **Barcode Scan-Mode & Duplicate Warnings (`StockPage`, `PurchasesPage`):** Supports continuous barcode scan-mode increments with local offline Web Audio beep in Stock Reconciliation, and enforces `inventory.duplicateGuard.check` warning on duplicate supplier invoice numbers/amounts and open matching in-transit branch transfers, alongside `accounting.ledgerPreview` before posting.

### Requirement: Unified Low-Stock / Stock-vs-GL Parity & Role Cost Masking *(Signed — `phase-12-accepted` — `ADR-023`)*
- `modules/inventory/src/stock-parity.ts` SHALL export `computeLowStockSummary()` and `computeStockVsGlParity()` shared across `NexStock`, `NexReports`, `NexPulse`, and `@nexcore/sync-engine`.
- `inventory.stock.getBalances` and `inventory.stock.branchMatrix` SHALL mask `avg_cost_milli_piasters` (`null`) unless the effective human role is `owner`, `manager`, or `accountant` (`ctx.subjectUserId` enforced for `ai_agent`).
- `inventory.stock.recordPurchase` SHALL validate `assertWarehouseBelongsToBranch` and emit canonical outbox payloads; `demo-seed.ts` SHALL seed stock 100% through `defineAction` (`Stock-vs-GL Variance = 0`).
