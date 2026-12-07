# NexReports Dynamic Reporting Hub & Developer Custom Report Builder Specification

## Purpose
Define the verified 8th official NexCore Business OS plugin (`nexcore.plugin.nexreports`), its 6 ERPNext Layer A dynamic filtered reports, offline CSV/XLSX/Print exports, and the Developer-PIN-gated safe custom report builder integrated with `NexPilot` (`Signed — phase-10-accepted`).

## Requirements

### Requirement: Official `NexReports` Plugin Entitlement & Dependency Isolation *(Signed — `phase-10-accepted`)*
`nexcore.plugin.nexreports` SHALL be registered in `BUILTIN_NEXCORE_PLUGINS`, enabled by default across vertical presets (`retail`, `fnb`, `services`, `contracting`, `furniture`, `hybrid`), wired into `NexCorePluginRuntime` and `ClientPluginRegistry` (`/reports`), and guarded by `Developer PIN` for activation/deactivation.

#### Scenario: Disabling `NexReports` blocks Server, CLI, and MCP access
- **WHEN** a developer disables `nexcore.plugin.nexreports` for a branch
- **THEN** `/reports` SHALL disappear from the Launcher, fixed `52px` sidebar, and `Ctrl+K` Awesome Bar, AND all `reports.*` API and MCP requests for that branch SHALL fail with HTTP `403 PLUGIN_DISABLED`

#### Scenario: Reports hide automatically when underlying operational plugin is disabled
- **WHEN** `nexcore.plugin.nexcash` or `nexcore.plugin.nexstock` is disabled on a Services branch while `nexcore.plugin.nexreports` and `nexcore.plugin.nexbooks` remain enabled
- **THEN** `reports.catalog.list` SHALL return only financial reports (`Balance Sheet`, `GL Detail`, `AR/AP Aging`, and finance custom reports) AND calling `reports.builtin.posRegister` or `reports.builtin.stockLedger` SHALL fail with `403 PLUGIN_DISABLED`

### Requirement: Six Built-In ERPNext Layer A Dynamic Filtered Reports (`0`-Piaster Accuracy) *(Signed — `phase-10-accepted`)*
`NexReports` SHALL provide 6 read-only, dynamic-filter reports operating on the existing 61 SQLite tables with integer `piasters` arithmetic:
1. **Balance Sheet (`reports.builtin.balanceSheet`):** Assets (`1xxx`), Liabilities (`2xxx`), Equity (`3xxx`), and live Net P&L (`4xxx - 5xxx - 6xxx`) verifying `variance_piasters === 0`.
2. **General Ledger Detail (`reports.builtin.glDetail`):** Opening balance, chronological entries with running balance, and closing balance filtered by date/branch/account/party/reference.
3. **AR/AP Aging & Party Ledger (`reports.builtin.aging`):** `0-30`, `31-60`, `61-90`, and `90+` day buckets across suppliers (`acc_2010`), customers (`acc_1140`), couriers (`acc_1110`), and aggregators (`acc_1120`).
4. **Gross Profit & Item-Wise Margin (`reports.builtin.grossProfit`):** Ex-VAT revenue, COGS, gross profit piasters, margin bps, and profit share % with dynamic `group_by` (`item` / `category` / `branch` / `day`).
5. **Stock Ledger & Stock-vs-GL Parity (`reports.builtin.stockLedger`):** Chronological `stock_movements` AND `0`-piaster Stock-vs-GL Parity check against `acc_1210` (`inventory_asset`).
6. **POS Register & Payment Summary (`reports.builtin.posRegister`):** Shifts, orders, payment methods, discounts, refunds, service charge, and VAT with cashier/shift/payment filters.

#### Scenario: Role and branch enforcement across `NexReports`
- **WHEN** a `cashier` accesses any `/api/reports/*` or `reports.*` action, or a `manager` requests another branch or `all`
- **THEN** the server SHALL reject with HTTP `403` (`RBAC_DENIED` or `BRANCH_ACCESS_DENIED`), while authorized exports generate offline UTF-8 BOM CSV or binary XLSX workbooks cleanly

### Requirement: Safe Dynamic Custom Report Builder (`NexPilot` + `Developer PIN` + `reports_dir` Containment) *(Signed — `phase-10-accepted`)*
`NexReports` SHALL support permanent declarative JSON blueprints over whitelisted read-only datasets (`sales_items`, `orders_payments`, `gl_lines`, `stock_movements`, `purchases`, `expenses`, `shifts`, `customers`) with dynamic filters, grouping, aggregations, and sorting — zero raw SQL strings, strict `Developer PIN` enforcement on create/update/delete, strict `assertPathWithinAllowedRoots` containment on `CustomReportStore`, and explicit rejection (`403 REPORTS_DIR_OVERRIDE_FORBIDDEN`) of external `reports_dir` overrides over HTTP `/api/action` and MCP.

### Requirement: Exact GL `acc_2020` VAT & Unified Stock Parity in Reports *(Signed — `phase-12-accepted` — `ADR-023`, refined post-Phase-12 `A-08`)*
- `reports.builtin.posRegister` SHALL compute VAT directly from `journal_lines` (`vat_output_payable` / `acc_2020`) without row `LIMIT` truncation, SHALL exclude fully refunded orders (`status = 'refunded'`) AND subtract any partial-refund `pos_refund` VAT debits (`vat_output_payable`) from `order_vat_total` and filtered `vat_total_piasters` so `order_vat_piasters === gl_vat_collected_piasters` to `0` piasters, and SHALL surface `discount_piasters` & `service_charge_piasters`; `reports.builtin.grossProfit` SHALL clarify net product sales labeling; `reports.builtin.stockLedger` SHALL invoke `@nexcore/inventory` `computeStockVsGlParity()`.
