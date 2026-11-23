# Change: Phase 8 — NexCore Espresso-Fiori Unified Design System (`packages/ui`) & Lightweight `NexCRM` UX

- **Status:** ARCHIVED & SIGNED (`phase-8-accepted`)
- **Signed Commit Snapshot:** `88c6dfaa70d7ec3f3011b3dd06517a66e1ce1097`
- **Signer:** `antigravity-reviewer` (`Claude Sonnet 4.6 Thinking`, Fresh Independent Context)
- **Verification Gate:** `acceptance/phase-8/run` (`P8-T01` .. `P8-T06` verified)
- **Architecture Reference:** [ADR-016](../../../docs/adr/ADR-016-espresso-fiori-design-system-and-ux.md) · [ADR-019](../../../docs/adr/ADR-019-phase8-ui-package-and-nexcrm-ux.md) · [Phase 8 Plan](../../../docs/phases/phase-8-plan.md) · [Phase 8 Review](../../../docs/reviews/phase-8-review.md)
- **Benchmarks & Clean-Room Boundaries:**
  - **`ERPNext` / Frappe `Espresso` + `SAP Fiori Horizon`:** Visual calm, semantic status pills, `Cozy`/`Compact` density switching, URL Routing + Breadcrumbs, `Ctrl+K` Awesome Bar, unified `DataTable` & `FilterBar`, and Document `Connections` + `Activity Timeline` (`D:\Brave Downloads\Gits\erpnext` GPLv3 referenced as clean-room UX/domain spec only — **zero GPLv3 code copied**).
  - **`Twenty` (`NexCRM` UX):** Lightweight smart filter chips (`الكل` / `VIP` / `غائبين > 30 يوم` / `آجل`) and Customer Timeline Side Drawer (`D:\Brave Downloads\Gits\twenty` AGPLv3 core **strictly uncopied**; clean-room TypeScript inspired by `twenty-ui` MIT UX patterns only, zero B2B Deals/Pipelines/Kanban/IMAP bloat).

---

## Why (Problem Statement)
1. **Fragmented Aesthetics Across 3 Shells:** `apps/web-shell` (dark `slate-900` sidebar + loud `indigo-600` buttons), `apps/owner-pwa` (`NexPulse`), and `apps/desktop/src/ui/index.html` currently share zero design tokens or primitives.
2. **Missing Enterprise ERP Ergonomics:** State-only navigation (`useState<NavRoute>`) breaks browser Back/Forward and record deep links; there is no global `Ctrl+K` Awesome Bar, no standardized sortable/filterable `DataTable`, no Document `Connections & Activity Timeline`, no interactive plugin dependency UI, no automatic WCAG 2.2 AA dark mode, and no density distinction between touch POS (`Cozy`) and dense back-office screens (`Compact`).
3. **Basic Customer Directory (`NexCRM`):** Needs quick daily action filters (`VIP`, dormant `> 30` days, outstanding credit `آجل`) and an integrated Customer Timeline side drawer without slowing down retail/F&B cashiers with B2B CRM overhead.

---

## Scope of Phase 8
1. **New Shared Package `@nexcore/ui` (`packages/ui`):**
   - CSS semantic design tokens (`--surface-*`, `--ink-*`, `--outline-*`, `--elevation-*`, semantic status tones) with automatic `[data-theme="light" | "dark"]` (WCAG 2.2 AA `>= 4.5:1` contrast) and `[data-density="cozy" | "compact"]` (`44px` touch vs `32px` back-office controls), bundled offline `Cairo` RTL + `tabular-nums`.
   - Reusable enterprise primitives: `Button`, `Card`, `Badge`, `StatCard`, `PageHeader`, `Breadcrumbs`, `DataTable`, `FilterBar`, `AwesomeBar` (`Ctrl+K`), `ConnectionsBar`, `ActivityTimeline`, `Drawer`, `Modal` (focus trap + `Escape`), `EmptyState`, and `ToastStack`.
2. **Web Shell UX & Security-Preserving Backend Read Context (`apps/web-shell`):**
   - History URL Routing (`/dashboard`, `/pos`, `/orders`, `/orders/:id`, `/purchases`, `/purchases/:id`, `/customers`, `/customers/:id`, `/accounting`, `/settings/:tab`, etc.) + Breadcrumbs.
   - `Ctrl+K` Awesome Bar searching routes, quick actions, catalog SKUs, customers (last-4 phone), and recent orders.
   - POS (`NexCash`) & Kitchen (`NexKitchen`) adopting `Cozy` density + keyboard shortcuts (`F2` focus barcode, `F4` Hold/Park Cart locally in browser storage/state without touching schema, `F9` checkout, `Esc` clear/close) + preserved Manager/Owner PIN locks.
   - Read-only `GET /api/documents/:docType/:docId/context` endpoint (authenticated via `HttpOnly` cookie + per-document RBAC) hydrating Document `Connections` & `ActivityTimeline` from `audit_logs` and linked GL/stock records.
   - Interactive Plugin Manager in `SettingsPage` showing `requires` dependency badges, active dependent guard feedback, and `ui_slots` live status inside `PluginErrorBoundary`.
3. **Lightweight `NexCRM` UX (`CustomersPage.tsx` + `/api/customers`):**
   - Batch-computed `outstanding_balance_piasters` (zero N+1, zero schema change), smart filter chips (`الكل`, `VIP`, `غائبين > 30 يوم`, `آجل`), and Customer Timeline Drawer (orders, refunds, loyalty points, audit notes, and Arabic WhatsApp deep link).
4. **3-App Visual Unification (`apps/owner-pwa`, `apps/desktop/src/ui/index.html`):**
   - Align `NexPulse` HTML snapshot and Electron offline cashier HTML shell to Espresso-Fiori Light/Dark semantic tokens, `Cairo` RTL, and `Cozy` touch targets.

---

## Non-Negotiable Safety & Non-Regression Guarantees
- **Zero Impact on Protected Kernel (`phase-0-accepted` .. `phase-7-accepted`):** All **61 SQLite tables**, **16 triggers**, **35 chart-of-accounts rows**, **7 roles**, and **66 permissions** remain completely untouched.
- **Zero Linter/Type Bypasses & Zero External Network Calls:** Zero `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`; 100% offline bundle with zero CDN fetches; all Windows paths use `path.join()` / `path.resolve()`.
- **Swarm Governance:** Built by isolated `Gemini 4 Hydrogen (High)` workers (`workspace: "share"`), audited independently by a fresh `Gemini 4 Neon (XHigh)` reviewer (no `fork`), and sealed via `acceptance/phase-8/run` + `sign-phase.mjs`.
