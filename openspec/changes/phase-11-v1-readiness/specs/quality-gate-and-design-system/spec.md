# Delta Specification: Design System Guide, `Zero AI-Slop` Localization & Quality Tooling

## Added / Modified Requirements

### Requirement: Authoritative `DESIGN.md` & Full `AR/EN` `Zero AI-Slop` Audit
- `docs/architecture/DESIGN.md` SHALL document the Espresso-Fiori light palette, SAP Horizon WCAG 2.2 AA dark mode, offline `Cairo` typography with `tabular-nums`, fixed `52px` left icon rail across `AR/EN` toggles, `Cozy` (`44px`) vs `Compact` (`32px`) densities, and strict 1–3 word action microcopy rules.
- All legacy Arabic-only modals identified in Phase 10 `P2-3` (`ShiftsPage.tsx`, `OrdersPage.tsx`, `SettingsPage.tsx`) plus `PilotPage.tsx` and `apps/owner-pwa/public/index.html` SHALL support full bilingual `AR/EN` switching with zero code jargon, zero `innerHTML`, zero external CDN links, while preserving existing contract markers (`'مقفولة ضد الإيقاف'`, `'1 UI Slot'`, `'ربط المساعدين ومراجعة المقترحات'`).

### Requirement: Report-Only Dead Code Scanner, Bundle Weight Budget & Isolated Mutation Checks
- `scripts/scan-dead-code.mjs` (`pnpm scan:dead`) SHALL report unused source files/exports without auto-deleting any file.
- `scripts/weigh-dist.mjs` (`pnpm weigh:dist`) SHALL measure compiled `dist/` sizes and enforce offline bundle weight budgets.
- `scripts/mutation-check.mjs` (`pnpm test:mutation`) SHALL copy workspace/target source files into an isolated `os.tmpdir()` directory, run `vitest` directly against mutated source TS (never stale `dist/`), verify 100% mutant kill detection across critical financial and security invariants (`tax-and-rounding.ts`, `retail-actions.ts`, `action-entitlement-guard.ts`, `offline-license.ts`, `proposal-gate.ts`), and clean up leaving `git status` 100% untouched.

#### Scenario: Quality gate tools execute cleanly on Windows without modifying repo files
- **WHEN** `pnpm scan:dead`, `pnpm weigh:dist`, and `pnpm test:mutation` run against clean `HEAD`
- **THEN** all three checks SHALL pass with zero untracked or modified repository files left behind
