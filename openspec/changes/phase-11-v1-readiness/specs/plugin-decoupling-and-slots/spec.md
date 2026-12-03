# Delta Specification: Safe Cleanup & 5-Zone Plugin Decoupling

## Added / Modified Requirements

### Requirement: Unified Branch Resolver, CLI `--list`, & Phase 10 P2 Remediation
- `@nexcore/core` SHALL export unified `resolveEffectiveBranchId`, `resolveBranchDeviceId`, `resolveBranchForWarehouse`, and `resolveBranchIdFromPayload` helpers used consistently across `apps/web-shell/src/server.ts`, `modules/inventory/src/actions/inventory-actions.ts`, `packages/plugin-harness/src/action-entitlement-guard.ts`, and `packages/plugin-harness/src/proposal-gate.ts`.
- Dead shim file `apps/web-shell/client/src/components/PluginErrorBoundary.tsx` SHALL be removed while keeping canonical `PluginErrorBoundary` exported from `@nexcore/ui`.
- `packages/core/src/cli.ts` SHALL handle `--list` (and `list`) before `if (!command)` with optional `--json` and `--module <name>` flags, and import `./actions/print-actions.js` so all registered actions appear in `--list --json`. All new `defineAction` calls SHALL use direct invocation with `< 400` characters before `name:` for `scripts/lint-agent-parity.mjs`.
- Phase 10 P2 notes SHALL be closed:
  - `P2-1`: Legacy `POST /tools/call` in `mcp-server.ts` SHALL explicitly reject `reports_dir` overrides with `403 REPORTS_DIR_OVERRIDE_FORBIDDEN`; `getAllowedReportsDirs()` SHALL allow `os.tmpdir()`/`process.cwd()` only when `VITEST === 'true' || NODE_ENV === 'test'` and restrict non-test environments to `[resolveDefaultReportsDir(), homeDir]`; MCP `reports.export.generate` SHALL confine `output_path` within `[resolveDefaultReportsDir(), os.tmpdir()]`.
  - `P2-2`: `nexpilot.proposal.create` handler in `proposal-gate.ts` SHALL resolve `callerRole` ONLY when `ctx.actorType === 'user' && ctx.actorId` (passing `null` for `ai_agent`/`system`) and invoke `assertProposalActionAllowed(ctx.db, targetAction, callerRole, 'propose')` upfront.

#### Scenario: CLI discovers all registered actions offline
- **WHEN** a developer or agent executes `nexcore --list --json`
- **THEN** the CLI SHALL return a deterministic JSON catalog of all loaded actions including `core.printer.*`, `core.license.*`, `nexpilot.chat.*`, `nexpilot.quickPrompt.*`, and `pulse.sync.*`

### Requirement: 5-Zone Plugin Decoupling & Live `ClientSlotRegistry`
- `resolvePluginIdForAction` SHALL index manifests declaratively while preserving deterministic precedence (`core.*`/`system.*`/`inventory.branch.setup` -> `null`; `nexkitchen` prefixes & explicit actions before `nexcash` `pos.*`), `VERTICAL_PRESET_DEFINITIONS` SHALL be built via `buildVerticalPresets()`, Web Shell `bootstrap.enrich` waterfall hook SHALL eliminate hardcoded `nexcore.plugin.*` flags in `server.ts`, and `ClientPluginCatalog` / `uxHelpers.ts` (preserving legacy `nexcore.plugin.pos` and `nexcore.plugin.inventory` aliases) SHALL drive Launcher, Layout, and route gating.
- `<PluginSlotHost slotKind="..." />` SHALL render only widgets whose owning plugin is enabled in `bootstrap.ui_slots`, wrapped inside `PluginErrorBoundary`.

#### Scenario: Disabling a plugin unmounts its live UI slot widgets cleanly
- **WHEN** `nexcore.plugin.nexstock` or `nexcore.plugin.nexcrm` is disabled for a branch
- **THEN** its `dashboard_widget` / `pos_toolbar` slot widgets SHALL disappear immediately while other plugins and kernel controls continue rendering
