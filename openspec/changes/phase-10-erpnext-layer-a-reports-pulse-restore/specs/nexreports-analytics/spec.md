# NexReports Dynamic Reporting Hub & Developer Custom Report Builder Specification

## Purpose
Define the 8th official NexCore Business OS plugin (`nexcore.plugin.nexreports`), its 6 ERPNext Layer A dynamic filtered reports, offline CSV/XLSX/Print exports, and the Developer-PIN-gated safe custom report builder integrated with `NexPilot`.

## Requirements

### Requirement: Official `NexReports` Plugin Entitlement & Dependency Isolation
`nexcore.plugin.nexreports` SHALL be registered in `BUILTIN_NEXCORE_PLUGINS`, enabled by default in all vertical presets (`retail`, `fnb`, `services`, `contracting`, `furniture`, `hybrid`), wired into `NexCorePluginRuntime` and `ClientPluginRegistry` (`/reports`), and guarded by `Developer PIN` for activation/deactivation.

#### Scenario: Disabling `NexReports` blocks Server, CLI, and MCP access
- **WHEN** a developer disables `nexcore.plugin.nexreports` for a branch
- **THEN** `/reports` SHALL disappear from the Launcher, fixed `52px` sidebar, and `Ctrl+K` Awesome Bar, AND all `reports.*` API and MCP requests for that branch SHALL fail with HTTP `403 PLUGIN_DISABLED`

#### Scenario: Reports hide automatically when underlying operational plugin is disabled
- **WHEN** `nexcore.plugin.nexcash` or `nexcore.plugin.nexstock` is disabled on a Services branch while `nexcore.plugin.nexreports` and `nexcore.plugin.nexbooks` remain enabled
- **THEN** `reports.catalog.list` SHALL return only financial reports (`Balance Sheet`, `GL Detail`, `AR/AP Aging`, and finance custom reports) AND calling `reports.builtin.posRegister` or `reports.builtin.stockLedger` SHALL fail with `403 PLUGIN_DISABLED`

### Requirement: Six Built-In ERPNext Layer A Dynamic Filtered Reports (`0`-Piaster Accuracy)
`NexReports` SHALL provide 6 read-only, dynamic-filter reports operating on the existing 61 SQLite tables with integer `piasters` arithmetic:
1. **Balance Sheet (`reports.builtin.balanceSheet`):** Computes Assets (`1xxx`), Liabilities (`2xxx`), Equity (`3xxx`), and live Net P&L (`4xxx - 5xxx - 6xxx`) as of `as_of_date`, verifying `assets_piasters === liabilities_piasters + equity_with_pnl_piasters` (`variance_piasters === 0`).
2. **General Ledger Detail (`reports.builtin.glDetail`):** Returns opening balance, chronological ledger entries with running balance, and closing balance filtered by `from_date`, `to_date`, `branch_id`, `account_id`, `party_type`, `party_id`, and `reference_type`.
3. **AR/AP Aging & Party Ledger (`reports.builtin.aging`):** Classifies balances into `0-30`, `31-60`, `61-90`, and `90+` day buckets as of `as_of_date` across suppliers (`acc_2010`), customers (`acc_1140`), couriers (`acc_1110`), and aggregators (`acc_1120`).
4. **Gross Profit & Item-Wise Margin (`reports.builtin.grossProfit`):** Computes ex-VAT revenue, COGS, gross profit piasters, margin bps, and profit share % with dynamic `group_by` (`item` / `category` / `branch` / `day`), `sort_by`, `limit`, and category/item filters.
5. **Stock Ledger & Stock-vs-GL Parity (`reports.builtin.stockLedger`):** Lists chronological `stock_movements` with running quantity/valuation AND verifies total physical inventory valuation against `acc_1210` (`inventory_asset`) GL balance (`variance_piasters === 0`).
6. **POS Register & Payment Summary (`reports.builtin.posRegister`):** Summarizes shifts, orders, payment methods, discounts, refunds, service charge, and VAT with cashier/shift/payment filters.

#### Scenario: Cashier attempts to access any `NexReports` endpoint
- **WHEN** an authenticated `cashier` calls any `/api/reports/*` endpoint or `reports.*` action
- **THEN** the server SHALL reject the request with HTTP `403 RBAC_DENIED`

#### Scenario: Branch Manager runs filtered report across branches
- **WHEN** an authenticated `manager` assigned to `branch_a` requests `reports.builtin.grossProfit` with `branch_id = 'branch_b'` or `all`
- **THEN** the server SHALL reject cross-branch access with HTTP `403 BRANCH_ACCESS_DENIED`

#### Scenario: Exporting any filtered built-in or custom report offline
- **WHEN** an authorized user triggers `CSV` or `XLSX` export on a filtered report
- **THEN** the server SHALL return an offline UTF-8 BOM CSV or binary XLSX (`PK` header) containing the exact filtered dataset and summary totals with sanitized `Content-Disposition` headers

### Requirement: Safe Dynamic Custom Report Builder (`NexPilot` + `Developer PIN`)
`NexReports` SHALL allow creating, updating, and deleting permanent custom reports using strictly validated **declarative JSON blueprints** over whitelisted read-only datasets (`sales_items`, `orders_payments`, `gl_lines`, `stock_movements`, `purchases`, `expenses`, `shifts`, `customers`) with dynamic runtime filters, grouping, aggregations, sorting, `allowed_roles`, and `required_plugins`.

#### Scenario: Owner or Manager attempts to create or delete a custom report without Developer PIN
- **WHEN** an `owner` or `manager` calls `POST /api/reports/custom`, `PUT /api/reports/custom/:id`, or `DELETE /api/reports/custom/:id` without a valid `developer_pin`
- **THEN** the server SHALL reject the request with HTTP `403 DEVELOPER_PIN_REQUIRED`

#### Scenario: Developer creates a dynamic custom report via `NexPilot` and saves it permanently
- **WHEN** a developer submits a report request with a valid `developer_pin`
- **THEN** the system SHALL reject any blueprint containing raw SQL or disallowed fields, persist the validated blueprint in isolated storage outside the 61 SQLite tables, immediately expose it in `NexReports` with live interactive filters and CSV/XLSX export, and enforce RBAC + branch isolation + `403 PLUGIN_DISABLED` on every run
