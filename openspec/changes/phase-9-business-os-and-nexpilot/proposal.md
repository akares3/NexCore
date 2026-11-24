# Change: Phase 9 — `NexCore Business OS` (`OS Launcher` + `Plugin Store` + `Developer PIN Gate` + `Persistent Plugin Manager`) & `NexPilot` Engine

- **Status:** PROPOSED (Approved Architecture Blueprint — Ready for Step-by-Step Execution)
- **Baseline:** `phase-8-accepted` (`88c6dfa`)
- **Vision & Constitution Alignment:** [`OWNER_VISION.md`](../../../OWNER_VISION.md) · [`AGENTS.md`](../../../AGENTS.md)
- **Architecture References:** [`ADR-015`](../../../docs/adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md) · `ADR-020` *(Phase 9 deliverable)* · [`Phase 9 Plan`](../../../docs/phases/phase-9-plan.md)
- **Clean-Room Open-Source Benchmarks (`MIT` Only for Adapted Patterns):**
  - `deepseek-harness` (`plugin-manager`, `creation-recommendations` — MIT): persistent plugin bundle install/undo/restore lifecycle & duplicate-checked creation cards.
  - `t3code` (MIT): Windows-safe CLI shim detection (`where`/`.cmd`) & local agent orchestration.
  - `codegraph` (MIT): `JSON-RPC 2.0` `StdioTransport` MCP framing & safe config auto-connect backups.
  - `ponytail` (MIT): self-contained multi-agent `nexcore-erp` skill bundle packaging.
  - `ERPNext` (GPLv3) & `Twenty` core (AGPLv3): **ZERO source code copied** — single unified ledger & ergonomic benchmark only.

---

## Why (Problem Statement)
1. **POS/F&B Gravity vs. Business OS Vision:** Through Phase 8, `NexCore` has a strong backend `Plugin Harness`, yet `apps/web-shell` still mounts fixed POS-centric screens by default, `NexCRM` depends on `NexCash`, and external plugins cannot be dropped into a directory and launched dynamically.
2. **Commercial IP Protection (`Developer PIN Gate`):** Merchants must see the full capability catalog in-app, while enabling/installing/uninstalling plugins MUST be gated behind a dedicated developer secret (`Developer PIN`, upgradable later to signed hardware-bound activation or remote provisioning), never controllable by the store owner.
3. **Zero-Config Local AI (`NexPilot`) & Hybrid Dynamic Plugin Creator:** Owners need local CLI agent discovery + `JSON-RPC 2.0` MCP + 1-click Skills under `Dry-Run + Owner PIN`, while the developer needs a safe `Developer PIN`-gated plugin creator emitting `Schema-Driven UI` bundles wired to `NexBooks` via a unified balanced journal action.

---

## Scope of Phase 9 (`WP 9.1 → WP 9.6`)
1. **Business OS Kernel & Decoupled Catalog (`WP 9.1`):**
   - Decouple `nexcore.plugin.nexcrm` from `nexcore.plugin.nexcash` in `packages/plugin-harness/src/plugin-registry.ts`.
   - Extend manifest contracts (`availability: 'installed' | 'builtin' | 'coming_soon'`, `icon`, `ui_schema?`, `client_entry?` slot for Phase 12 React modules) and list upcoming vertical catalog entries (`nexcore.plugin.nexcustody`, `nexcore.plugin.nexcontracting`, `nexcore.plugin.nexfurniture`).
   - Implement `PluginEntitlementProvider` CapabilitySeam + `LocalDeveloperPinProvider` (`Argon2id` + independent `5/10/15` lockout) gating all HTTP plugin toggle/install/uninstall/restore operations (`403 DEVELOPER_PIN_REQUIRED`).
2. **Persistent External Plugin Manager & Unified Ledger Bridge (`WP 9.2`):**
   - Load/install/uninstall (`Undo`)/restore external bundles under `<NEXCORE_HOME>/plugins/<id>/` with path-traversal protection and per-plugin isolated storage (zero direct access to the 61 kernel SQLite tables).
   - Register `accounting.journal.postFromPlugin` (`defineAction`) requiring active plugin status, valid GL account codes, integer `piasters` (`SUM(debit) === SUM(credit) > 0`), `idempotency_key`, and full `audit_logs` attribution.
3. **`NexCore OS Launcher`, Store & Hybrid UI Renderer (`WP 9.3`):**
   - Add `'launcher'` (`/`), `'plugins'` (`/plugins`), and `'plugin'` (`/plugin/:pluginId`) routes in `packages/ui/src/router.ts`.
   - Build `LauncherPage.tsx`, `PluginsStorePage.tsx` (Installed vs. Full Catalog + `Developer PIN` modal), and `DynamicPluginView.tsx` (`Schema-Driven UI` inside `PluginErrorBoundary`).
   - Drive sidebar & `Ctrl+K` `AwesomeBar` dynamically from active enabled plugins only (disabling `NexCash` completely hides `/pos` and `/shifts`).
4. **`NexPilot` Local Scanner & `JSON-RPC 2.0` MCP Server (`WP 9.4`):**
   - Build `packages/nexpilot` (`NexPilotProviderAdapter` with reserved `local-trained-model` Phase 12 slot + Windows-safe `LocalAgentScanner` with sanitized env).
   - Upgrade `packages/core/src/mcp-server.ts` & `cli.ts` to standard `JSON-RPC 2.0` (`stdio` + HTTP) with branch-scoped revocable `mcp_tokens`, keeping direct AI writes strictly blocked (`403 RBAC_DENIED`) and all mutations gated by `Dry-Run + Owner PIN`.
5. **1-Click Skills Auto-Connector & Developer Plugin Creator (`WP 9.5`):**
   - Ship `nexcore-erp` `SKILL.md` + 4 playbooks and `AgentAutoConnector` with timestamped config backups and atomic token revocation on disconnect.
   - Implement `Developer PIN`-gated `PluginCreationCard` workflow (duplicate catalog check -> scaffold isolated bundle + boundary lint + test -> install & launch on `NexCore OS Launcher` with `Undo`/`Restore`) and `PilotPage.tsx`.
6. **Governance, ADRs, Offline Diagrams & Phase 9 Acceptance Gate (`WP 9.6`):**
   - Author `ADR-020`, offline `docs/diagrams/phase-9.{mmd,html}`, `P9-T01..P9-T08` in `feature_list.json`, and `acceptance/phase-9/run`.

---

## Non-Negotiable Safety & Non-Regression Guarantees
- **Zero Regression on Signed Baseline (`phase-0-accepted` .. `phase-8-accepted`):** All **61 SQLite tables**, **16 triggers**, **35 chart-of-accounts rows**, **7 roles**, and **66 permissions** remain untouched.
- **Zero Linter/Type Bypasses & 100% Offline Windows Safety:** Zero `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, `jest.mock`; all paths use `path.join()`/`path.resolve()`; zero CDN assets.
- **Strict Sign-Off Separation:** Builders and Coordinators NEVER execute `node scripts/sign-phase.mjs`; only the Fresh Independent Reviewer (`Gemini 4 Neon XHigh`, NO `fork`) signs `phase-9-accepted` after a clean gate run.
