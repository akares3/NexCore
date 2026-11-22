# ADR-019: Phase 8 — `@nexcore/ui` Espresso-Fiori Design System, Document Context API & Lightweight `NexCRM` UX

- **Status:** Proposed (Phase 8 Implementation Record)
- **Date:** 2026-11-22
- **Scope:** `packages/ui/**`, `apps/web-shell/**`, `apps/owner-pwa/**`, `apps/desktop/src/ui/**`, `THIRD_PARTY_NOTICES.md`
- **Related:** `ADR-016`, `ADR-018`, `openspec/changes/phase-8-espresso-fiori-ui/`, `docs/phases/phase-8-plan.md`, `docs/PROCESS.md`

---

## Context
Following the security, plugin-runtime, and financial-parity hardening sealed in `phase-7-accepted` (`8c0cb83`, documented in `ADR-018`), the three presentation shells (`apps/web-shell`, `apps/owner-pwa`, `apps/desktop/src/ui/index.html`) still suffered from visual fragmentation, missing enterprise desk ergonomics, and basic customer filtering:
1. `apps/web-shell` mixed a dark `slate-900` sidebar and bright `indigo-600` buttons with state-only navigation (`useState<NavRoute>`), while `owner-pwa` and `desktop` used separate dark CSS palettes.
2. Operators lacked global `Ctrl+K` command search, History URL deep-linking (`/orders/:id`, `/purchases/:id`, `/customers/:id`, `/settings/:tab`), standardized `DataTable`/`FilterBar` views, accessible keyboard focus traps (`Modal`/`Drawer`), POS keyboard shortcuts, and document-level `Connections & Activity Timeline` visibility.
3. `NexCRM` (`CustomersPage`) needed quick daily operational segments (`VIP`, dormant `> 30` days, outstanding credit `آجل`) and an integrated Customer Timeline without importing B2B pipeline/Kanban/IMAP bloat or AGPLv3 code.

This ADR finalizes the Phase 8 architectural boundaries and contracts proposed in `ADR-016` and `openspec/changes/phase-8-espresso-fiori-ui/`.

---

## Decisions

### 1. `@nexcore/ui` Workspace Boundary (`packages/ui`)
- Introduce a standalone workspace package `@nexcore/ui` (`packages/ui`) containing strictly pure browser/DOM TypeScript + React primitives, CSS semantic tokens, theme/density controllers, URL router/breadcrumb helpers, and POS shortcut/hold-cart serialization helpers.
- **Zero SQL / Kernel Coupling:** `packages/ui` MUST contain **zero** `node:sqlite`, database, or backend module imports (`scripts/lint-plugin-boundaries.mjs` boundary compliance). All state mutations remain routed through `POST /api/action` (`defineAction`) and authenticated endpoints in `apps/web-shell/src/server.ts`.
- **Zero External Network Dependencies & Strict Type Safety:** All fonts (`@fontsource/cairo`) and icons (`lucide-react`) bundle locally with zero external CDN URLs. `packages/ui` enforces `tsconfig.base.json` NodeNext ESM `.js` relative imports and zero `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, or `jest.mock`.

### 2. Espresso-Fiori Light/Dark WCAG 2.2 AA Tokens & `Cozy`/`Compact` Density
- **Semantic Color Tokens (`packages/ui/src/tokens.css` & `tokens-css.ts`):**
  - **Light Mode (`[data-theme="light"]`, Frappe Espresso calm default):** `--surface-canvas: #f8f8f8`, `--surface-base: #ffffff`, `--surface-subtle: #f3f3f3`, `--surface-hover: #ececec`, `--outline-subtle: #ededed`, `--outline-strong: #d4d4d4`, `--ink-primary: #171717`, `--ink-on-accent: #ffffff`, `--ink-secondary: #525252`, `--ink-muted: #737373`.
  - **Dark Mode (`[data-theme="dark"]`, SAP Horizon WCAG 2.2 AA):** `--surface-canvas: #101419`, `--surface-base: #171c22`, `--surface-subtle: #1f262e`, `--surface-hover: #27303a`, `--outline-subtle: #2b3440`, `--outline-strong: #3e4a59`, `--ink-primary: #f3f4f6`, `--ink-on-accent: #101419`, `--ink-secondary: #c7cdd6`, `--ink-muted: #9aa4b2`.
  - **WCAG 2.2 AA Verification:** `computeContrastRatio` in `packages/ui/src/theme.ts` verifies `>= 4.5:1` contrast across primary/secondary/muted ink pairings in both themes. Semantic tones (`success`, `warning`, `danger`, `info`) reserve color strictly for status meaning.
- **Content Density (`[data-density="cozy" | "compact"]`):**
  - `Cozy` (`--control-height: 44px`, `--table-row-py: 12px`, `--card-pad: 16px`, `--touch-gap: 10px`) defaults on `/pos`, `/kds`, and narrow mobile viewports.
  - `Compact` (`--control-height: 32px`, `--table-row-py: 7px`, `--card-pad: 14px`, `--touch-gap: 6px`) defaults on back-office routes (`/dashboard`, `/orders`, `/shifts`, `/catalog`, `/stock`, `/purchases`, `/customers`, `/accounting`, `/settings`).
  - Theme (`light | dark | system`) and Density (`auto | cozy | compact`) preferences persist in `localStorage` via `applyThemeAndDensity`.

### 3. Enterprise Shell Ergonomics, Routing, Accessibility & POS Shortcuts
- **History URL Routing & Breadcrumbs (`packages/ui/src/router.ts`):** `parseAppUrl`, `buildAppUrl`, and `buildBreadcrumbs` synchronize `window.history.pushState` / `popstate` with deep links (`/orders/:id`, `/purchases/:id`, `/customers/:id`, `/stock/:id`, `/settings/:tab`, `/accounting/:tab`), backed by the Web Shell SPA `index.html` fallback.
- **Global `AwesomeBar` (`Ctrl+K` / `Cmd+K`):** Keyboard-navigable (`ArrowUp`, `ArrowDown`, `Enter`, `Escape`) fuzzy command palette (`rankAwesomeBarItems`) indexing routes, quick-create actions, catalog SKUs/barcodes, loaded customers, and recent orders.
- **Accessible `Modal` & `Drawer`:** Both enforce `role="dialog"`, `aria-modal="true"`, `Tab`/`Shift+Tab` focus trapping, and `Escape` dismissal.
- **POS (`NexCash`) Shortcuts & Local Hold-Park (`PosPage.tsx`):** `F2` focuses the barcode input, `F4` parks/resumes held carts locally in branch- and user-scoped `localStorage` (`serializeHeldCarts`/`parseHeldCarts` with zero DB schema mutation), `F9` submits checkout when valid, and `Esc` dismisses/clears. All Phase 7 Manager/Owner PIN overrides, below-cost guards, and the `12%` dine-in service charge remain strictly enforced.

### 4. Read-Only Document Context API & Strict RBAC (`apps/web-shell/src/server.ts`)
- **`GET /api/documents/:docType/:docId/context`:**
  - Strictly read-only (`zero INSERT/UPDATE/DELETE` statements, preserving `lint-plugin-boundaries.mjs` compliance).
  - Requires authenticated `HttpOnly` cookie session (`nexcore_sid`), returning `401` when unauthenticated.
  - Enforces per-document RBAC:
    - `'purchase'` and `'journal_entry'`: restricted to `['owner', 'manager', 'accountant']` (`403 RBAC_DENIED` for `cashier`).
    - `'order'` and `'transfer'`: accessible to authenticated roles, while `journal_entry` connections and financial ledger deep links are redacted/omitted unless the actor holds `owner`, `manager`, or `accountant`.
    - `'customer'`: accessible to authenticated roles with order summary, loyalty points, and `audit_logs` timeline.
    - Unknown `docType` returns `400 INVALID_DOC_TYPE`; missing documents return `404 DOCUMENT_NOT_FOUND`.
  - Returns `connections` (typed deep-link pills) and newest-first `timeline` hydrated from related operational rows (`orders`, `order_payments`, `order_voids`, `purchase_invoices`, `suppliers`, `warehouses`, `stock_movements`, `journal_entries`, `settings`, `customers`) and `audit_logs` joined with `users` (`actor_name`, `override_by_name`), stripping sensitive fields (`phone_search_hmac`, `pin_code_hash`).

### 5. Clean-Room `NexCRM` UX (`twenty-ui` MIT Pattern Inspiration) & Batch Balance Query
- **Batch `GET /api/customers` Enrichment:** Keeps `listCustomerSummaries` in `packages/plugin-harness` untouched and executes a single `GROUP BY customer_id` SQL aggregation over `orders` (`amount_due_piasters > 0` excluding `voided_before_prep`, `voided_after_prep`, `refunded`) to attach `outstanding_balance_piasters` and `refunded_orders_count` in `O(1)` extra query (zero N+1, zero schema changes).
- **Lightweight `NexCRM` (`CustomersPage.tsx`):** Clean-room TypeScript inspired by `twenty-ui` (MIT) UX ergonomics (`Smart Filter Chips`: `all` / `vip` / `dormant` > 30 days / `credit` > 0 + Customer Timeline Side Drawer with KPI summary, `ActivityTimeline`, and Arabic WhatsApp deep link). Zero AGPLv3 `twenty-server`/`twenty-front` code is copied, and all B2B Deals/Pipelines/Kanban/IMAP complexity is explicitly excluded.

### 6. Interactive Plugin Manager & 3-App Offline Token Unification
- **Interactive Plugin Manager (`SettingsPage.tsx`):** Renders plugin cards with `brand_name`, `title_ar`, `version`, `vertical`, `requires` dependency badges, active dependent lock visibility (`getActivePluginDependents` matching `NexCorePluginHarness` reverse-dependency guard), and active `ui_slots` status while keeping every plugin view isolated inside `PluginErrorBoundary`.
- **3-App Token Unification:** `apps/owner-pwa/src/index.ts` (`renderOwnerPwaHtml`) and `apps/desktop/src/ui/index.html` adopt the exact Espresso-Fiori Light (`#f8f8f8`/`#ffffff`/`#171717`) and automatic `@media (prefers-color-scheme: dark)` (`#101419`/`#171c22`/`#f3f4f6`) semantic tokens, `44px` Cozy touch targets, `Cairo` RTL fallback, and `tabular-nums` with zero external CDN links, preserving all existing element IDs, `window.nexcoreBridge` hooks, and Owner PWA parity metrics.

---

## Consequences
- **Protected Kernel Untouched:** All 61 SQLite tables, 16 triggers, 35 chart-of-accounts rows, 7 roles, and 66 permissions from `phase-0-accepted` through `phase-7-accepted` remain completely unmodified.
- **Offline Production Readiness:** Vite builds `apps/web-shell/dist/public` with bundled local `@fontsource/cairo` `.woff2` assets and zero external network calls, verified by `P8-T01`..`P8-T06` and `acceptance/phase-8/run`.
- **Future Phases (`Phase 9+`):** `NexPilot` chat/approval surfaces (`Phase 9`), `Layer A` enterprise reports (`Phase 10`), and Electron desktop views (`Phase 11`) inherit `@nexcore/ui` primitives directly without UI duplication.
