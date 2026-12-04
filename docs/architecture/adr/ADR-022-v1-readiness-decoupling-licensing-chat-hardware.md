# ADR-022: Phase 11 — Complete V1.0 Platform Readiness (5-Zone Decoupling, Offline Ed25519 Licensing, Embedded `NexPilot` Chat, Dual-Transport Thermal Printing & `Supabase` Sync)

- **Status:** Accepted & Signed (`phase-11-accepted` — commit `2559afa`, signed by `antigravity-reviewer`)
- **Date:** 2026-12-04
- **Scope:** `packages/core/src/**`, `packages/plugin-harness/src/**`, `packages/nexpilot/src/**`, `packages/sync-engine/src/**`, `packages/ui/src/**`, `apps/desktop/src/print-worker.ts`, `apps/web-shell/src/**`, `apps/web-shell/client/src/**`, `apps/owner-pwa/public/index.html`, `supabase/schema.sql`, `scripts/{scan-dead-code,weigh-dist,mutation-check}.mjs`, `docs/architecture/DESIGN.md`
- **Related:** [OWNER_VISION.md](../../../OWNER_VISION.md) · [ADR-014](./ADR-014-desktop-electron-and-thermal-printer.md) · [ADR-020](./ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md) · [ADR-021](./ADR-021-nexreports-erpnext-layer-a-and-pulse.md) · [DESIGN.md](../DESIGN.md)

---

## Context

With `phase-10-accepted` (`d8768ba`) sealed, NexCore's financial, inventory, reporting, and security kernel was feature-complete for V1.0. Before packaging the final double-click Windows `.exe` installer in Phase 12 (`Electron`), **Phase 11** closes every architectural, commercial, hardware, AI-UX, and quality gap while keeping the **61 SQLite tables**, **16 triggers**, **35 GL accounts**, **7 roles**, **66 permissions**, and signed `phase-0-accepted..phase-10-accepted` tags 100% immutable.

---

## Decisions

### 1. 5-Zone Plugin Decoupling & Safe P2 Remediation
- **Unified Branch Resolution & CLI Discovery:** Consolidated branch/device/warehouse lookup helpers into `packages/core/src/branch-resolver.ts`, removed the unused `PluginErrorBoundary.tsx` shim in `apps/web-shell/client/src/components/`, and added `--list` (`--json`, `--module`) discovery to `packages/core/src/cli.ts`.
- **Phase 10 P2 Closure:**
  - `P2-1`: Legacy `POST /tools/call` (`packages/core/src/mcp-server.ts`) now enforces the identical `403 REPORTS_DIR_OVERRIDE_FORBIDDEN` pre-check as JSON-RPC; `getAllowedReportsDirs()` restricts non-test runs to `[resolveDefaultReportsDir(), NEXCORE_HOME]`; and MCP `reports.export.generate` confines `output_path`.
  - `P2-2`: `nexpilot.proposal.create` (`packages/plugin-harness/src/proposal-gate.ts`) invokes `assertProposalActionAllowed` upfront (preserving `null` `callerRole` for `ai_agent`/`system`).
  - `P2-3`: Legacy modals in `ShiftsPage`, `OrdersPage`, `SettingsPage`, `PilotPage`, and `/pulse` completed full `AR/EN` localization.
- **5-Zone Decoupling:**
  1. `resolvePluginIdForAction` reads declarative `action_prefixes` & `explicit_actions` from manifests (preserving `nexkitchen` precedence before `nexcash`).
  2. `buildVerticalPresets()` derives `VERTICAL_PRESET_DEFINITIONS` from `preset_tags`.
  3. Server plugins emit their own `bootstrap` slices via `bootstrap.enrich` and pre-auth gates via `http.preauth` (`server.ts` has zero hardcoded `nexcore.plugin.*` checks).
  4. `ClientPluginCatalog` and `isRouteEnabledForBootstrap` drive Launcher tiles, `Layout` navigation, and route gating dynamically (preserving legacy `nexcore.plugin.pos` and `nexcore.plugin.inventory` aliases).
  5. `<PluginSlotHost />` + `ClientSlotRegistry` (`slot-registry.tsx`) render `nexstock.lowstock.widget`, `nexcrm.pos.quick_customer`, and `nexpulse.cloud_sync.status` inside `PluginErrorBoundary` isolation.

### 2. Offline Commercial Licensing (`Ed25519 + Machine ID`)
- `computeMachineId()` generates a deterministic SHA-256 `NC-XXXX-XXXX-XXXX-XXXX` fingerprint offline.
- `OfflineEd25519LicenseProvider` verifies `NEXCORE-LIC-V1.<payload>.<sig>` tokens via `node:crypto` Ed25519 without any license server (`unconfigured` permissive mode when unprovisioned so Phase 0–10 developer-PIN setups stay intact).
- Expiring licenses enter a **7-day grace period** (`in_grace` owner warning banner); after grace elapses (`expired`) or on tamper/mismatch, ONLY `billing_tier: 'commercial'` plugins lock (`403 LICENSE_EXPIRED` / `INVALID_LICENSE_SIGNATURE` / `LICENSE_MACHINE_MISMATCH` on HTTP; `-32003` on MCP), while disabling plugins, `nexcore.plugin.nexbooks` (`billing_tier: 'core_free'`), historical reports, and encrypted backups remain 100% accessible.
- `CompositePluginEntitlementProvider` composes `OfflineEd25519LicenseProvider` alongside `LocalDeveloperPinProvider` on the `pluginEntitlement` seam.

### 3. Clean-Room Embedded `NexPilot` Chat (`ACP` + `Ollama`)
- Preserves strict workspace DAG (`@nexcore/plugin-harness` owns synchronous branch-isolated JSON stores under `<NEXCORE_HOME>/pilot-chats/` and synchronous `nexpilot.chat.*` / `nexpilot.quickPrompt.*` actions; `@nexcore/nexpilot` sits downstream and owns async `AcpCliProviderAdapter` for `opencode` & `agy`, `OllamaProviderAdapter` for `/api/tags` & NDJSON `/api/chat`, `inspectAntigravityWindowsTempCache()`, and `NexPilotChatOrchestrator`).
- `PilotPage.tsx` and `@nexcore/ui` router expose 4 tabs (`copilot`, `proposals`, `config`, `studio` preserving `/pilot/studio`), customizable Quick Prompts (4 defaults + add/edit/delete/hide), calm offline-engine banners, and an **inline `Owner PIN` Proposal Approval Card** inside chat backed strictly by `role_ai_agent` + `Dry-Run`.

### 4. Shared Dual-Transport Thermal Printing & Env-Only `Supabase` Sync
- Shared `EscPosFormatter` (`80mm`/`58mm`, `[0x1b, 0x40]` `ESC @`, cash-drawer kick, `GS V 0` cut), `TcpThermalPrintTransport`, `WindowsSpoolerPrintTransport` (strict printer-name allowlist, `shell: false`, temp cleanup), `ThermalPrintWorker`, and `recoverStuckPrintJobs` live in `@nexcore/core` (`apps/desktop/src/print-worker.ts` re-exports all symbols cleanly).
- POS checkout never blocks when a printer is unreachable; failed jobs remain queued in `print_jobs` for idempotent retry alongside `PrintSettingsPanel` hardware config & **Test Print** (`core.printer.*`).
- `resolveSupabaseEnvConfig()` reads `NEXCORE_SUPABASE_URL` & `NEXCORE_SUPABASE_KEY` strictly from server `process.env` (fail-fast on partial/invalid config, silent `offline_only` when unset, never persisted in SQLite or leaked in `/api/bootstrap` or `/api/sync/status`), paired with idempotent `supabase/schema.sql` (`UNIQUE(idempotency_key)` + RLS).

### 5. Authoritative Design System & Isolated Quality Gate Tooling
- Created [DESIGN.md](../DESIGN.md) and completed full `Zero AI-Slop` + `AR/EN` audit across Web Shell and `/pulse`.
- Added report-only `scripts/scan-dead-code.mjs` (`pnpm scan:dead`), bundle-budget checker `scripts/weigh-dist.mjs` (`pnpm weigh:dist`), and isolated `os.tmpdir()` source-level mutation runner `scripts/mutation-check.mjs` (`pnpm test:mutation`, 5/5 critical mutants killed).

---

## Consequences
- Every V1.0 platform seam (`pluginEntitlement`, `printTransport`, `cloudSyncTransport`, `nexpilotProvider`, `sessionStore`) now runs a real production implementation while remaining 100% deterministic and testable offline.
- NexCore is ready for **Phase 12** (Windows `Electron .exe` packaging) with zero database schema debt or hardcoded plugin coupling.
