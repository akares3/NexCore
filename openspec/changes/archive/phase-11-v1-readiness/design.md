# Phase 11 Architecture & Module Boundary Design (Goldfish-Hardened)

## 1. Strict Workspace Dependency DAG (Zero Circular Dependencies)

```text
@nexcore/database (immutable 61 tables + 16 triggers)
   └─► @nexcore/core
         ├── branch-resolver.ts (unified branch & device resolution)
         ├── printing/{escpos-formatter.ts, transports.ts, print-worker.ts}
         ├── actions/print-actions.ts (core.printer.*)
         ├── cli.ts (--list/--json/--module before !command, license keygen/issue)
         └── mcp-server.ts (P2-1 /tools/call pre-check, -32003 license error mapping)
   ├─► @nexcore/inventory (uses @nexcore/core resolveBranchForWarehouse)
   ├─► @nexcore/accounting (untouched core GL + tax invariants)
   ├─► @nexcore/pos (order-actions.ts untouched)
   └─► @nexcore/sync-engine
         └── supabase-config.ts (env-only fail-fast + offline_only fallback)
               │
               ▼
       @nexcore/plugin-harness
         ├── types.ts (action_prefixes, explicit_actions, preset_tags, billing_tier, license types)
         ├── machine-id.ts (NC-XXXX-XXXX-XXXX-XXXX fingerprint)
         ├── offline-license.ts (Ed25519 verify, 7-day grace, unconfigured permissive mode, CompositeEntitlementProvider, core.license.*)
         ├── plugin-registry.ts & action-entitlement-guard.ts (precedence-preserving manifest mapping + commercial license guard)
         ├── custom-report-engine.ts & nexreports-plugin.ts (P2-1 VITEST/NODE_ENV=test dir guard & export path containment)
         ├── proposal-gate.ts (P2-2 upfront guard preserving ai_agent null role)
         ├── chat-session-store.ts & quick-prompts.ts (pure-TS per-branch JSON stores under <NEXCORE_HOME>/pilot-chats/)
         └── plugins/{nexpulse-plugin.ts, nexpilot-chat-actions.ts} (sync defineAction handlers)
               │
               ▼
       @nexcore/nexpilot (Pure TS, shell: false — downstream of plugin-harness)
         ├── acp-adapter.ts (OpenCode + Antigravity ACP reusing local-agent-scanner shims + Windows temp cache check)
         ├── ollama-adapter.ts (local /api/tags & NDJSON /api/chat stream)
         └── chat-orchestrator.ts (async SSE/stream orchestrator calling sync defineAction & role_ai_agent)
               │
               ▼
       apps/web-shell & apps/desktop & packages/ui
         ├── packages/ui/src/router.ts (4 Pilot tabs + /pilot/studio compatibility)
         ├── apps/desktop/src/print-worker.ts (re-exports shared @nexcore/core printing symbols)
         ├── apps/web-shell/src/plugins/* (bootstrap.enrich waterfall + routes + SSE stream)
         ├── apps/web-shell/src/server.ts (zero hardcoded plugin booleans; 403 license error mapping; real seams wired)
         └── apps/web-shell/client/src/* (ClientPluginCatalog, ClientSlotRegistry, 4-tab PilotPage, License/Printer/Sync UI)
```

---

## 2. The 5 Decoupled Plugin Zones

1. **Action Entitlement (`action-entitlement-guard.ts`):** `resolvePluginIdForAction` builds an ordered lookup from `BUILTIN_NEXCORE_PLUGINS` + registered external manifests respecting exact explicit/prefix precedence (`core.*`/`system.*`/`inventory.branch.setup` -> `null`; `kds.`/`pos.delivery.`/`pos.aggregator.`/`pos.table.`/`NEXKITCHEN_EXPLICIT_ACTIONS` -> `nexkitchen` before `pos.` -> `nexcash`). Also enforces active commercial license lock (`403 LICENSE_EXPIRED` / `INVALID_LICENSE_SIGNATURE` / `LICENSE_MACHINE_MISMATCH`) for `billing_tier: 'commercial'` plugins when a license is configured or required.
2. **Vertical Presets (`plugin-registry.ts`):** `buildVerticalPresets()` computes preset membership dynamically from manifest `preset_tags` and dependency validation (`requires`).
3. **Server Bootstrap & Routes (`apps/web-shell/src/server.ts` & `plugins/*`):** `createWebShellPluginRuntime` loads `OFFICIAL_SERVER_PLUGINS` dynamically. Each server plugin contributes its own `bootstrap` payload slice via a typed `bootstrap.enrich` waterfall hook and owns its `/api/*` + `/pulse` gate inside `PluginRouteRegistry` (which checks both `isPluginEnabled` and commercial license validity). `server.ts` contains zero `nexcore.plugin.*` conditional flags and maps `LICENSE_*` errors to HTTP `403`.
4. **Client Routes, Launcher & Navigation (`descriptors.ts`, `uxHelpers.ts`, `Layout.tsx`, `LauncherPage.tsx`, `App.tsx`):** `ClientPluginCatalog` serves as the single metadata source for `navGroup`, launcher tiles, routes, and `Ctrl+K` shortcuts. `isRouteEnabledForBootstrap` resolves route ownership via `clientPluginCatalog.getRouteOwnerPluginId(route)` while preserving legacy plugin aliases (`nexcore.plugin.pos`, `nexcore.plugin.inventory`).
5. **Live UI Slots (`slot-registry.tsx`):** `<PluginSlotHost slotKind="..." />` renders enabled `ui_slots` (`dashboard_widget`, `pos_toolbar`, `settings_panel`) registered in `ClientSlotRegistry`, each isolated inside `PluginErrorBoundary` and immediately hidden when the owning plugin is disabled.

---

## 3. Security, Licensing & Privacy Boundaries

- **Offline Ed25519 Licensing:** Uses Node built-in `crypto.verify(null, payloadBuf, publicKey, sigBuf)`. Private signing key NEVER ships inside POS/ERP builds. When NO license file or `NEXCORE_LICENSE_KEY` env exists (and `requireLicense` is not forced), `OfflineEd25519LicenseProvider` evaluates as `unconfigured` (permissive, preserving Phase 0–10 developer-PIN-only tests). When configured/required and expired beyond 7-day grace or invalid/mismatched, ONLY `billing_tier: 'commercial'` plugins lock (`403`), while disabling plugins, `billing_tier: 'core_free'` (`nexcore.plugin.nexbooks`), historical reports, and kernel backups/audit/auth remain 100% accessible.
- **NexPilot Chat Isolation:** Branch-isolated JSON stores (`chat-session-store.ts`, `quick-prompts.ts`) and synchronous `defineAction` handlers live in `@nexcore/plugin-harness`; async `ACP`/`Ollama` streaming orchestrator lives in `@nexcore/nexpilot` (zero circular deps, zero async inside SQLite `defineAction` transactions). `acp-adapter.ts` reuses `resolveNpmCmdShimToNodeScript` and `sanitizeSubprocessEnv` from `local-agent-scanner.ts`. Orchestrator executes reads strictly as `role_ai_agent` and turns suggested edits into `Dry-Run` proposals requiring `Owner PIN`.
- **Thermal Spooler Security:** Shared `ThermalPrintWorker` / `recoverStuckPrintJobs` / `EscPosFormatter` (`[0x1b, 0x40]`) live in `@nexcore/core` (`apps/desktop/src/print-worker.ts` re-exports all symbols verbatim). `WindowsSpoolerPrintTransport` enforces `^[a-zA-Z0-9 _().-]{1,64}$`, `shell: false`, and temp-file cleanup in `finally`.
- **Supabase Secret Hygiene:** `NEXCORE_SUPABASE_KEY` is read strictly from `process.env` on the server, never persisted in SQLite `settings`, and never returned by `GET /api/bootstrap` or `GET /api/sync/status`.
