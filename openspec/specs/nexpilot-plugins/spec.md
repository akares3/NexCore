# Everything-is-a-Plugin Runtime & NexPilot AI Agent Harness Specification

## Purpose
Define NexCore's modular Cordis-style plugin runtime (`deepseek-harness` MIT pattern), static/runtime safety boundaries, Universal AI PIN Gate, and the `Phase 9` `NexPilot` agent & MCP engine (`t3code` + `codegraph` + `ponytail`).

## Requirements

### Requirement: Cordis-Style Reversible Plugin Lifecycle & Dependency Guard
`NexCorePluginRuntime` (`packages/plugin-harness/src/plugin-runtime.ts`) SHALL register plugins with declared `inject` dependencies, shared `ctx.provide()` / `ctx.get()` services, LIFO `ctx.effect()` disposers, typed `emit` / `waterfall` / `bail` hooks, and explicit `CapabilitySeams`. `NexCorePluginHarness` SHALL block disabling a plugin while active dependents require it and synchronize toggles via `core.plugin.toggle` (`audit_logs` + `enabled_modules`).

#### Scenario: Disabling a plugin required by an active dependent
- **WHEN** an owner attempts to disable `nexcore.plugin.inventory` while `nexcore.plugin.pos` or another enabled plugin depends on it
- **THEN** the runtime SHALL block deactivation cleanly and surface the dependent plugin ID

### Requirement: Compile-Time SQL Boundary Guard & Runtime UI ErrorBoundary
`boundary-guard.ts` and `scripts/lint-plugin-boundaries.mjs` SHALL strip multiline/single-line comments cleanly and reject any direct `INSERT` / `UPDATE` / `DELETE` SQL statement against protected kernel tables inside `packages/plugin-harness/src/**` and `modules/**/src/**`. Web Shell `Layout.tsx` SHALL render dynamic `ui_slots` inside React `PluginErrorBoundary` isolation.

#### Scenario: Faulty plugin UI widget throws during render
- **WHEN** a plugin slot component throws a React rendering error
- **THEN** `PluginErrorBoundary` SHALL isolate the failure card with a recovery button while core POS and navigation stay operational

### Requirement: Strict Universal AI PIN Gate (`Dry-Run Proposals`)
`role_ai_agent` (`actorType: 'ai_agent'`) SHALL have zero direct write permissions (`403 RBAC_DENIED`). All AI-initiated write proposals (`packages/plugin-harness/src/proposal-gate.ts`) SHALL simulate via `dryRun: true`, persist as `pending_approval`, and execute ONLY after active `owner`/`manager` approval (`Argon2id PIN`) or terminate cleanly on audited rejection.

#### Scenario: AI agent submits stock transfer or price adjustment proposal
- **WHEN** `NexPilot` or an external agent proposes a state change
- **THEN** the database state SHALL remain unchanged (`ROLLBACK` after dry-run validation) until a human Owner/Manager approves with their valid PIN

### Requirement: NexCore Business OS Launcher, Store Catalog & Complete Plugin Disappearance *(Signed — `phase-9-accepted`)*
- `apps/web-shell` SHALL serve `/` as `LauncherPage` (rendering tiles only for enabled plugins), `/plugins` as `PluginsStorePage` (installed + built-in + `coming_soon` vertical catalog for `NexCustody`, `NexContracting`, and `NexFurniture`), and `/plugin/:id` as `DynamicPluginView` (`Schema-Driven UI` inside `PluginErrorBoundary`, with reserved `client_entry` slot for Phase 12 custom bundles).
- Disabling any plugin (e.g. `nexcore.plugin.nexcash`) SHALL completely hide its tiles, sidebar navigation groups (`/pos`, `/shifts`), top-bar shift indicators, `Ctrl+K` `AwesomeBar` commands, and client route access without deleting kernel accounting history.

### Requirement: Persistent External Plugin Manager & Unified Ledger Bridge *(Signed — `phase-9-accepted`)*
- `NexCorePluginManager` (`packages/plugin-harness/src/plugin-manager.ts`) SHALL persist external bundles under `<NEXCORE_HOME>/plugins/<id>/` with strict `path.resolve()` containment, built-in ID reservation (`BUILTIN_PLUGIN_ID_RESERVED`), case-insensitive NTFS `MANIFEST_OVERWRITE_FORBIDDEN` enforcement, strict `manifest.id === entry.name` loading validation, pre-install `scanSourceForBoundaryViolations` checks, isolated `<pluginDir>/store.json` storage, reversible `.removed/` `Undo`/`Restore`, and cross-branch `plugin_state:<id>` invalidation in SQLite upon global uninstall.

### Requirement: Local CLI Scanner, JSON-RPC 2.0 MCP, 1-Click Auto-Connect & Creator Studio *(Signed — `phase-9-accepted` — `ADR-015` / `ADR-020`)*
- **`packages/nexpilot` (Pure TypeScript MIT, zero `effect-ts`):** Provides `LocalAgentScanner` with Windows `.cmd` shim resolution (`shell: false`, metacharacter guard, `stdinText` delivery), `sanitizeSubprocessEnv()` secret stripping, `NexPilotProvider` adapter seam with Phase 12 `LocalTrainedModelAdapter` (`minimind`) slot, `AgentAutoConnector` (`.bak` config backups, `nexcore-erp` `SKILL.md` + 4 playbooks, UUID idempotency keys, instant `401` token revocation on disconnect), and `Developer PIN`-gated `NexPilotPluginCreator` (duplicate check, `PluginCreationCard`, staging `scanPluginDirectory` SQL boundary check, `HTTP 403` on boundary violation).
- **`packages/core/src/mcp-server.ts` & `cli.ts`:** Implements standard `JSON-RPC 2.0` (`nexcore mcp stdio` with `MAX_MCP_BODY_BYTES` stream framing guard and HTTP `POST /mcp` + REST endpoints), branch-scoped revocable `mcp_tokens` with manager/owner RBAC isolation (no `issued_by_user_id` forgery, no cross-branch list/revoke/disconnect, no manager `all_branches` tokens), blocking direct `ai_agent` writes (`403 RBAC_DENIED`), and routing AI proposals (`nexpilot.proposal.propose/create`) strictly through `Dry-Run + Owner/Manager PIN` (excluding `Developer PIN`-gated entitlement actions and direct-only `accounting.openingBalance.set`).

### Requirement: 8th Official Plugin (`NexReports`) & `NexPilotReportCreator` *(Signed — `phase-10-accepted` — `ADR-021`)*
- **`NexReports` (`nexcore.plugin.nexreports`):** Registered as the 8th official built-in plugin across all vertical presets (`retail`, `fnb`, `services`, `contracting`, `furniture`, `hybrid`), `NexCorePluginRuntime` (`nexreportsServerPlugin`), `ActionPluginGuard`, and `ClientPluginRegistry` (`/reports`).
- **`NexPilotReportCreator` & Proposal Hardening:** Synthesizes declarative whitelisted custom report blueprints stored in `<NEXCORE_HOME>/reports` via `Developer PIN` (`403 DEVELOPER_PIN_REQUIRED`) with `assertPathWithinAllowedRoots` path containment (`CustomReportStore`), explicit `REPORTS_DIR_OVERRIDE_FORBIDDEN` rejection on HTTP `/api/action` and MCP, and strict `ProposalGate` restrictions blocking managers from proposing or approving `accounting.journal.post` / `accounting.safe.transfer` (`owner` approval only) or `accounting.openingBalance.set` (direct `Owner PIN` only).

### Requirement: 5-Zone Plugin Decoupling, Live `UI Slots` & Embedded `NexPilot` RTL Chat *(Signed — `phase-11-accepted` — `ADR-022`)*
- **5-Zone Decoupling:** `resolvePluginIdForAction` derives action ownership from manifest `action_prefixes`/`explicit_actions`, `buildVerticalPresets()` derives presets from `preset_tags`, server plugins contribute bootstrap state via `bootstrap.enrich` and pre-auth gates via `http.preauth` (`server.ts` has zero hardcoded `nexcore.plugin.*` flags), `ClientPluginCatalog` drives Launcher/Navigation/Routes dynamically, and `<PluginSlotHost />` + `ClientSlotRegistry` render `nexstock.lowstock.widget`, `nexcrm.pos.quick_customer`, and `nexpulse.cloud_sync.status` inside `PluginErrorBoundary`.
- **Embedded `NexPilot` Arabic RTL Chat (`OpenMausBot` Apache-2.0 Clean-Room outside `enterprise/`):** `PilotPage` exposes 4 tabs (`copilot` default, `proposals`, `config`, `studio` preserving `/pilot/studio`), streaming SSE via Unified `ACP` (`OpenCode` + `Antigravity`) and `Ollama` (`NexPilotChatOrchestrator`), per-branch local JSON chat sessions under `<NEXCORE_HOME>/pilot-chats/` (zero SQLite DDL edits), extensible customizable Quick Prompts (`4` business defaults + add/edit/delete/hide), inline `Owner PIN` Proposal Approval Cards enforcing `role_ai_agent` + `Dry-Run`, calm offline-engine guidance banner, and read-only Antigravity Windows temp cache inspection.

### Requirement: Hybrid `NexPilot` Per-User Delegation, 5-Slot Priority Queue & Security Closures *(Signed — `phase-12-accepted` — `ADR-023`)*
- **Owner-Only Default & Per-User 2-Toggle + `access_level` Delegation (`nexpilot.policy.get` / `setUserAccess`):** Only `owner` is enabled by default (`allow_cli_agent = true, allow_direct_api = true, access_level = 'read_and_propose'`); non-owner staff default to disabled (`false, false, 'read_only'`) until Owner toggles `allow_cli_agent` (Terminal `/mcp` `http-bridge`, zero `NEXCORE_DB`), `allow_direct_api` (Owner-configured AES-256-GCM Direct HTTP API outside SQLite), and `access_level` (`'read_only'` vs `'read_and_propose'`) independently.
- **OpenCode Run Fix, Help Banner Guard & 5-Slot `P0..P3` Priority Queue:** `AcpCliProviderAdapter` invokes `opencode run`, rejects CLI help banner leaks (`PROVIDER_CLI_PROTOCOL_ERROR`), and `NexPilotChatOrchestrator` routes turns through a bounded 5-slot queue (`P0 Owner > P1 Manager > P2 Staff > P3 Background`, rejecting overflow with HTTP `429 QUEUE_FULL`) plus online-only guard for remote HTTP providers.
- **6 Security Closures:** Effective RBAC intersection (`Perm(subject_user) ∩ Perm(role_ai_agent) ∩ ReadOnly`), `actorType: 'system'` preview ban + `pos.shift.closeBlind`/`closeWithExceptions` proposal ban + `access_level === 'read_and_propose'` enforcement across Chat/MCP/REST proposals, instant MCP token revocation on logout/`Auto-Lock`/user switch/deactivation + `allow_cli_agent` check in `authenticateMcpToken`, per-`(branchId, userId)` isolated sessions & `<= 4096`-byte financial/injection-scrubbed `memory.json` inside `<user_style_preferences_data>`, explicit `inputSchema` export across all `159` `defineAction` MCP tools matching `cli.ts --list` 1:1, and server-only persona prompt enforcement.

### Requirement: Post-Phase-12 `OpenCode` Runtime Resilience, Model Discovery & Output Preservation *(Hotfix above `phase-12-accepted`)*
- `AcpCliProviderAdapter` (`packages/nexpilot/src/acp-adapter.ts`) SHALL omit `--model` when `opencode/default` or `default` is selected so `opencode run` uses OpenCode's configured default model, SHALL dynamically probe `opencode models` (cached 60s, falling back cleanly if unavailable) while keeping `opencode/default` first, and SHALL strip ANSI escape codes (`stripAnsiEscapeCodes`) from streamed output, final responses, and CLI errors.
- `AcpCliProviderAdapter` and `NexPilotChatOrchestrator` SHALL use a `180_000ms` rolling inactivity timeout that resets on every stdout/stderr delta, SHALL terminate lingering Windows `opencode run` processes cleanly after `12_000ms` of post-output silence (or `500ms` after stdout end), and SHALL NEVER discard real non-help-banner model output on timeout (preserving the answer in session history, appending a light partial-timeout note only when the full inactivity timeout expires).
