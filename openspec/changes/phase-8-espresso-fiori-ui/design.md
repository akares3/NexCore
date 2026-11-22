# Design: Phase 8 `@nexcore/ui`, Shell Routing, Document Context API & `NexCRM` UX

## 1. Architecture & Module Boundaries
```text
Kernel (packages/database, packages/core) [PROTECTED — UNCHANGED]
   ▲
Domain & Harness (modules/*, packages/plugin-harness, packages/sync-engine)
   ▲
Shared UI Foundation (packages/ui — @nexcore/ui) [NEW IN PHASE 8]
   ├── tokens.css       (Espresso-Fiori Light/Dark semantic tokens + Cozy/Compact density)
   ├── theme.ts         (Theme & density controllers + WCAG 2.2 AA contrast helpers)
   ├── router.ts        (Clean RTL history routing parser/builder + breadcrumbs helper)
   └── components/*     (DataTable, FilterBar, AwesomeBar, ConnectionsBar, ActivityTimeline, Drawer, Modal, etc.)
   ▲
Presentation Shells
   ├── apps/web-shell/client   (Imports @nexcore/ui + local offline @fontsource/cairo)
   ├── apps/owner-pwa          (Shares Espresso-Fiori semantic CSS tokens & Cairo/RTL typography)
   └── apps/desktop/src/ui     (Shares Espresso-Fiori Cozy touch tokens & Cairo/RTL typography)
```

- **Boundary Compliance (`scripts/lint-plugin-boundaries.mjs`):** `packages/ui` is pure browser/DOM TypeScript + React with **zero** `node:sqlite` or SQL imports. All backend mutations continue exclusively through existing `POST /api/action` (`defineAction`) and authenticated endpoints in `apps/web-shell/src/server.ts`.
- **Offline & Windows Cross-Platform Guarantee:** Zero external Google Fonts or CDN URLs. Fonts (`@fontsource/cairo`) and icons (`lucide-react`) bundle locally into Vite `dist/public`, while `apps/owner-pwa` and `apps/desktop/src/ui/index.html` remain self-contained offline HTML using system Arabic fallbacks when served standalone. Server path handling uses `path.join()` / `path.resolve()`.

---

## 2. Espresso-Fiori Token System (`packages/ui`)

### 2.1 Semantic Color Tokens (`[data-theme="light"]` & `[data-theme="dark"]`)
| Token | Light Mode (Frappe Espresso Calm) | Dark Mode (SAP Horizon WCAG 2.2 AA) | Role |
| :--- | :--- | :--- | :--- |
| `--surface-canvas` | `#f8f8f8` | `#101419` | Page canvas & sidebar rail |
| `--surface-base` | `#ffffff` | `#171c22` | Cards, forms, modals, tables |
| `--surface-subtle` | `#f3f3f3` | `#1f262e` | Input wells, table headers, chip backgrounds |
| `--surface-hover` | `#ececec` | `#27303a` | Interactive hover surfaces |
| `--outline-subtle` | `#ededed` | `#2b3440` | Hairline dividers |
| `--outline-strong` | `#d4d4d4` | `#3e4a59` | Input borders & active cards |
| `--ink-primary` | `#171717` | `#f3f4f6` | Headings, primary text, primary CTA fill (`#171717` light / `#f3f4f6` dark) |
| `--ink-on-accent` | `#ffffff` | `#101419` | Text on primary charcoal CTA (`>= 12:1` contrast) |
| `--ink-secondary` | `#525252` | `#c7cdd6` | Labels, metadata (`>= 7:1` contrast) |
| `--ink-muted` | `#737373` | `#9aa4b2` | Hints & placeholders (`>= 4.6:1` WCAG AA contrast) |

Semantic pills reserve color strictly for status meaning:
- `success`: light `#f0faf3` / `#146c43`, dark `#0f2e1f` / `#6ee7b7`
- `warning`: light `#fdf8ed` / `#9a3412`, dark `#2e220d` / `#fcd34d`
- `danger`: light `#fff5f5` / `#b91c1c`, dark `#331518` / `#fda4af`
- `info`: light `#f1f8fe` / `#0369a1`, dark `#112638` / `#7dd3fc`

### 2.2 Density Tokens (`[data-density="cozy" | "compact"]`)
- **`cozy` (Default on `/pos`, `/kds`, and narrow mobile viewports):**
  - `--control-height: 44px` (`2.75rem`), `--table-row-py: 12px`, `--card-pad: 16px`, `--touch-gap: 10px`.
- **`compact` (Default on back-office `/dashboard`, `/orders`, `/catalog`, `/stock`, `/purchases`, `/customers`, `/accounting`, `/settings`):**
  - `--control-height: 32px` (`2rem`), `--table-row-py: 7px`, `--card-pad: 14px`, `--touch-gap: 6px`.
- Users can toggle Theme (`system` | `light` | `dark`) and Density (`auto` | `cozy` | `compact`) in the header with `localStorage` persistence.

---

## 3. URL Routing, Awesome Bar & Keyboard Ergonomics
- **URL Routing (`packages/ui/src/router.ts`):**
  - History API (`window.history.pushState` + `popstate`) synced to canonical paths:
    - `/dashboard`, `/pos`, `/orders`, `/orders/:id`, `/shifts`, `/kds`, `/catalog`, `/stock`, `/purchases`, `/purchases/:id`, `/customers`, `/customers/:id`, `/accounting`, `/settings`, `/settings/:tab`.
  - Sticky Breadcrumbs in `AppLayout` render current section + active record label (e.g. `المبيعات > الفواتير > ORD-1004`).
  - `apps/web-shell/src/server.ts` already provides SPA `index.html` fallback for non-`/api/*` GET paths (verified and covered by Phase 8 integration tests).
- **Global Awesome Bar (`Ctrl+K` / `Cmd+K`):**
  - Keyboard-navigable (`ArrowUp`, `ArrowDown`, `Enter`, `Escape`) fuzzy command palette filtering:
    - Navigation routes & Settings tabs
    - Quick-create commands (`فاتورة شراء جديدة`, `قيد يدوي جديد`, `عميل جديد`, `تبديل الوضع الليلي`, `تبديل الكثافة`)
    - Live catalog SKUs/barcodes, loaded customers (by name / last-4 phone), and recent orders.
- **POS Keyboard Shortcuts & Hold Cart (`PosPage.tsx`):**
  - `F2`: Focus barcode input
  - `F4`: Park/Hold current cart locally (`localStorage` scoped by branch + user, restorable with one click; no DB schema changes)
  - `F9`: Submit checkout when cart & shift are ready (still enforces all backend Manager PIN locks for price overrides/discounts)
  - `Esc`: Close top modal/drawer or clear search/barcode input
- **Accessibility:**
  - All `Modal` and `Drawer` primitives implement `role="dialog"`, `aria-modal="true"`, keyboard focus trapping (`Tab`/`Shift+Tab`), `Escape` dismissal, and `aria-label` coverage on icon-only controls.

---

## 4. Document Connections & Activity Timeline API (`apps/web-shell/src/server.ts`)

### 4.1 Read-Only Endpoint: `GET /api/documents/:docType/:docId/context`
- **Authentication:** Requires valid `HttpOnly` session cookie (`401 UNAUTHENTICATED` otherwise).
- **Supported `docType` & Strict RBAC Matrix:**
  - `'purchase'`: `requireRole(session.roleCode, ['owner', 'manager', 'accountant'])` (`403 RBAC_DENIED` for `cashier`)
  - `'journal_entry'`: `requireRole(session.roleCode, ['owner', 'manager', 'accountant'])` (`403 RBAC_DENIED` for `cashier`)
  - `'order'`: Any authenticated user (`cashier` sees order/stock/payment links; financial `journal_entry` deep link is masked/omitted unless role is `owner | manager | accountant`)
  - `'transfer'`: Any authenticated user (`journal_entry` deep link hidden from `cashier`)
  - `'customer'`: Any authenticated user (returns customer orders summary, loyalty points, and `audit_logs` timeline)
  - Unknown `docType`: `400 INVALID_DOC_TYPE`; missing record: `404 DOCUMENT_NOT_FOUND`.
- **Response Payload (`connections` + `timeline`):**
  - `connections`: Array of typed pills `{ type, id, label_ar, route, badge?, tone? }` linking e.g. Order -> Shift / Customer / Stock Movements / Journal Entry, or Purchase -> Supplier / Warehouse / Journal Entry.
  - `timeline`: Chronological events merged from `audit_logs` (`WHERE (entity_type IN (...) AND entity_id = ?)`, joined with `users` for `actor_name` and `override_by_name`, sanitizing sensitive fields) plus related lifecycle timestamps (order completed/refunded, purchase settlement, transfer dispatch/receive).

### 4.2 Enriched Customers Query (`GET /api/customers`)
- Keep `listCustomerSummaries` in `packages/plugin-harness` untouched.
- In `apps/web-shell/src/server.ts`, run a single batch `GROUP BY customer_id` aggregation on `orders` (`SUM(amount_due_piasters)` excluding voided/refunded orders) to attach `outstanding_balance_piasters` (and `refunded_orders_count`) per customer in `O(1)` extra query — zero N+1 loops, zero schema modifications.
- Client `CustomersPage` applies instant Smart Filter Chips:
  - `all` (`الكل`)
  - `vip` (`عملاء VIP`)
  - `dormant` (`غائبين > 30 يوم` — `last_order_at` null or older than 30 days)
  - `credit` (`لهم رصيد آجل` — `outstanding_balance_piasters > 0`)
- Client Customer Timeline Drawer consumes `/api/documents/customer/:id/context` + `/api/customers/:id/orders` to display chronological timeline items (completed orders, refunds, loyalty points earned, audit updates/notes) and a single-click Arabic WhatsApp outreach link.

---

## 5. Interactive Plugin Manager (`SettingsPage.tsx`)
- Upgrades the `الإضافات` tab using `packages/ui` primitives:
  - Displays each plugin card with `brand_name`, `title_ar`, `version`, `vertical` badge, `requires` dependency pills, and active `ui_slots` count.
  - Shows clear inline feedback if toggling off is blocked by active dependent plugins (respecting `NexCorePluginHarness` reverse-dependency guard).
  - Keeps every active plugin route/widget wrapped in `PluginErrorBoundary` with isolated reset recovery.
