# Delta Spec: Lightweight `Twenty`-Inspired `NexCRM` UX (`CustomersPage` & Batch Credit Balance)

## ADDED Requirements

### Requirement: One-Click `NexCRM` Smart Filter Chips & Batch Outstanding Balance
`GET /api/customers` SHALL preserve single-query/O(1)-batch summary performance (zero N+1 loops) and include `outstanding_balance_piasters` aggregated from unpaid/open customer orders alongside `refunded_orders_count`, `is_vip`, `loyalty_points`, and `last_order_at`. `CustomersPage` SHALL provide one-click Smart Filter Chips (`الكل`, `عملاء VIP`, `غائبين > 30 يوم`, `لهم رصيد آجل`) built strictly on `@nexcore/ui` primitives.

#### Scenario: Filtering dormant and credit-balance customers
- **WHEN** a manager clicks the `غائبين > 30 يوم` chip or `لهم رصيد آجل` chip on `/customers`
- **THEN** `CustomersPage` SHALL filter to customers with `last_order_at` null or older than 30 days, or `outstanding_balance_piasters > 0` respectively, with matching count badges

### Requirement: Clean-Room Customer Timeline Side Drawer Without B2B Bloat
Clicking a customer row or navigating to `/customers/:id` SHALL open a `Drawer` presenting KPI summary (`orders_count`, `total_spent_piasters`, `loyalty_points`, `outstanding_balance_piasters`), a chronological `ActivityTimeline` combining orders, refunds, loyalty milestones, and `audit_logs` notes via `/api/documents/customer/:id/context`, and a direct Arabic WhatsApp outreach link.

#### Scenario: Exclusions of B2B Sales Pipeline Bloat & AGPLv3 Code
- **WHEN** auditing `packages/ui` and `apps/web-shell/client/src/pages/CustomersPage.tsx`
- **THEN** there SHALL be zero multi-stage B2B Deals/Opportunities Kanban boards, IMAP email sync, or AGPLv3 `twenty` code; all UI code is 100% clean-room TypeScript
