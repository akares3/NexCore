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

### Requirement: Local CLI Scanner, MCP Server & 1-Click Auto-Connect *(Planned — Phase 9)*
- **`Phase 9` (`packages/nexpilot` — `ADR-015`):** Clean pure-TS MIT adaptations of `t3code` (Windows `.cmd` shim resolution + local CLI agent scanning/orchestration), `codegraph` (`StdioTransport` JSON-RPC 2.0 MCP server + multi-target auto-connect installer), and `ponytail` (`nexcore-erp` skill bundle) with branch-scoped SHA-256 tokens and `Zero-Tech` UI setup.
- **`Phase 12`:** Optional local offline model slot via `NexPilotProvider` Seam (`minimind` reference).
