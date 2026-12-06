# Phase 12 Delta Spec — Hybrid NexPilot Architecture & Per-User Security Hardening

## Requirements

### Requirement: Fixed `OpenCode` Invocation & `CLI Help Banner Guard` (`P12-01`)
- `AcpCliProviderAdapter` SHALL invoke `opencode` using valid non-interactive arguments (`opencode run [--model <model>]`) instead of unsupported `-p`.
- A `CLI Help Banner Guard` SHALL inspect CLI stdout/stderr and reject help/usage dumps (`Usage:`, `Commands:`, `Options:`, `--help`) with `PROVIDER_CLI_PROTOCOL_ERROR`, NEVER persisting them as assistant messages, and triggering automatic fallback to the next authorized engine in the chain.

### Requirement: Owner-Only Default & Per-User `2 Toggles` Delegation (`Hybrid NexPilot`)
- By default, `NexPilot` chat, MCP token issuance, and CLI connections SHALL be enabled for `owner` ONLY.
- The `owner` SHALL be able to configure per-user delegation in `NexPilot -> Config` (`nexpilot.policy.upsert` / `list`):
  1. **Toggle 1 (`allow_cli_agent`):** Permits the user to connect a Local CLI Agent from a **Terminal** device via Hub HTTP `/mcp` using a short-lived per-user token (with ZERO `NEXCORE_DB` / SQLite file access; Hub local CLI spawning remains strictly Owner/Developer only).
  2. **Toggle 2 (`allow_direct_api`):** Permits the user to chat via the Owner-configured **`Direct HTTP API`** (`OpenAI-compatible` provider), suitable for non-owner Hub staff and tablets with zero shell/filesystem access.
  3. **`access_level`:** `'read_only'` or `'read_and_propose'` (still gated by `Dry-Run + Owner/Manager PIN`).
- The Owner's `Direct HTTP API` credentials (`base_url`, `api_key`, `model`) SHALL be saved encrypted with AES-256-GCM outside SQLite (`<NEXCORE_HOME>/keys/nexpilot-direct-api.enc`, with optional server env override) and NEVER returned in plaintext to the browser.

### Requirement: 5-Slot Priority Queue, Fallback & Online-Only Guard
- `NexPilotChatOrchestrator` SHALL route turns through a **5-Slot Priority Queue** (`P0 Owner > P1 Manager > P2 Staff > P3 Background`), rejecting overflow cleanly with HTTP `429 QUEUE_FULL`.
- `NexPilot` SHALL operate online-only for remote cloud/HTTP providers (`direct_api`), checking connectivity and returning a calm localized offline message when unreachable (exempting `ollama` and injected test adapters). Cross-engine fallback SHALL trigger only on `PROVIDER_CLI_PROTOCOL_ERROR`, `engine_id === 'auto'`, or opt-in `allow_fallback: true` (preserving explicit `engine_id: 'opencode'` offline banner `offline_engine: true`).

### Requirement: Closure of All 6 `Hybrid NexPilot` Security Holes
1. **Effective RBAC Intersection:** Every per-user MCP token SHALL store `subject_user_id` and `auth_session_id` in `settings` (`mcp_token_meta:<id>`, zero DDL). `enforceRbacPolicy` SHALL evaluate `Perm(subject_user.role) ∩ Perm(role_ai_agent) ∩ ReadOnly`, preventing cashiers/baristas from reading accounting or audit data through AI.
2. **Dry-Run / Blind Close Protection:** `createDryRunProposal`, `nexpilot.proposal.create`, and `createScopedProposalRecord` SHALL NEVER execute dry-run previews as `actorType: 'system'`; they SHALL run previews as `actorType: 'user'` using `subjectUserId ?? issuedByUserId ?? input.actorId` (with `user_owner_default` fallback strictly for legacy `static`/`local_stdio` or actor-less internal calls). `pos.shift.closeBlind` and `pos.shift.closeWithExceptions` SHALL be listed in `PROPOSAL_FORBIDDEN_ACTIONS` across BOTH `proposal-gate.ts` and `mcp-server.ts`, and `pos.shift.closeBlind` SHALL mask `expected_*`/`variance_*` under `dryRun: true`.
3. **Item Cost Confidentiality:** `inventory.stock.getBalances` and `inventory.stock.branchMatrix` SHALL mask `avg_cost_milli_piasters` (`null`) unless the effective human role is in `{'owner', 'manager', 'accountant'}`.
4. **Zero Token Revocation Race & Zero `NEXCORE_DB` on Terminals:** `POST /api/auth/logout`, `Auto-Lock`, user switch, and user deactivation (`core.user.update` `is_active: false`) SHALL immediately revoke all `mcp_tokens` bound to that `auth_session_id` or `subject_user_id`. `AgentAutoConnector` in `terminal` mode SHALL write ONLY Hub HTTP `/mcp` URL + ephemeral token and NEVER write `NEXCORE_DB`.
5. **Per-`(branchId, userId)` Chat & Memory Isolation:** Chat sessions and style memory SHALL be stored under `<NEXCORE_HOME>/pilot-chats/<safeBranchId>/<safeUserId>/{sessions.json, memory.json}` with a hard `4096`-byte limit on `memory.json`, stripping numeric financial amounts and system-prompt directives, injected strictly inside `<user_style_preferences_data>` tags.
6. **Server-Side System Prompt Only:** Web Shell `nexpilot` routes SHALL completely ignore any client-supplied `system_prompt` and inject the concise Egyptian Arabic / English persona (`humanizer` + `i-have-adhd` MIT clean-room style) strictly on the server.
