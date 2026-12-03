# Phase 11 Proposal: Complete V1.0 Platform Readiness (Decoupling, Offline Licensing, NexPilot Chat, Thermal Printing & Supabase Sync)

- **Change ID:** `phase-11-v1-readiness`
- **Target Phase:** `Phase 11` (`V1.0` Platform Readiness — prior to `Phase 12` Windows `Electron .exe` packaging)
- **Governance Alignment:** [OWNER_VISION.md](../../OWNER_VISION.md) · [AGENTS.md](../../AGENTS.md) · [PROCESS.md](../../docs/architecture/PROCESS.md) · [ADR-014](../../docs/architecture/adr/ADR-014-desktop-electron-and-thermal-printer.md)
- **Baseline Guarantee:** Zero DDL changes to the protected **61 SQLite tables**, **16 Triggers**, **35 GL accounts**, **7 roles**, and **66 permissions** (`packages/database/src/ddl.ts` untouched); zero changes to `modules/pos/src/actions/order-actions.ts`, `scripts/sign-phase.mjs`, or signed acceptance harnesses `phase-0-accepted` through `phase-10-accepted`.

---

## 1. Why & Business Value (Aligned with `OWNER_VISION.md`)

After sealing `phase-10-accepted` (`d8768ba`), **Phase 11** completes every platform, commercial-protection, AI UX, hardware, cloud-sync, and visual-quality requirement needed for **V1.0 commercial readiness** before wrapping the Windows `.exe` installer in `Phase 12`:

1. **Safe Cleanup & 5-Zone Plugin Decoupling (`Everything-is-a-Plugin`):**
   - Consolidate duplicate `resolveBranch*` helpers into `@nexcore/core`, delete the unused `apps/web-shell/client/src/components/PluginErrorBoundary.tsx` shim, add `--list` (`--json` / `--module`) to `packages/core/src/cli.ts`, and close all three Phase 10 `P2` review notes (`P2-1` `/tools/call` `reports_dir` parity + tighter `getAllowedReportsDirs()` + confined MCP `output_path`; `P2-2` upfront `assertProposalActionAllowed` in `nexpilot.proposal.create`; `P2-3` complete `AR/EN` localization across legacy modals).
   - Eliminate manual per-plugin hardcoding across the 5 static zones: (a) `server.ts` bootstrap/route wiring via `bootstrap.enrich` waterfall hook, (b) manifest-driven `resolvePluginIdForAction`, (c) `buildVerticalPresets()` deriving presets from manifests, (d) client navigation/launcher/route-gating driven by `ClientPluginCatalog` metadata, and (e) live `<PluginSlotHost />` + `ClientSlotRegistry` rendering `ui_slots` (`dashboard_widget`, `pos_toolbar`, `settings_panel`) inside `PluginErrorBoundary` isolation.

2. **Offline Commercial Licensing (`Ed25519 + Machine ID`):**
   - Upgrade `pluginEntitlement` seam with `OfflineEd25519LicenseProvider` + `CompositePluginEntitlementProvider` alongside `Developer PIN` (`100%` offline, zero license server).
   - Deterministic machine fingerprint (`NC-XXXX-XXXX-XXXX-XXXX`), `NEXCORE-LIC-V1.<payload>.<sig>` signed tokens supporting both **perpetual** and **expiring** licenses with a **7-day grace period** warning banner; after grace expires, ONLY paid/licensed plugins lock (`403 LICENSE_EXPIRED`) while core accounting (`NexBooks`), historical financial data, and encrypted backups remain 100% accessible.

3. **Embedded `NexPilot` Arabic RTL Chat (`OpenMausBot` Apache-2.0 Clean-Room Pattern):**
   - Reorganize `PilotPage.tsx` into 4 tabs:
     1. **`المساعد الذكي` (Default):** Live-streaming `RTL` Arabic chat, branch-isolated local JSON chat sessions (zero SQLite schema edits), engine/model selector (**Unified `ACP` (`OpenCode` + `Antigravity`) + `Ollama`**), calm offline banner with 1-click jump to `Config`, **extensible/customizable Quick Prompts** (4 business defaults + add/edit/delete/hide), and an **inline `Owner PIN` Proposal Approval Card** inside chat.
     2. **`المقترحات`:** Pending/executed `Dry-Run` proposals queue.
     3. **`الإعدادات (Config)`:** CLI scanner/1-click connect cards (preserving `Claude`/`Codex` config cards for V2 chat) + Windows `Antigravity` temp cache diagnostic banner.
     4. **`إنشاء إضافة`:** `Developer PIN`-gated plugin creator studio.
   - Preserves strict `role_ai_agent` read-only branch-scoped execution + `Dry-Run + Owner PIN`.

4. **Production Thermal Printing (`TCP 9100` / `USB Windows Spooler`) & `Supabase` Sync:**
   - Move/unify `ESC/POS` (`80mm` 48-col / `58mm` 32-col + cash drawer pulse + `GS V 0` cut) and dual transports (`TcpThermalPrintTransport` + `WindowsSpoolerPrintTransport` with strict printer-name allowlist) into `@nexcore/core`, wired through `printTransport` seam; sales checkout NEVER blocks when printer is offline (idempotent `print_jobs` queue + retry + Settings hardware card + **Test Print**).
   - Wire `SupabaseHttpCloudSyncTransport` through `cloudSyncTransport` seam using env-only `NEXCORE_SUPABASE_URL` / `NEXCORE_SUPABASE_KEY` (fail-fast on partial/invalid config, silent pure-offline mode when unset, never stored in SQLite or sent to browser), plus idempotent `supabase/schema.sql` (`UNIQUE(idempotency_key)` + RLS) and a read-only Cloud Sync Status Card in Settings with manual "Sync Now".

5. **Design System & Quality Verification Gate:**
   - Author `docs/architecture/DESIGN.md`, execute full-app `Zero AI-Slop` + `P2-3` bilingual `AR/EN` audit (1–3 word button labels, zero code jargon, fixed `52px` left icon rail, zero external CDN URLs, zero `innerHTML`).
   - Add `scripts/scan-dead-code.mjs` (`pnpm scan:dead`, report-only), `scripts/weigh-dist.mjs` (`pnpm weigh:dist`), and `scripts/mutation-check.mjs` (`pnpm test:mutation`, isolated temp-copy mutant verification on critical financial & security invariants).

---

## 2. Clarify Gate Decisions (Locked by Founder — `2026-12-03`)

1. **Offline Licensing Expiry & Grace Period:** Support both perpetual (`expires_at: null`) and expiring licenses with a **7-day grace period** (owner warning banner); after grace expires, lock ONLY paid/licensed plugins while preserving `NexBooks` core accounting, historical records, and backups.
2. **NexPilot Chat Behavior & Quick Prompts:** Strict per-branch local chat history isolation; calm inline banner with 1-click navigation to `Config` when the chosen engine is offline (past chats stay readable); **4 default Quick Prompts PLUS full user customization** (add/edit/delete/hide) instead of hardcoded prompts.
3. **Thermal Printing Resilience:** Checkout NEVER blocks if the thermal printer is offline or out of paper; print jobs queue safely in `print_jobs` and retry idempotently (`printing_started_at`, zero duplicate cuts), alongside Settings hardware config (`TCP 9100` / `USB Spooler`, `80mm` / `58mm`, cash drawer) and a **Test Print** button.
4. **Supabase Security & Offline Mode:** Credentials (`NEXCORE_SUPABASE_URL` / `NEXCORE_SUPABASE_KEY`) are server-env-only (never persisted in SQLite, never leaked to client JSON). Unconfigured setups run silently in `offline_only` mode; partial/invalid configs fail fast on boot; Settings shows a clean read-only status card + manual "Sync Now".
5. **Full-App `Zero AI-Slop` & `AR/EN` Audit:** Audit ALL existing screens, `/pulse`, and new `NexPilot` chat for concise 1–3 word actions, zero code jargon, complete `P2-3` English translations, and `52px` fixed left icon rail without altering POS operational flow.

---

## 3. Clean-Room & Anti-Bloat Guardrails

- **Clean-Room Attribution:** `OpenMausBot` (Apache-2.0 core outside `enterprise/`) and `t3code` (MIT) serve strictly as clean-room architectural inspiration for `ACP` (`OpenCode` + `Antigravity`) + `Ollama` embedded chat and `Config` tab UX — ZERO `OpenMausBot/enterprise/` code, zero cloud SaaS bloat, zero GPLv3/AGPLv3 code. All attributions recorded in `THIRD_PARTY_NOTICES.md`.
- **Zero Circular Dependencies & Zero Bypass:** Strict DAG `@nexcore/core` -> (`modules/*`, `@nexcore/sync-engine`) -> `@nexcore/plugin-harness` -> `@nexcore/nexpilot` -> `apps/*`. Zero `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, `jest.mock`.
