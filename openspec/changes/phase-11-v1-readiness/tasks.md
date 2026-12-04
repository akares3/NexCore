# Phase 11 Implementation Tasks (`phase-11-v1-readiness` — Goldfish-Hardened)

## Execution Waves & Non-Overlapping Builder Ownership

### Wave A — Foundation & Independent Packages (`Workspace: "share"`, merged sequentially before Wave B)
1. **Builder 1 — Core Cleanup, Branch Resolver, CLI `--list`, P2-1 REST Check, & Shared ESC/POS Thermal Driver**
   - `packages/core/src/branch-resolver.ts` (new)
   - `packages/core/src/printing/escpos-formatter.ts` (new, preserving `[0x1b, 0x40]` `ESC @` init)
   - `packages/core/src/printing/transports.ts` (new)
   - `packages/core/src/printing/print-worker.ts` (new: shared `ThermalPrintWorker` & `recoverStuckPrintJobs`)
   - `packages/core/src/actions/print-actions.ts` (new: `core.printer.*` direct `defineAction` declarations)
   - `packages/core/src/cli.ts` (`--list`/`list` handled before `!command`, `license keygen`/`issue`, imports `print-actions.js`)
   - `packages/core/src/mcp-server.ts` (`P2-1` `/tools/call` explicit `403 REPORTS_DIR_OVERRIDE_FORBIDDEN` + `-32003` license error mapping)
   - `packages/core/src/index.ts`
   - `modules/inventory/src/actions/inventory-actions.ts`
   - `apps/desktop/src/print-worker.ts` (re-export shared symbols cleanly)
2. **Builder 2 — Plugin Decoupling Core, Offline Ed25519 Licensing, P2-1/P2-2 & Chat JSON Stores/Actions in `plugin-harness`**
   - `packages/plugin-harness/src/types.ts` (`action_prefixes`, `explicit_actions`, `preset_tags`, `billing_tier`, license types)
   - `packages/plugin-harness/src/machine-id.ts` (new)
   - `packages/plugin-harness/src/offline-license.ts` (new: Ed25519 verify, `unconfigured` permissive mode, 7-day grace, `core.license.*`)
   - `packages/plugin-harness/src/plugin-registry.ts` (`nexcore.plugin.nexbooks` as `core_free`, `buildVerticalPresets()`)
   - `packages/plugin-harness/src/action-entitlement-guard.ts` (precedence-preserving manifest index + commercial license guard)
   - `packages/plugin-harness/src/custom-report-engine.ts` (`P2-1` `VITEST`/`NODE_ENV=test` allowed roots guard)
   - `packages/plugin-harness/src/plugins/nexreports-plugin.ts` (`P2-1` confined MCP `output_path`)
   - `packages/plugin-harness/src/proposal-gate.ts` (`P2-2` upfront guard preserving `ai_agent` `null` role)
   - `packages/plugin-harness/src/chat-session-store.ts` (new: per-branch isolated JSON sessions under `<NEXCORE_HOME>/pilot-chats/`)
   - `packages/plugin-harness/src/quick-prompts.ts` (new: 4 defaults + add/edit/delete/hide JSON store)
   - `packages/plugin-harness/src/plugins/nexpilot-chat-actions.ts` (new: synchronous `defineAction` `nexpilot.chat.*` & `nexpilot.quickPrompt.*`)
   - `packages/plugin-harness/src/plugins/nexpulse-plugin.ts` (`pulse.sync.status`, `pulse.sync.triggerNow`)
   - `packages/plugin-harness/src/index.ts` (sole Wave A owner — exports all new harness modules & actions)
3. **Builder 3 — NexPilot `ACP` (`OpenCode` + `Antigravity`) + `Ollama` Streaming Chat Orchestrator (`@nexcore/nexpilot`)**
   - `packages/nexpilot/src/acp-adapter.ts` (new: `OpenCode` + `Antigravity` ACP reusing `resolveNpmCmdShimToNodeScript` & `sanitizeSubprocessEnv` + `inspectAntigravityWindowsTempCache()`)
   - `packages/nexpilot/src/ollama-adapter.ts` (new: local `/api/tags` & NDJSON `/api/chat` stream)
   - `packages/nexpilot/src/chat-orchestrator.ts` (new: streaming orchestrator importing sync store/actions from `@nexcore/plugin-harness`, running reads as `role_ai_agent`, creating `Dry-Run` proposals)
   - `packages/nexpilot/src/provider-adapter.ts` (optional `listModels?()` & `streamTurn?()`)
   - `packages/nexpilot/src/index.ts`
4. **Builder 4 — Production `Supabase` Sync Pack + `DESIGN.md` + Quality Tooling Scripts + Clean-Room Notices**
   - `packages/sync-engine/src/supabase-config.ts` (new)
   - `packages/sync-engine/src/index.ts`
   - `supabase/schema.sql` (new)
   - `docs/architecture/DESIGN.md` (new)
   - `scripts/scan-dead-code.mjs`, `scripts/weigh-dist.mjs`, `scripts/mutation-check.mjs` (new: isolated `os.tmpdir()` source-level mutation checks)
   - `package.json`, `THIRD_PARTY_NOTICES.md`

### Wave B — Web Shell Server & Client UI Integration (`Workspace: "share"`, after Wave A merges cleanly)
5. **Builder 5 — Web Shell Server Decoupling (`bootstrap.enrich`), SSE Chat Stream & Real Seams Wiring**
   - `apps/web-shell/src/plugins/route-context.ts` (accept `CloudSyncTransport` interface, `PrintTransportProvider`, `NexPilotChatOrchestrator`, `OfflineEd25519LicenseProvider`, and commercial license guard inside `PluginRouteRegistry`)
   - `apps/web-shell/src/plugins/index.ts`, `nexcash.ts`, `nexkitchen.ts`, `nexstock.ts`, `nexbooks.ts`, `nexpulse.ts`, `nexpilot.ts` (`bootstrap.enrich` waterfall slices; `/api/sync/*`; `/api/nexpilot/chat/stream` SSE + `/api/nexpilot/quick-prompts/*`)
   - `apps/web-shell/src/server.ts` (zero hardcoded `nexcore.plugin.*` flags; `LICENSE_*` -> HTTP `403`; real seams wired; `/api/license/*` & `/api/printer/*` routed through `executeRegisteredAction`)
6. **Builder 6 — Web Shell Client Decoupling, `ClientSlotRegistry`, 4-Tab `PilotPage`, License/Printer/Sync UI & `Zero AI-Slop` / `P2-3`**
   - Remove `apps/web-shell/client/src/components/PluginErrorBoundary.tsx`
   - `packages/ui/src/router.ts` (support `copilot`, `proposals`, `config`, `studio` keeping `/pilot/studio` intact)
   - `apps/web-shell/client/src/plugins/descriptors.ts`, `registry.ts`, `slot-registry.tsx` (new)
   - `apps/web-shell/client/src/lib/{uxHelpers.ts, i18n.tsx, api.ts, types.ts}` (preserve legacy aliases in `uxHelpers.ts`)
   - `apps/web-shell/client/src/pages/{LauncherPage.tsx, PilotPage.tsx, PluginsStorePage.tsx, DashboardPage.tsx, PosPage.tsx, SettingsPage.tsx, ShiftsPage.tsx, OrdersPage.tsx}` (preserve `'مقفولة ضد الإيقاف'`, `'1 UI Slot'`, `'ربط المساعدين ومراجعة المقترحات'`)
   - `apps/web-shell/client/src/components/{Layout.tsx, PrintSettingsPanel.tsx}`
   - `apps/web-shell/client/src/App.tsx`
   - `apps/owner-pwa/public/index.html`

### Acceptance Tests, Architecture Docs & Sign-Off
- [x] `P11-T01`: Cleanup, unified `resolveBranch*`, CLI `--list`, `PluginErrorBoundary.tsx` removal, and `P2-1` / `P2-2` closure
- [x] `P11-T02`: 5-zone plugin decoupling (manifest action routing, dynamic presets, `bootstrap.enrich`, `ClientPluginCatalog`)
- [x] `P11-T03`: Live `<PluginSlotHost />` + `ClientSlotRegistry` inside `PluginErrorBoundary` isolation
- [x] `P11-T04`: Offline `Ed25519 + Machine ID` licensing (`unconfigured` permissive mode, perpetual, expiry, 7-day grace, `core_free` `NexBooks`/backups preserved, HTTP `403` / MCP `-32003`)
- [x] `P11-T05`: `NexPilot` `ACP` (`OpenCode` + `Antigravity`) + `Ollama` streaming chat, branch-isolated storage, Windows temp check
- [x] `P11-T06`: Extensible Quick Prompts + inline `Owner PIN` Proposal Card with strict `role_ai_agent` `Dry-Run` guard
- [x] `P11-T07`: Dual-transport ESC/POS thermal printing (`TCP 9100` + `USB Windows Spooler` `80mm`/`58mm`) + non-blocking checkout retry + `desktop` recovery parity
- [x] `P11-T08`: Env-only `Supabase` cloud sync pack (`supabase/schema.sql`, fail-fast, silent offline fallback, zero secret leakage)
- [x] `P11-T09`: `DESIGN.md`, `Zero AI-Slop`, `P2-3` bilingual `AR/EN`, fixed `52px` left rail, zero CDN/XSS verification
- [x] `P11-T10`: Quality gate tooling (`pnpm scan:dead`, `pnpm weigh:dist`, `pnpm test:mutation`)
- [x] `docs/architecture/adr/ADR-022-v1-readiness-decoupling-licensing-chat-hardware.md`
- [x] `docs/history/diagrams/phase-11.mmd` & `docs/history/diagrams/phase-11.html` (zero CDN)
- [ ] `acceptance/phase-11/run` + `docs/history/reviews/phase-11-review.md` + `phase-11-accepted` tag
- [ ] Archive to `openspec/changes/archive/` & `pnpm docs:sync && pnpm docs:check`
