# Delta Spec: Adaptive Non-POS Dashboard, `CustodyPage` & Zero-403 `Ctrl+K`

## ADDED Requirements

### Requirement: Adaptive Non-POS Dashboard & Zero-403 Global Search
When `nexcore.plugin.nexcash` is disabled, `DashboardPage` SHALL hide POS quick-launch buttons, POS checklist items, and drawer-cash/POS-sales KPI cards, rendering Liquidity (Safes & Custodies), Monthly Revenue, OpEx & Net Operating Profit, and Supplier Payables (`2010`) with quick actions to `NexCustody`, `NexBooks`, and `NexReports`. `App.tsx` AwesomeBar (`Ctrl+K`) SHALL gate `/api/orders` and `/api/customers` queries on `isRouteEnabledForBootstrap`, producing zero `403 PLUGIN_DISABLED` requests.

### Requirement: `CustodyPage` 5-Tab Workspace & Offline Printable Settlement
`CustodyPage` (`/custody`) SHALL expose 5 concise bilingual AR/EN tabs (`ملخص السيولة`, `الخزائن والعهد`, `الصرف والسلف`, `الإيراد اليومي`, `تصفية العهدة`) with offline `window.print()` settlement formatting and zero external CDN fetches, preserving the fixed `52px` left icon rail.
