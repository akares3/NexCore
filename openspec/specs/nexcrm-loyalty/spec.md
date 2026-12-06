# NexCRM Customer Directory, Loyalty & Lightweight UX Specification

## Purpose
Define simple, fast Retail & F&B customer management, phone-privacy HMAC search, unified loyalty/VIP calculation, WhatsApp quick outreach, and lightweight `Twenty`-inspired UX improvements without B2B CRM bloat.

## Requirements

### Requirement: Phone-Privacy Search & Unified VIP Thresholds *(Signed — `phase-7-accepted`)*
`NexCRM` (`packages/plugin-harness/src/plugins/nexcrm-plugin.ts`) SHALL index customer lookup via DB-scoped HMAC keys (`security:phone_hmac_key` stored in `settings`), support last-4 phone digit / name search in `GET /api/customers` using single-query batch summaries (`listCustomerSummaries`, zero N+1), compute `1` loyalty point per `10 EGP` (`1,000` piasters), and classify VIP uniformly at `>= 200,000` piasters lifetime spend (`2,000 EGP`) OR `>= 5` completed orders.

### Requirement: Standalone Decoupling from NexCash *(Signed — `phase-9-accepted`)*
`nexcore.plugin.nexcrm` SHALL declare `requires: []` (independent of `nexcore.plugin.nexcash`) so service, contracting, and manufacturing businesses can run `NexCRM` and `NexBooks` with POS (`NexCash`) completely disabled and hidden.

#### Scenario: Customer reaches 2,000 EGP spend or 5 orders
- **WHEN** a customer's completed orders total reaches `200,000` piasters or `5` orders
- **THEN** `is_vip` SHALL evaluate `true` identically across `crm.customer.lookup`, `crm.customer.getProfile`, and `GET /api/customers`

### Requirement: One-Click NexCRM Smart Filter Chips, Batch Credit Balance & Timeline Drawer
Inspired strictly as clean-room UI ergonomics from `D:\Brave Downloads\Gits\twenty` (`AGPLv3` core uncopied; MIT UI patterns only), `CustomersPage` on `packages/ui` provides:
- One-click **Smart Filter Chips**: `الكل` (All), `عملاء VIP` (VIP), `غائبين > 30 يوم` (Dormant), `لهم رصيد آجل` (Credit balance `outstanding_balance_piasters > 0`).
- Batch single-query calculation of `outstanding_balance_piasters` on `GET /api/customers` without N+1 overhead.
- A **Customer Timeline Side Drawer** displaying order history, refunds, loyalty points, sanitized `audit_logs` notes, and direct Arabic WhatsApp link.

#### Scenario: Filtering dormant and credit-balance customers
- **WHEN** a manager clicks the `غائبين > 30 يوم` chip or `لهم رصيد آجل` chip on `/customers`
- **THEN** `CustomersPage` SHALL filter to customers with `last_order_at` null or older than 30 days, or `outstanding_balance_piasters > 0` respectively, with matching count badges

#### Scenario: Exclude B2B Enterprise CRM Bloat
- **WHEN** auditing `packages/ui` and `apps/web-shell/client/src/pages/CustomersPage.tsx`
- **THEN** the UI SHALL NOT include multi-stage B2B sales pipelines, kanban opportunity boards, email IMAP sync, or lead-scoring workflows that slow retail/F&B operation; all code is 100% clean-room TypeScript

### Requirement: SQL-Scale Customer Search/Filter & Full Profile Edit (`tax_id`) *(Signed — `phase-12-accepted` — `ADR-023`)*
- `crm.customer.list` SHALL apply search `query`, `segment` (and alias `filter`), and unified `branch_id` predicates in SQL before `LIMIT`/`OFFSET` (eliminating the silent 500-customer cap).
- `crm.customer.update` and `PUT /api/customers/:id` SHALL allow authorized edits of customer details including optional `tax_id`, wired into `CustomersPage.tsx`.

### Requirement: Additive Loyalty Ledger & Coupons *(Planned — Phase 13 / v2.6 Wave 13B)*
- **`Phase 13` (`Wave 13B` / `v2.6`):** Add Twenty-CRM-inspired companies/individuals, notes/tasks, point-redemption ledger entries, and CSV/XLSX import alongside pricing rules and coupons (`Bucket B`).
