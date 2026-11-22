# ADR-016: NexCore Espresso-Fiori Design System & Unified Enterprise UX Shell

- **Status:** Proposed (Approved — Scheduled for Phase 8 Unified `packages/ui`)
- **Date:** 2026-11-22
- **Scope:** `packages/ui/**`, `apps/web-shell/client/**`, `apps/desktop/**`, `apps/owner-pwa/**`
- **Related:** `ADR-012`, `ADR-013`, `ADR-014`, `ADR-015`, `ADR-017`

## Context
Benchmarking `apps/web-shell` against **ERPNext / Frappe UI (Espresso Design System)** and **SAP Design System (Fiori / Horizon)** revealed three structural UX weaknesses in the initial V1 frontend:
1. **Fragmented Aesthetics Across 3 Shells:** `apps/web-shell` (light canvas + dark `slate-900` sidebar + bright `indigo-600` primary accent), `apps/desktop/src/ui/index.html` (dark raw HTML), and `apps/owner-pwa` (dark vanilla JS) share zero design tokens or primitives.
2. **Missing Enterprise ERP Ergonomics:** State-based navigation (`useState<NavRoute>`) breaks browser back/forward, refresh persistence, and record deep-linking; there is no global command palette (`Ctrl+K`), no standardized FilterBar/DataGrid, no Document Connections/Timeline pattern, minimal keyboard accessibility, and no dark mode.
3. **One-Size-Fits-All Density:** Touch-heavy cashier (`NexCash`) and kitchen (`NexKitchen`) screens share the same control density as data-dense back-office accounting (`NexBooks`), purchasing, and multi-branch stock screens.

## Decisions
1. **Adopt the "NexCore Espresso-Fiori" Visual Language (Shared Semantic Tokens):**
   - Create a single shared token & primitive foundation (`packages/ui` or unified CSS token layer imported by `apps/web-shell`, `apps/desktop`, and `apps/owner-pwa`).
   - **Frappe Espresso Calm Neutral Palette:**
     - Replace the heavy dark sidebar and loud `indigo-600` primary accent with a serene light-neutral workspace:
       - Canvas & Sidebar: `--surface-gray-1` (`#f8f8f8`), Elevated Cards/Forms: `--surface-base` (`#ffffff`), Soft Input Wells: `--surface-gray-2` (`#f3f3f3`).
       - Hairline Dividers: `--outline-gray-1` (`#ededed`) / `--outline-gray-2` (`#e2e2e2`).
       - Primary CTA & Ink: Charcoal Black `--ink-gray-9` (`#171717`), Secondary Text `--ink-gray-6` (`#525252`), Muted Hints `--ink-gray-5` (`#7c7c7c`).
       - **Color Reserved for Meaning Only:** Semantic soft-tinted status pills (e.g., Paid/Synced green `#f0faf3`/`#14804d`, Overdue/Void red `#fff5f5`/`#b41d1d`, Draft/Pending amber `#fdf8ed`/`#bd3e0c`, Info blue `#f1f8fe`/`#0375d3`).
     - Multi-layered subtle elevations (`--elevation-sm` .. `--elevation-xl`) with subtle inner top highlights, progressive radii (`8px` controls/inputs, `12px` cards/menus, `16px` dialogs, `9999px` badges), and keyboard-only `:focus-visible` rings.
   - **SAP Horizon 3-Tier Semantic Tokens & Automatic Dark Mode (WCAG 2.2 AA):**
     - All components consume semantic tokens (`--surface-*`, `--ink-*`, `--outline-*`, `--surface-elevation-1/2/3`) that flip automatically under `[data-theme="dark"]` (Light / Dark / System) without scattered `dark:` class overrides, targeting WCAG 2.2 AA contrast.
   - **Bilingual Numeric Typography:**
     - Pair offline **`Cairo`** (Arabic RTL prose & headers) with **`Inter Variable`** (weight `420` regular + `tabular-nums`) for numbers, currency piasters, SKUs, and English technical identifiers.

2. **SAP Fiori Content Density Switching (`Cozy` vs `Compact`):**
   - Implement a root density attribute (`data-density="cozy" | "compact"`):
     - **`Cozy` (`44px` / `2.75rem` minimum touch targets):** Default on `NexCash` (POS), `NexKitchen` (KDS), and `NexPulse` mobile views.
     - **`Compact` (`32px` / `2rem` controls & dense table rows):** Default on back-office modules (`NexBooks`, `NexStock`, `Purchases`, `Orders`, `Catalog`, `Settings`), showing significantly more rows per viewport without shrinking font readability.

3. **ERPNext Desk + SAP Fiori Core UX Floorplans:**
   - **Global Awesome Bar (`Ctrl+K` / `Cmd+K`):** Sticky top-bar command palette with instant fuzzy search across navigation, quick-create actions (`فاتورة شراء جديدة`, `قيد يدوي جديد`), items/SKUs, customers (last-4 phone), orders, and reports.
   - **Real URL Routing & Breadcrumbs:** Replace `useState<NavRoute>` with hash/history routing (`/pos`, `/stock`, `/orders/:id`, `/purchases/:id`, `/accounting/gl`) and sticky header breadcrumbs so refresh, back/forward, and record links work reliably.
   - **Unified List Report & Filter Bar:** Standardized enterprise table component with quick search, facet filters (branch, status, date range, payment method), column sorting, saved filter presets, and empty/loading states.
   - **ERPNext Document Object View (`Connections` + `Activity Timeline`):**
     - Business documents (Orders, Purchase Invoices, Transfers, Journal Entries, Stock Counts) display:
       - Top status pill + primary/secondary action bar + **Connections Pill Bar** linking directly to related records (e.g., `1 حركة مخزن` | `1 قيد محاسبي` | `+ تسجيل دفعة`).
       - Bottom **Activity Timeline** hydrated from `audit_logs` showing chronological field/status changes and actor provenance.
   - **Live Plugin UI Slot Registry & Per-Slot `React ErrorBoundary`:**
     - Wire `PluginRegistry.uiSlots` dynamically into `Layout.tsx` and wrap every plugin route/widget in an isolated `ErrorBoundary` so a failing plugin never interrupts `NexCash` checkout.
   - **Accessibility & Keyboard Discipline:**
     - Focus traps + `Escape` close on all Modals/Drawers, full `aria-label` coverage, and dedicated POS keyboard shortcuts (`F2` focus barcode, `F4` hold/park cart, `F9` checkout, `Esc` clear).

## Consequences
- `apps/web-shell`, `apps/desktop`, and `apps/owner-pwa` (`NexPulse`) share one cohesive, calm, high-trust visual identity matching ERPNext Espresso's elegance and SAP Fiori's enterprise density.
- All subsequent screens (Recipes, Floor Plan, Courier COD, Balance Sheet, Ledger Preview, NexPilot Chat) are built once on top of clean, reusable primitives instead of accumulating inconsistent one-off styles.
- Zero impact on the protected 61-table SQLite schema or `pnpm verify` Node-only backend gates.
