# ADR-020: Phase 9 — `NexCore Business OS`, Persistent Plugin Manager, `Developer PIN Gate` & `NexPilot` Engine

- **Status:** Accepted & Signed (`phase-9-accepted` — `9a1fcf4`)
- **Date:** 2026-11-25
- **Scope:** `packages/plugin-harness/**`, `modules/accounting/src/**`, `packages/ui/src/router.ts`, `packages/nexpilot/**`, `packages/core/src/{mcp-server,cli,actions/core-actions}.ts`, `apps/web-shell/**`, `THIRD_PARTY_NOTICES.md`
- **Related:** `OWNER_VISION.md`, `ADR-015`, `ADR-017`, `ADR-018`, `ADR-019`, `openspec/changes/archive/phase-9-business-os-and-nexpilot/`, `docs/phases/phase-9-plan.md`, `docs/reviews/phase-9-review.md`, `docs/PROCESS.md`

---

## Context
Through `phase-8-accepted` (`88c6dfa`), NexCore delivered a secure, audited, 61-table SQLite ERP core, an `Espresso-Fiori` unified UI kit (`@nexcore/ui`), an initial in-memory `Everything-is-a-Plugin` runtime (`NexCorePluginHarness`), and a `Dry-Run + Owner PIN` proposal gate. However, four strategic gaps remained between the signed Phase 8 codebase and the founder's `OWNER_VISION.md` Business OS specification:
1. **Cashier-Coupled Startup Experience:** The web shell defaulted directly to `/dashboard` / POS workflows and kept `NexCRM` coupled to `NexCash`, making non-retail verticals (services, contracting, manufacturing, custody) see irrelevant retail/POS navigation. There was no dedicated `OS App Launcher` or storefront catalog exposing installed, built-in, and upcoming vertical modules (`NexCustody`, `NexContracting`, `NexFurniture`).
2. **No Commercial Developer Entitlement Boundary:** Any branch manager/owner with Settings access could toggle or change module presets (`Retail <-> Cafe`) without a separate developer gate.
3. **Volatile External Plugins & Isolated Ledger:** External plugins lacked a persistent on-disk lifecycle (`install`, `enable/disable`, `Undo` soft-remove to `.removed/`, `restore`, isolated plugin storage) and lacked a single vetted accounting bridge to post balanced double-entry journals into `NexBooks`.
4. **Incomplete Local AI & Plugin Creator Loop (`ADR-015`):** While `ProposalGate` existed, NexCore lacked Windows-safe local CLI agent scanning (`claude`, `codex`, `gemini`, `opencode`, `agy`, `ollama`), a `JSON-RPC 2.0` MCP server (`stdio` + `/mcp` HTTP) with branch-scoped revocable tokens, 1-click skill installation (`nexcore-erp` + 4 playbooks) with timestamped `.bak` backups and clean disconnect/revocation, and a `Developer PIN`-gated plugin creator with `boundary-guard` static verification.

---

## Decisions

### 1. Business OS Launcher, Decoupled Catalog & Complete Disappearance (`WP 9.1`, `WP 9.3`)
- **`OS App Launcher` (`/`) & Plugin Catalog Store (`/plugins`):** Promote the primary landing route (`/`) to `LauncherPage.tsx`, rendering tiles strictly for enabled modules and active external plugins. Expose `PluginsStorePage.tsx` with built-in plugins (`NexCash`, `NexStock`, `NexBooks`, `NexCRM`, `NexKitchen`, `NexPulse`, `NexPilot`), persistent external plugins, and `coming_soon` vertical cards (`NexCustody` referencing `D:\Brave Downloads\TheBridgeACC`, `NexContracting`, `NexFurniture`).
- **`NexCRM` Decoupling (`packages/plugin-harness/src/plugin-registry.ts`):** Remove `nexcore.plugin.nexcash` from `nexcore.plugin.nexcrm.requires` (`requires: ['nexcore.plugin.nexbooks']` / standalone customer directory), allowing non-POS businesses to run `NexCRM` + `NexBooks` with `NexCash` and `NexKitchen` disabled.
- **Complete Route & Search Hiding (`uxHelpers.ts`, `Layout.tsx`, `App.tsx`):** Disabled plugins are completely hidden from Launcher tiles, sidebar groups, `Ctrl+K` `AwesomeBar` commands, and client route guards (`isRouteEnabledForBootstrap` redirects disabled routes cleanly back to `'launcher'`).

### 2. Upgradeable `Developer PIN Gate` (`PluginEntitlementProvider` Seam)
- **Strict Separation from `Owner PIN` (`packages/plugin-harness/src/developer-gate.ts`):** Introduce `LocalDeveloperPinProvider` implementing `PluginEntitlementProvider` (`DEFAULT_CAPABILITY_SEAMS` updated with `'pluginEntitlement'`). Uses `Argon2id` verification stored outside the SQLite database (`developer-gate.json`) with its own independent `5/10/15` failed-attempt progressive lockout timer.
- **HTTP & Creator Enforcement:** Require a valid `developer_pin` (`403 DEVELOPER_PIN_REQUIRED` / `INVALID_DEVELOPER_PIN` / `DEVELOPER_PIN_LOCKED_OUT`) on `/api/plugins/toggle`, `/api/plugins/preset`, `/api/plugins/external/install`, `/api/plugins/external/uninstall`, `/api/plugins/external/restore`, and `/api/nexpilot/creator/build`. Zero hashes or plaintext developer credentials are ever returned in HTTP responses.
- **Phase 12 Upgradeability:** Because all gates call `PluginEntitlementProvider.verifyEntitlement()`, Phase 12 can swap in offline `Ed25519 + Machine ID` license activation or remote provisioning without altering UI or kernel logic.

### 3. Persistent External Plugin Manager & Unified Ledger Bridge (`WP 9.2`, `deepseek-harness` MIT)
- **`NexCorePluginManager` (`packages/plugin-harness/src/plugin-manager.ts`):**
  - Persists external plugin bundles under `<NEXCORE_HOME>/plugins/<pluginId>/` (enforcing strict `path.resolve()` containment inside `pluginsDir` to defeat path traversal and symlink escapes).
  - Isolates each plugin's operational state in `<pluginDir>/store.json` (`readPluginStore` / `writePluginStore`), ensuring external plugins never execute direct SQL against the 61 protected kernel tables.
  - Supports reversible `Undo` (`uninstallExternalPlugin` moves bundle to `<pluginsDir>/.removed/<pluginId>/`) and `restoreExternalPlugin`.
- **Unified Ledger Bridge (`accounting.journal.postFromPlugin` in `modules/accounting`):**
  - The single sanctioned path for external/custom plugins to post financial entries into `NexBooks`.
  - Enforces: (a) plugin is installed and enabled for the target `branch_id`, (b) valid accounts in the 35-account COA, (c) integer `piasters` with `SUM(debit) === SUM(credit) > 0`, (d) closed-period and `idempotency_key` protections via `defineAction`, and (e) full `audit_logs` attribution recording source `plugin_id`.

### 4. Hybrid Schema-Driven UI (`Phase 12` `client_entry` Slot) & Dynamic Plugin Creator (`WP 9.3`, `WP 9.5`)
- **Hybrid `DynamicPluginView` (`/plugin/:id`):** Renders external plugins dynamically from `manifest.ui_schema` (KPI cards, Arabic form fields, isolated `store.json` CRUD table, and balanced `NexBooks` GL posting button) inside `PluginErrorBoundary`, while reserving `manifest.client_entry` for signed custom React bundles in Phase 12.
- **`NexPilotPluginCreator` (`packages/nexpilot/src/plugin-creator.ts`):** Implements `checkDuplicatesAndRecommend` (adapted cleanly from `deepseek-harness` `creation-recommendations` MIT), `buildCreationCard`, `scaffold` (`plugin.manifest.json`, `index.ts`, `plugin.spec.ts`, `README.md`), mandatory pre-install static scan via `scanPluginDirectory` (`boundary-guard.ts`, rejecting any direct protected-table SQL), self-checks, installation via `NexCorePluginManager`, and `Developer PIN`-gated `Undo`/`Restore`.

### 5. `NexPilot` Engine, Local CLI Scanner, `JSON-RPC 2.0` MCP & 1-Click Auto-Connect (`WP 9.4`, `WP 9.5`)
- **`packages/nexpilot` (Pure TypeScript MIT — Zero `effect-ts`):**
  - **Windows-Safe Scanner (`t3code` MIT clean-room):** `LocalAgentScanner` locates `.cmd` shims, AppData/Registry/Home binaries, and credentials on Windows/POSIX for `claude`, `codex`, `gemini`, `opencode`, `agy`, and `ollama`. Every spawned subprocess runs through `sanitizeSubprocessEnv()` stripping `NEXCORE_*`, `DATABASE_URL`, and kernel credentials. Also defines the `NexPilotProvider` adapter seam + `LocalTrainedModelAdapter` slot for Phase 12 (`minimind` offline model).
  - **Standard `JSON-RPC 2.0` MCP Server (`codegraph` MIT clean-room, `packages/core/src/mcp-server.ts` & `cli.ts`):** Supports `nexcore mcp stdio` and `/mcp` HTTP POST alongside backward-compatible REST endpoints. Exposes read-only tools plus `nexpilot.proposal.create` / `nexpilot.proposal.propose` / `nexpilot.proposal.list`. Enforces branch-scoped revocable `mcp_tokens` (tracked safely via `mcp_token_meta:` without persisting raw secrets in `settings`). Direct AI writes (`actorType: 'ai_agent'`) fail immediately with `403 RBAC_DENIED`, while valid proposals execute a rolled-back `dryRun` preview as `system` and wait in `pending` state for an authenticated `Owner PIN`.
  - **1-Click `AutoConnector` + `nexcore-erp` Skills (`ponytail` & `twenty-agent-skills` MIT):** `AgentAutoConnector` backs up existing agent config (`~/.claude.json`, `~/.gemini/settings.json`, `~/.gemini/antigravity/mcp_config.json`, `~/.config/opencode/opencode.json`, `~/.codex/config.toml`) to timestamped `.bak` files before upserting `nexcore-erp` (preserving existing servers), installs `SKILL.md` + 4 bilingual playbooks (`daily-brief`, `branch-restock`, `vat-margin-audit`, `vip-crm-followup`), and issues a branch-scoped MCP token. Disconnecting strips only NexCore entries, deletes the installed skill folder, creates a disconnect `.bak`, and revokes the token immediately (`401` on subsequent `/mcp` calls).

---

## Consequences
- **Protected Kernel Untouched (`Zero Schema Drift`):** All 61 SQLite tables, 16 SQLite triggers, 35 GL accounts, 7 roles, 66 permissions, and `phase-0-accepted` through `phase-8-accepted` tags remain intact and unmodified.
- **Strict Clean-Room Licensing (`THIRD_PARTY_NOTICES.md`):** No `GPLv3` (`erpnext`) or `AGPLv3` (`twenty` core) source code was copied; all adaptations (`deepseek-harness`, `t3code`, `codegraph`, `ponytail`, `twenty-agent-skills`) are Pure TypeScript clean-room implementations documented in `THIRD_PARTY_NOTICES.md`.
- **100% Offline Verification:** Web shell client (`dist/public`), bundled `nexcore-erp` skills (`packages/nexpilot/dist/skills`), `docs/diagrams/phase-9.html`, and `acceptance/phase-9/run` (`P9-T01`..`P9-T08`) execute offline on Windows and POSIX with zero external CDN dependencies.
