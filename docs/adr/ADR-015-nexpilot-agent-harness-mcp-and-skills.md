# ADR-015: NexPilot Local CLI Agent Harness (OpenMausBot Pattern), Standard JSON-RPC 2.0 MCP Server & One-Click Skills Auto-Connector

- **Status:** Proposed (Approved — Scheduled for Phase 9, Pure-TS adapted from `t3code`, `codegraph`, `ponytail`)
- **Date:** 2026-11-22
- **Scope:** `packages/core/src/mcp-server.ts`, `packages/core/src/cli.ts`, `packages/plugin-harness/**`, `packages/nexpilot/**`, `apps/web-shell/**`
- **Related:** `ADR-003`, `ADR-011`, `ADR-013`, `ADR-014`

## Context
Existing ERP assistants force business owners either to pay recurring AI proxy markups or to edit raw JSON/CLI configuration files manually. Meanwhile, modern coding and desktop agents (`Claude Code`, `Claude Desktop`, `Antigravity`, `Codex`, `Gemini CLI`, `OpenCode`, `Cursor`, `Ollama`) are increasingly installed locally with the owner's existing credentials. Inspired by the local-harness architecture of `OpenMausBot`, **NexCore** needs an embedded, Arabic-first `NexPilot` harness that scans and invokes locally installed CLI agents inside an intuitive ERP interface AND offers a zero-configuration 1-click Skills + MCP connector — without ever allowing an AI agent to mutate inventory, financial ledgers, catalog prices, or customer data directly.

## Decisions
1. **Pluggable `NexPilotProviderAdapter` Interface (Local CLI Agents in V1, Custom Offline Model Post-Launch):**
   - Define a strict `NexPilotProviderAdapter` contract (`id`, `displayName`, `kind`, `detect()`, `checkAuthStatus()`, `runTurn(request)`).
   - **V1 Production Scope (Local CLI Agents Only):** Implement an OS-aware `LocalAgentScanner` that discovers CLI agents already installed on the host (`claude`, `codex`, `gemini`, `opencode`, `agy`, `ollama`), checks binary availability and local session readiness (`ready` | `needs_login` | `not_installed`), and spawns interactive/headless turns using the customer's existing CLI subscriptions with sanitized subprocess environments (never forwarding unrelated host secrets or database file handles directly).
   - **Post-Launch Extension Slot (Deferred until post-release internal polish & QA pass):** Reserve a dedicated `local-trained-model` adapter slot conforming to `NexPilotProviderAdapter` so a future custom offline NexCore-trained model plugs cleanly into the same in-app chat UI, tool layer, and Dry-Run Proposal Gate without modifying Kernel, UI, or MCP contracts.

2. **Standard `JSON-RPC 2.0` MCP Server (`stdio` + Local HTTP):**
   - Extend `packages/core/src/mcp-server.ts` and `packages/core/src/cli.ts` (`nexcore mcp stdio` + `nexcore mcp serve`) to implement standard Model Context Protocol `JSON-RPC 2.0` framing (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`) alongside backward-compatible REST `/tools/list` and `/tools/call` endpoints.
   - Register read-only ERP tools (`pos.*`, `inventory.*`, `accounting.*`, `crm.*`, `core.*` read queries) AND safe proposal tools (`nexpilot.proposal.create`, `nexpilot.proposal.list`) inside the MCP tool surface.
   - Direct state-mutating ERP actions (`payAndComplete`, `refund`, `transfer.dispatch`, `recordPurchase`, `setOpeningBalance`, etc.) remain unconditionally rejected for `actorType: 'ai_agent'` (`403 RBAC_DENIED`).

3. **Strict Universal PIN Gate & Branch-Scoped Revocable Tokens:**
   - **Strict Universal PIN Gate:** EVERY state-changing operation requested via any AI agent (both the embedded `NexPilot` UI and any external MCP agent) MUST pass through `createDryRunProposal` (`dryRun: true` simulation with automatic SQLite `ROLLBACK`) and persist a `pending_approval` proposal record. Execution happens exclusively after an active `owner` or `manager` approves and passes Argon2id PIN verification (`core.auth.verifyPin`), recording the human approver (`actor_type = 'user'`) in `audit_logs`.
   - **Branch-Scoped Revocable Tokens:** Extend token metadata so each issued SHA-256 `mcp_token` binds either to a single `branch_id` or explicitly to `all_branches` (owner-wide), plus `agent_id` label and independent revocation (`core.mcpToken.revoke`). Every MCP read query and proposal target validates branch scope before dispatching to `executeRegisteredAction`.

4. **One-Click Skills Package & MCP Auto-Connector (`Zero-Tech Setup`):**
   - Ship an official, self-contained `nexcore-erp` Agent Skill Package (`SKILL.md` + bilingual operational playbooks: Executive Daily Brief, Branch Restock Advisor, VAT & Margin Audit, VIP CRM Follow-up).
   - Implement an idempotent `AgentAutoConnector` service exposed via CLI (`pnpm nexcore pilot connect <agent> --scope <branch_id|all>`) and via one-click **«ربط تلقائي» / «فصل»** buttons in `apps/web-shell`:
     1. Detects each supported client's standard config & skills directories (`Claude Code`, `Claude Desktop`, `Antigravity`, `Codex`, `Gemini CLI`, `OpenCode`, `Cursor`).
     2. Writes a timestamped backup of any existing configuration file prior to modification.
     3. Installs the `nexcore-erp` skill directory (`SKILL.md` + playbooks).
     4. Issues a dedicated branch-scoped `mcp_token` and atomically registers the `nexcore-erp` MCP server definition (using `JSON-RPC 2.0` stdio command or authenticated localhost URL).
     5. On **Disconnect**, restores/removes only the `nexcore-erp` entry, cleans up the skill package if managed by NexCore, and immediately revokes the associated `mcp_token`.

## Consequences
- Owners use AI inside a native Arabic RTL `NexPilot` screen powered by their existing local AI subscriptions without paying extra SaaS markups or configuring tokens by hand.
- External AI tools connect and disconnect cleanly in one click with safe backups, branch isolation, and individual token revocation.
- Financial, tax, inventory, and customer integrity stays mathematically guaranteed: 0% chance of autonomous unapproved AI writes, and 100% readiness for adding a custom offline trained model after V1 stabilization.
