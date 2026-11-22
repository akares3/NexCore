# Phase 8 Implementation Tasks & Swarm Ownership (`Antigravity Swarm`)

> **Governance Rules (`docs/PROCESS.md`):**
> - Every Builder worker (`gemini-4-hydrogen-high`) runs in an isolated `workspace: "share"` copy owning strictly non-overlapping files.
> - **FORBIDDEN for Coordinator & Builders:** Executing `node scripts/sign-phase.mjs` or modifying `phase-0..7` protected kernel files (`packages/database`, `packages/core`, `modules/*`, `packages/plugin-harness`, `packages/sync-engine`).
> - Zero `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, `jest.mock`.

---

## Worker Assignments (Non-Overlapping File Ownership)

### 1. Worker `p8-ui-kit` (`packages/ui/**`)
- **Owned Files:**
  - `packages/ui/package.json` (`@nexcore/ui`, scripts: `build`, `typecheck`, `lint`, deps: `react` peer/dev)
  - `packages/ui/tsconfig.json`, `packages/ui/tsconfig.build.json`
  - `packages/ui/src/tokens.css` (Espresso-Fiori Light/Dark WCAG 2.2 AA semantic tokens + `Cozy` 44px / `Compact` 32px density tokens + print/scrollbar styles)
  - `packages/ui/src/theme.ts` (`resolveEffectiveTheme`, `resolveRouteDensity`, contrast utility constants, `localStorage` helpers)
  - `packages/ui/src/router.ts` (Clean RTL URL parser/serializer for `/dashboard`, `/pos`, `/orders/:id`, `/purchases/:id`, `/customers/:id`, `/settings/:tab`, breadcrumb builder)
  - `packages/ui/src/components/` (`Button.tsx`, `Card.tsx`, `Badge.tsx`, `StatCard.tsx`, `PageHeader.tsx`, `Breadcrumbs.tsx`, `DataTable.tsx`, `FilterBar.tsx`, `AwesomeBar.tsx`, `ConnectionsBar.tsx`, `ActivityTimeline.tsx`, `Drawer.tsx`, `Modal.tsx`, `EmptyState.tsx`, `ToastStack.tsx`)
  - `packages/ui/src/index.ts`
  - `packages/ui/test/ui-kit.test.ts` (Covers `P8-T01`: tokens, Light/Dark contrast compliance, `Cozy`/`Compact` density rules, URL router roundtrip, `DataTable` sorting/empty states, `AwesomeBar` fuzzy matching)

### 2. Worker `p8-shell-api` (`apps/web-shell/src/server.ts`, `apps/owner-pwa/**`, `apps/desktop/src/ui/**`, API tests)
- **Owned Files:**
  - `apps/web-shell/src/server.ts`:
    - Add `GET /api/documents/:docType/:docId/context` with `HttpOnly` cookie check (`401`), strict RBAC per `docType` (`403` for `cashier` on `purchase`/`journal_entry`, GL link redaction for `cashier` on `order`/`transfer`), returning `connections` and `audit_logs`-hydrated `timeline`.
    - Enrich `GET /api/customers` in `O(1)` extra batch query with `outstanding_balance_piasters` & `refunded_orders_count` (zero N+1, zero schema change, zero edits to `packages/plugin-harness`).
  - `apps/owner-pwa/src/index.ts` (Align `renderOwnerPwaHtml` with Espresso-Fiori Light + automatic `prefers-color-scheme: dark` tokens & `Cairo`/RTL semantics while preserving all parity metrics/tests).
  - `apps/desktop/src/ui/index.html` (Align offline Electron cashier HTML with Espresso-Fiori `Cozy` 44px touch targets + Light/Dark tokens while preserving all element IDs and `window.nexcoreBridge` hooks).
  - `apps/web-shell/test/phase8-context-crm.test.ts` (Covers `P8-T02` & `P8-T03`: `401`/`403` RBAC on `/api/documents/:docType/:docId/context`, SPA URL fallback on `/orders/ord_1` & `/settings/plugins`, batch `outstanding_balance_piasters`, offline `renderOwnerPwaHtml` & desktop HTML token alignment)

### 3. Worker `p8-client-ux` (`apps/web-shell/client/**`, `apps/web-shell/package.json`, `apps/web-shell/tailwind.config.cjs`)
- **Owned Files:**
  - `apps/web-shell/package.json` (Add `"@nexcore/ui": "workspace:*"`)
  - `apps/web-shell/tailwind.config.cjs` & `apps/web-shell/client/index.html` & `apps/web-shell/client/src/index.css` (Import `@nexcore/ui/tokens.css`, map semantic colors, remove slate/indigo hardcoding)
  - `apps/web-shell/client/src/lib/types.ts` & `apps/web-shell/client/src/lib/api.ts` (Add `DocumentContextResponse`, `outstanding_balance_piasters`, `fetchDocumentContext`)
  - `apps/web-shell/client/src/components/UiPrimitives.tsx` (Re-export `@nexcore/ui` primitives cleanly) & `apps/web-shell/client/src/components/Layout.tsx` (Calm Espresso-Fiori sidebar, sticky `Breadcrumbs`, Theme & Density toggles, `Ctrl+K` `AwesomeBar` trigger, `PluginErrorBoundary`)
  - `apps/web-shell/client/src/App.tsx` (Wire History URL routing + deep-link `selectedId` / `settingsTab` props)
  - `apps/web-shell/client/src/pages/LoginScreen.tsx` & `DashboardPage.tsx` (Espresso-Fiori neutral palette + Light/Dark parity)
  - `apps/web-shell/client/src/pages/PosPage.tsx` & `KdsPage.tsx` (`Cozy` touch density + `F2`/`F4` local Hold-Park cart/`F9`/`Esc` shortcuts + preserved PIN modals)
  - `apps/web-shell/client/src/pages/OrdersPage.tsx`, `PurchasesPage.tsx`, `StockPage.tsx`, `CatalogPage.tsx`, `AccountingPage.tsx`, `ShiftsPage.tsx` (`Compact` density, `DataTable` + `FilterBar`, `ConnectionsBar` & `ActivityTimeline` in inspected document drawers)
  - `apps/web-shell/client/src/pages/CustomersPage.tsx` (`Twenty`-style Smart Filter Chips `الكل` / `VIP` / `غائبين > 30 يوم` / `لهم رصيد آجل` + Customer Timeline Side Drawer)
  - `apps/web-shell/client/src/pages/SettingsPage.tsx` (Interactive Plugin Manager cards showing `requires` dependencies, active-dependent lock feedback, `ui_slots` status, and URL tab deep-linking)

### 4. Worker `p8-gate-docs` (`feature_list.json`, `acceptance/phase-8/run`, `docs/adr/ADR-019*`, `docs/diagrams/phase-8*`)
- **Owned Files:**
  - `feature_list.json` (Append Phase 8 entries `P8-T01` .. `P8-T06` without editing Phase `0..7` entries)
  - `docs/adr/ADR-019-phase8-ui-package-and-nexcrm-ux.md`
  - `docs/diagrams/phase-8.mmd` & `docs/diagrams/phase-8.html` (100% offline interactive architecture explainer following `archify` pattern)
  - `acceptance/phase-8/run` (Runs `verify-signoff --phase 7`, clean git check, `pnpm verify`, `lint-forbidden.sh`, `lint-plugin-boundaries.mjs`, Phase 8 Vitest suites, `verify-manifest --phase 8`, `write-acceptance-result --phase 8`)

---

## Acceptance Test IDs (`feature_list.json` — Phase 8)
- `P8-T01`: `@nexcore/ui` Espresso-Fiori Light/Dark WCAG 2.2 AA tokens, `Cozy`/`Compact` density rules, RTL URL router & breadcrumb builder, `DataTable`/`FilterBar`, and `AwesomeBar` fuzzy command search
- `P8-T02`: Web-Shell `GET /api/documents/:docType/:docId/context` auth/RBAC (`401`/`403` cashier block on purchase/GL, redacted GL link on order, full `Connections` + `audit_logs` timeline for authorized roles) and SPA URL deep-link serving
- `P8-T03`: Batch `GET /api/customers` `outstanding_balance_piasters` & `refunded_orders_count` enrichment (zero N+1) + `CustomersPage` Smart Filter Chips (`all`, `vip`, `dormant > 30d`, `credit > 0`) & Customer Timeline Drawer (zero B2B bloat)
- `P8-T04`: Interactive `PosPage` `F2`/`F4` local Hold-Park/`F9`/`Esc` shortcuts & `Modal`/`Drawer` focus-trap/`Escape` behavior preserving all Manager PIN locks
- `P8-T05`: Interactive Plugin Manager dependency graph display & reverse-dependency lock visibility inside `PluginErrorBoundary`, plus `apps/owner-pwa` & `apps/desktop` Espresso-Fiori token alignment
- `P8-T06`: Full offline Vite production build (`apps/web-shell/dist/public`) zero-CDN asset verification & zero-regression across Phase `0..7` suites

---

## Phase Gate & Sign-Off Sequence
1. Coordinator merges all 4 worker branches cleanly and runs `pnpm verify`, `bash scripts/lint-forbidden.sh`, `node scripts/lint-plugin-boundaries.mjs`, `node scripts/verify-signoff.mjs --phase 7`.
2. **Fresh Independent Reviewer (`phase8-reviewer`, `Gemini 4 Neon XHigh`, NO `fork`)** executes two-axis audit -> writes `docs/reviews/phase-8-review.md` -> runs `bash acceptance/phase-8/run` -> signs `node scripts/sign-phase.mjs --phase 8 --signer antigravity-reviewer` (`phase-8-accepted`).
3. Archive `openspec/changes/phase-8-espresso-fiori-ui/` -> update `openspec/specs/` and `PROJECT_STATUS.md` and `docs/nexcore-map.html`.
