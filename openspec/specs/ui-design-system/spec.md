# Unified Espresso-Fiori Design System & Enterprise UX Specification

## Purpose
Define the shared UI design tokens, components, accessibility standards, density switching, routing, search, and document context across NexCore applications (`packages/ui`, `apps/web-shell`, `apps/owner-pwa`, `apps/desktop`).

## Requirements

### Requirement: Shared `@nexcore/ui` Espresso-Fiori Tokens, Automatic Dark Mode & Density Switching
`packages/ui` (`@nexcore/ui`) SHALL export semantic CSS custom properties (`--surface-*`, `--ink-*`, `--outline-*`, `--elevation-*`, semantic status tones) supporting Light (`Frappe Espresso` calm neutral), Dark (`SAP Horizon` WCAG 2.2 AA `>= 4.5:1` contrast), and `System` auto-switching via `[data-theme]`, bundled offline `Cairo` RTL typography with `tabular-nums`, and `[data-density="cozy" | "compact"]` switching (`44px` minimum touch target in `Cozy` for `NexCash`/`NexKitchen`, `32px` compact rows in back-office views). `apps/web-shell`, `apps/owner-pwa`, and `apps/desktop/src/ui/index.html` SHALL align to these shared semantic tokens with zero external CDN requests.

#### Scenario: Automatic density and manual dark theme switch
- **WHEN** an operator navigates from `/accounting` (`Compact` 32px) to `/pos` (`Cozy` 44px) or switches the shell theme to Dark
- **THEN** `[data-density]` SHALL switch automatically to `cozy` on touch views (unless pinned by user override) and `[data-theme="dark"]` SHALL apply WCAG 2.2 AA contrast tokens across all surfaces without page reload

### Requirement: History URL Routing, Breadcrumbs & Global Awesome Bar (`Ctrl+K`)
`apps/web-shell/client` SHALL synchronize active screens and inspected records with browser History URLs (`/dashboard`, `/pos`, `/orders`, `/orders/:id`, `/purchases`, `/purchases/:id`, `/customers`, `/customers/:id`, `/accounting`, `/reports`, `/settings/:tab`), display sticky Breadcrumbs reflecting the current screen and selected record, and provide a `Ctrl+K` (`Cmd+K`) Awesome Bar command palette searching navigation routes, quick-create actions, catalog SKUs/barcodes, customers (last-4 phone), and orders offline while keeping the fixed `52px` slim left icon rail geometry across all `AR/EN` language toggles (`ReportsPage` lazy-loaded via `ClientPluginRegistry`, and operational Layer A views organized as clean owning-plugin tabs).

#### Scenario: Refreshing or opening a deep link to an order or settings tab
- **WHEN** a user navigates to `/orders/ord_123` or `/settings/plugins` and refreshes the browser or clicks Browser Back
- **THEN** the Web Shell server SHALL serve the offline SPA bundle and the client SHALL restore the exact screen and open the corresponding document/tab cleanly

#### Scenario: Searching via Awesome Bar (`Ctrl+K`)
- **WHEN** a user presses `Ctrl+K`, types a SKU, customer last-4 digits, or action keyword, and presses `Enter`
- **THEN** the Awesome Bar SHALL navigate directly to the matched route or trigger the quick-create drawer while respecting role permissions

### Requirement: Unified `DataTable`, `FilterBar`, Focus-Trapped Modals & POS Shortcuts
`@nexcore/ui` SHALL provide standardized `DataTable` (sortable columns, `tabular-nums`, sticky/compact headers, loading & empty states) and `FilterBar` (search input, facet filters, reset) primitives adopted across Orders, Purchases, Stock, Catalog, Customers, and Accounting tables. `Modal` and `Drawer` primitives SHALL implement `Escape` dismissal and keyboard focus traps, and `PosPage` SHALL support `F2` (focus barcode), `F4` (park/restore local held cart), `F9` (checkout), and `Esc` (clear/close) while preserving all existing Manager/Owner PIN anti-theft guards.

#### Scenario: Cashier parks a cart with `F4` and checks out with `F9`
- **WHEN** a cashier scans items using `F2`, presses `F4` to hold the current cart locally, serves another customer, restores the held cart, and presses `F9`
- **THEN** the held cart SHALL restore intact locally and checkout SHALL enforce all backend shift, stock, and Manager PIN price/discount rules identically to Phase 7

### Requirement: Document Connections & Activity Timeline with Strict Session RBAC
`apps/web-shell/src/server.ts` SHALL expose `GET /api/documents/:docType/:docId/context` guarded by `HttpOnly` session auth (`401`) and per-document RBAC (`403` when `cashier` requests `purchase` or `journal_entry` context), returning linked record pills (`ConnectionsBar`) and chronological `audit_logs` events (`ActivityTimeline`) rendered on inspected Orders, Purchases, Transfers, and Journal Entries.

#### Scenario: Cashier attempts to inspect purchase or journal context directly
- **WHEN** an authenticated `cashier` requests `GET /api/documents/purchase/pur_1/context` or `GET /api/documents/journal_entry/je_1/context`
- **THEN** the server SHALL reject the request with HTTP `403 RBAC_DENIED`

### Requirement: Interactive Plugin Manager & Isolated `PluginErrorBoundary`
`SettingsPage` (`الإضافات` tab) SHALL render plugin cards displaying dependency graphs (`requires`), reverse-dependency lock hints when enabled plugins depend on a plugin, vertical presets, and live `ui_slots` status, while keeping every dynamic plugin route/widget inside `PluginErrorBoundary`.

#### Scenario: Viewing dependent plugins in Plugin Manager
- **WHEN** an Owner opens `/settings/plugins` while `nexcore.plugin.pos` is active and requires `nexcore.plugin.inventory`
- **THEN** the Plugin Manager SHALL display the dependency relationship clearly and preserve the kernel guard preventing unsafe deactivation

### Requirement: Living `DESIGN.md`, `Zero AI-Slop`, Full `AR/EN` Coverage & Quality Gates *(Signed — `phase-11-accepted` — `ADR-022`)*
- `docs/architecture/DESIGN.md` SHALL serve as the canonical Espresso-Fiori visual design contract (colors, dark mode WCAG 2.2 AA, Cairo offline font, 52px fixed left rail invariant across `AR/EN`, concise 1–3 word button microcopy, and `Zero AI-Slop` anti-patterns).
- Every screen including legacy modals (`ShiftsPage`, `OrdersPage`, `SettingsPage`, `PilotPage`, `/pulse`) SHALL support full offline `AR/EN` localization with zero external CDNs and zero runtime `innerHTML`/`dangerouslySetInnerHTML`, verified alongside `pnpm scan:dead`, `pnpm weigh:dist`, and `pnpm test:mutation`.

### Requirement: `PilotPage` Fixed-Height Streaming Chat, Safe `Markdown` & Bilingual Error Recovery *(Hotfix above `phase-12-accepted`)*
- `PilotPage` SHALL constrain its chat container to `h-[calc(100vh-220px)]` with internal message-thread scrolling (`min-h-0 flex-1 overflow-y-auto`), SHALL render assistant replies via pure-React `PilotMarkdown` (headings, `**bold**`, inline/fenced code, tables, lists — zero `dangerouslySetInnerHTML`), SHALL display an animated pulsing thinking indicator with a localized elapsed timer (`ث` in `AR` / `s` in `EN`), and SHALL surface clear inline error boxes with a Retry action instead of empty bubbles alongside `AR/EN` translations for `BRANCH_NOT_FOUND`, `DB_RESET_LOCKED`, `DB_RESTORE_LOCKED`, and `TIMEOUT:`.

### Requirement: Generic White-Label Excel Data Import (`Settings → Data Import`) *(Station 3 above `phase-13-accepted`)*
- `SettingsPage` (`/settings/import`) SHALL expose an Owner-only, 100% offline, white-label Excel onboarding panel powered by `core.onboarding.template` (pure-Node `.xlsx` template generator), `core.onboarding.preview` (non-mutating Dry-Run preview), and `core.onboarding.import` (idempotent execution orchestrated exclusively over existing registered `defineAction` handlers with mandatory `Owner PIN` verification for opening cash balances and verified `0`-piaster Trial Balance and Stock-vs-GL parity).

### Requirement: App-Per-Plugin Launcher, Decluttered Sidebar & Sub-Navigation *(Station 3 UI Polish above `phase-13-accepted`)*
- `LauncherPage` and the fixed `52px`/`240px` left Sidebar (`Layout.tsx`) SHALL display strictly **one card / one icon per enabled plugin**, with `PluginSubNav` rendering compact in-workspace tabs (`الكاشير · الفواتير · الورديات` for `NexCash`, `الأصناف · المخازن · المشتريات` for `NexStock`) while keeping all direct History URLs intact.
- The collapsed `52px` left Sidebar SHALL prevent horizontal scrolling (`overflow-x-hidden`, zero overflowing DOM tooltips) and keep its expand/collapse toggle (`sidebar-toggle-btn`) permanently anchored at the bottom footer across both collapsed and expanded states.
- `DashboardPage` SHALL lead with the 4 primary KPI `StatCard`s above a compact single-row status/parity bar with a collapsible onboarding checklist (auto-collapsed once all 5 steps are complete).

### Requirement: Adaptive Non-POS Dashboard, `CustodyPage` 5-Tab Workspace & Zero-403 `Ctrl+K` *(Signed — `phase-14-accepted` — `ADR-025`)*
- **Adaptive Non-POS Shell & Zero-403 `Ctrl+K`:** When `nexcore.plugin.nexcash` is disabled, `DashboardPage` SHALL hide POS quick-launch buttons, POS checklist items, and drawer-cash/POS-sales KPI cards, rendering Safes & Custodies Liquidity, Monthly Revenue, OpEx & Net Operating Profit, and Supplier Payables (`2010`), and hiding Low Stock Alerts whenever `nexcore.plugin.nexstock` is disabled. `App.tsx` AwesomeBar (`Ctrl+K`) SHALL gate `/api/orders` and `/api/customers` queries on `isRouteEnabledForBootstrap`, producing zero `403 PLUGIN_DISABLED` requests.
- **`CustodyPage` 5-Tab Workspace & Offline Printable Settlement:** `CustodyPage` (`/custody`) SHALL be lazy-loaded via `ClientPluginRegistry` with 5 concise bilingual AR/EN `PluginSubNav` tabs (`ملخص السيولة`, `الخزائن والعهد`, `الصرف والسلف`, `الإيراد اليومي`, `تصفية العهدة`), offline `window.print()` settlement formatting, CSV/XLSX export, atomic `Owner PIN`-gated wallet opening balances, and branch operational-date initialization, preserving the fixed `52px` left icon rail.
- **Expanded White-Label Onboarding Importer (`core.onboarding.*`):** `SettingsPage` (`/settings/import`) and `packages/core/src/onboarding/excel-importer.ts` SHALL additionally support 5 optional sheets (`الحسابات`, `الخزائن_والعهد`, `مصادر_الإيراد`, `الأصول_الثابتة`, `أرصدة_الموردين`) cleanly with `Dry-Run` preview, idempotency, and `0`-piaster Trial Balance parity.
