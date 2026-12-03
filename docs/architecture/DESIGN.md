# NexCore Visual & UX Design Constitution (`DESIGN.md`)

**Status:** Authoritative Design Standard (`V1.0` / `Phase 11`)  
**Source Tokens:** `packages/ui/src/tokens.css`, `packages/ui/src/theme.ts`, `apps/web-shell/client/src/components/Layout.tsx`  
**Principles:** Quiet enterprise clarity (`Frappe Espresso` Light + `SAP Horizon` WCAG 2.2 AA Dark), `100%` offline assets, zero visual clutter, and bilingual `AR/EN` layout stability.

---

## 1. Color System & Contrast (`WCAG 2.2 AA >= 4.5:1`)

Color is **reserved strictly for meaning** (status, alerts, financial balances, and primary actions). Decorative gradients, neon glows, and multi-hue backgrounds are forbidden.

### 1.1 Light Mode — `Frappe Espresso` (`[data-theme="light"]`)

| Token | Hex | Role |
|---|---|---|
| `--surface-canvas` | `#f8f8f8` | App canvas & workspace backdrop |
| `--surface-base` | `#ffffff` | Cards, tables, rail, top bar, modals |
| `--surface-subtle` | `#f3f3f3` | Secondary panels, zebra headers, badges |
| `--surface-hover` | `#ececec` | Interactive row & button hover surface |
| `--outline-subtle` | `#ededed` | Hairline dividers & card borders |
| `--outline-strong` | `#d4d4d4` | Input borders & active separators |
| `--ink-primary` | `#171717` | Primary headings, body text, primary CTA fill (`#171717` on `#ffffff` > `16:1`) |
| `--ink-on-accent` | `#ffffff` | Text on primary `#171717` action buttons |
| `--ink-secondary` | `#525252` | Secondary labels & metadata (`> 7:1` on `#ffffff`) |
| `--ink-muted` | `#737373` | Captions, placeholders, inactive icons (`>= 4.5:1` on `#ffffff`) |

**Light Semantic Status Tones:**
- **Success:** bg `#f0faf3` · ink `#146c43` · border `#bbf7d0`
- **Warning:** bg `#fdf8ed` · ink `#9a3412` · border `#fde68a`
- **Danger:** bg `#fff5f5` · ink `#b91c1c` · border `#fecaca`
- **Info:** bg `#f1f8fe` · ink `#0369a1` · border `#bae6fd`

### 1.2 Dark Mode — `SAP Horizon` (`[data-theme="dark"]`, WCAG 2.2 AA `>= 4.5:1`)

| Token | Hex | Role |
|---|---|---|
| `--surface-canvas` | `#101419` | Deep slate app canvas |
| `--surface-base` | `#171c22` | Elevated cards, rail, modals |
| `--surface-subtle` | `#1f262e` | Subtle containers & table headers |
| `--surface-hover` | `#27303a` | Interactive hover surface |
| `--outline-subtle` | `#2b3440` | Hairline dividers |
| `--outline-strong` | `#3e4a59` | Input & focus boundaries |
| `--ink-primary` | `#f3f4f6` | High-contrast primary ink (`> 14:1` on `#171c22`) |
| `--ink-on-accent` | `#101419` | Ink on high-contrast light accent controls |
| `--ink-secondary` | `#c7cdd6` | Secondary labels (`> 9:1` on `#171c22`) |
| `--ink-muted` | `#9aa4b2` | Muted metadata (`>= 4.5:1` on `#171c22` & `#1f262e`) |

**Dark Semantic Status Tones:**
- **Success:** bg `#0f2e1f` · ink `#6ee7b7` · border `#1e4d35`
- **Warning:** bg `#2e220d` · ink `#fcd34d` · border `#594119`
- **Danger:** bg `#331518` · ink `#fda4af` · border `#61262c`
- **Info:** bg `#112638` · ink `#7dd3fc` · border `#1f4463`

---

## 2. Offline Typography & Numeric Discipline

- **Font Stack:** `--font-sans: 'Cairo', 'Segoe UI', Tahoma, system-ui, sans-serif;`
- **100% Offline Fonts:** `@fontsource/cairo` (`woff2` / `woff` weights `400`, `500`, `600`, `700`, `800`) MUST be bundled locally inside `apps/web-shell/dist/public/assets/`. External font CDNs (`fonts.googleapis.com`, `fonts.gstatic.com`) are strictly forbidden.
- **Tabular Numerals (`.tabular-nums`):** Every monetary figure (piasters / EGP), tax calculation, stock quantity, invoice number, timestamp, and KPI stat MUST apply `font-variant-numeric: tabular-nums` so columns align vertically without jitter.
- **Integer-First Precision:** All accounting & POS calculations run in integer `piasters` (and `milli-piasters` for unit costs) and format cleanly at render time only.

---

## 3. Spatial Layout & Fixed `52px` Slim Left Icon Rail

- **Fixed Left Navigation Rail (`52px` collapsed / `216px` expanded):**
  - The Slim Icon Rail MUST remain anchored permanently on the **LEFT** (`dir="ltr"` container on the shell rail) regardless of whether the active language is Arabic (`RTL` content canvas) or English (`LTR` content canvas).
  - Toggling `AR <-> EN` flips `dir` on the main workspace content (`rtl` vs `ltr`) while keeping the `52px` left icon rail, top bar geometry, and launcher logo position **100% fixed** so muscle memory never breaks.
- **Progressive Radii & Elevation:**
  - Controls/inputs/buttons: `--radius-control: 8px`
  - Cards & containers: `--radius-card: 12px`
  - Dialogs & modals: `--radius-dialog: 16px`
  - Pills & badges: `--radius-pill: 9999px`
  - Subtle hairline borders (`1px solid var(--outline-subtle)`) + `--elevation-sm`/`--elevation-md` instead of heavy drop shadows.
- **Keyboard Focus:** Every interactive element MUST preserve `:focus-visible` with `--focus-ring`.

---

## 4. Adaptive Density (`Cozy` vs `Compact`)

Resolved automatically via `resolveEffectiveDensity(route, preference)` in `packages/ui/src/theme.ts`:

| Mode | CSS Selector | Control Height | Table Row Vertical Pad | Card Pad | Touch Gap | Default Routes |
|---|---|---|---|---|---|---|
| **Cozy (Touch)** | `[data-density="cozy"]` | `44px` | `12px` | `16px` | `10px` | `/pos`, `/kds`, viewports `< 768px` |
| **Compact (Back-Office)** | `[data-density="compact"]` | `32px` | `7px` | `14px` | `6px` | Dashboard, Accounting, Stock, CRM, Reports, Settings, Pilot |

---

## 5. Microcopy, Bilingual `AR/EN` & Zero Code Jargon

1. **1–3 Word Action Labels:** Buttons, tabs, and navigation items MUST use concise, action-oriented labels (`1–3` words max, e.g., `حفظ` / `Save`, `إضافة صنف` / `Add Item`, `تجربة الطباعة` / `Test Print`, `مزامنة الآن` / `Sync Now`).
2. **Zero Explanatory Sentences in Controls:** Never put full sentences, parenthetical hints, or instructions inside buttons, status badges, or short input placeholders.
3. **Zero Code Jargon:** Never expose SQL table names (`sync_outbox`, `journal_entries`), code identifiers (`defineAction`, `NEXCORE_SUPABASE_KEY`), HTTP verbs/routes (`/api/action`), or stack traces in user-facing UI copy. Translate internal codes into plain business Arabic & English (`AR` + `EN` dictionary in `apps/web-shell/client/src/lib/i18n.tsx` & `packages/ui/src/i18n.ts`).
4. **Pure Language Separation:** Keep Arabic views purely Arabic (aside from product/brand proper nouns like `NexCore`, `NexCash`, `NexPilot`, `POS`, `PIN`, `ACP`, `Ollama`) and English views purely English—never clutter buttons with mixed bilingual labels.

---

## 6. Security & Offline Hygiene Rules

- **Zero `innerHTML` / `dangerouslySetInnerHTML`:** All UI views, receipts, print previews, and AI markdown/text rendering MUST use safe React elements with zero raw HTML injection.
- **Zero External CDN URLs:** No `<script>`, `<link>`, `@import`, or `fetch()` targeting external CDNs (`cdn.jsdelivr.net`, `unpkg.com`, `fonts.googleapis.com`, etc.) in `apps/web-shell`, `apps/owner-pwa`, `packages/ui`, or offline HTML diagrams.
- **Plugin Slot Isolation:** Every dynamic slot (`<PluginSlotHost slotKind="..." />`) MUST wrap each plugin widget inside `PluginErrorBoundary` so a faulty external plugin never crashes Core POS or Accounting.

---

## 7. `Zero AI-Slop` Pre-Ship Checklist

Before signing off any UI PR or Phase:
- [ ] All buttons & tabs are `1–3` words in both `AR` and `EN` (no generic filler paragraphs).
- [ ] Zero code jargon, SQL terms, env var names, or raw stack traces visible in UI.
- [ ] Switching `AR <-> EN` translates 100% of labels, modals, and errors while keeping the `52px` left icon rail fixed on the left.
- [ ] Both `[data-theme="light"]` (`Frappe Espresso`) and `[data-theme="dark"]` (`SAP Horizon`) pass `>= 4.5:1` contrast.
- [ ] Numeric/currency cells use `.tabular-nums`.
- [ ] POS/KDS enforce `44px` (`Cozy`) touch targets; back-office tables default to `32px` (`Compact`).
- [ ] Zero `innerHTML`, zero `dangerouslySetInnerHTML`, zero external CDN URLs, zero `any`.
- [ ] Offline bundle `apps/web-shell/dist/public` stays `<= 5 MB` with single JS chunks `<= 1.5 MB`.
