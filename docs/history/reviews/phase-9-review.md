# Phase 9 Independent Security, Standards & Parity Audit Report

- **Reviewer:** `antigravity-reviewer` (`phase9-reviewer-r4`, Round 3 fresh zero-trust context, `NO fork`)
- **Audited Target Commit:** `68283ecfc96c8cc852961027f35a4833c02fe81a` (`git diff phase-8-accepted..HEAD`)
- **Audit Date:** 2026-11-25
- **Final Verdict:** **VERDICT: ACCEPTED** — eligible for cryptographic sign-off (`phase-9-accepted`) upon clean `HEAD` execution of `bash acceptance/phase-9/run` after committing this report.

---

## Executive Summary

Phase 9 transforms **NexCore** from a POS-centric application into the **`NexCore Business OS & NexPilot`** platform specified in `OWNER_VISION.md`, `ADR-015`, `ADR-020`, `openspec/changes/phase-9-business-os-and-nexpilot/`, and `docs/phases/phase-9-plan.md`:

- **Business OS Launcher, Decoupled Catalog & Complete Disappearance (`WP 9.1`, `WP 9.3`):** Promotes `/` to `LauncherPage.tsx`, adds `/plugins` (`PluginsStorePage.tsx`) and `/plugin/:id` (`DynamicPluginView.tsx` inside `PluginErrorBoundary`), decouples `nexcore.plugin.nexcrm` from `nexcore.plugin.nexcash` (`requires: []`), exposes upcoming Phase 12 verticals (`NexCustody`, `NexContracting`, `NexFurniture`) as `coming_soon`, and completely hides disabled plugins from Launcher tiles, sidebar groups, top-bar shift indicators, `Ctrl+K` `AwesomeBar`, and route guards.
- **Commercial `Developer PIN Gate` (`PluginEntitlementProvider` Seam):** Implements `LocalDeveloperPinProvider` (`Argon2id` hashing outside SQLite in `developer-gate.json` with independent `5/10/15` lockout) enforced fail-closed (`enforceDeveloperPin ?? true`) across all store, external plugin, and creator mutation endpoints, with every Round 2 bypass (`POST /api/action`, `proposal-gate.ts`, `mcp-server.ts`, and `POST /api/branches/setup` `fnb`/`hybrid` preset escalation) closed and regression-tested.
- **Persistent Plugin Manager & Unified Ledger Bridge (`WP 9.2`):** Persists external plugin bundles under `<NEXCORE_HOME>/plugins/<id>/` with strict `path.resolve()` traversal protection, case-insensitive Windows NTFS `MANIFEST_OVERWRITE_FORBIDDEN` enforcement, built-in ID reservation, pre-install SQL boundary scanning, isolated per-plugin `store.json`, reversible `.removed/` Undo/Restore, global cross-branch disable on uninstall, and `accounting.journal.postFromPlugin` enforcing active plugin status, 35-account COA lookup, balanced integer `piasters` (`SUM(debit) === SUM(credit) > 0`), closed-period triggers, idempotency, and `audit_logs` attribution.
- **`NexPilot` Engine, Standard `JSON-RPC 2.0` MCP, 1-Click Auto-Connector & Creator Studio (`WP 9.4`, `WP 9.5`):** Delivers `packages/nexpilot` in Pure TypeScript (zero `effect-ts`) with Windows `.cmd` shim resolution (`resolveNpmCmdShimToNodeScript` + metacharacter guard + `stdin` prompt passing), `sanitizeSubprocessEnv()` secret stripping, reserved Phase 12 `LocalTrainedModelAdapter` slot, dual-transport `JSON-RPC 2.0` MCP (`nexcore mcp stdio` + HTTP `POST /mcp` with 1 MiB stream/body frame caps), branch-scoped revocable `mcp_tokens` with strict manager/owner RBAC isolation, 1-click `AgentAutoConnector` (`.bak` config backups, `nexcore-erp` `SKILL.md` + 4 playbooks, UUID idempotency keys, immediate `401` revocation on disconnect), and `Developer PIN`-gated `NexPilotPluginCreator` with duplicate detection and staging `scanPluginDirectory` enforcement.
- **Verification & Governance (`WP 9.6`):** Zero modifications to frozen `packages/database/**`, `acceptance/phase-0..8/**`, `docs/adr/ADR-001..019*`, or `scripts/sign-phase.mjs`. All live checks (`verify-signoff --phase 8`, `lint-forbidden.sh`, `lint-plugin-boundaries.mjs`, `pnpm docs:check`, `pnpm build`, `pnpm verify`: 40/40 test files, 66/66 tests) passed with 0 failures and 0 timeouts. **0 P0 blockers, 0 P1 blockers.**

---

## Axis 1 — Standards, Immutability, Clean-Room & Security Audit

### 1.1 Immutable Phase 0–8 Boundary Check (`git diff --name-only phase-8-accepted..HEAD`)
- `packages/database/**`: **0 modifications** (all 61 SQLite tables, 16 triggers, 35 GL accounts, 7 roles, and 66 permissions untouched) (**PASS**)
- `acceptance/phase-0..8/**`: **0 modifications** (**PASS**)
- `docs/adr/ADR-001..019*`: **0 modifications** (only `ADR-020` added) (**PASS**)
- `scripts/sign-phase.mjs`: **0 modifications** (**PASS**)
- `feature_list.json` (`Phase 0..8` entries): **0 modifications** (`Phase 9` `P9-T01..P9-T08` appended cleanly) (**PASS**)

### 1.2 Static Hygiene, Boundaries, Clean-Room & Offline Compliance
- `node scripts/verify-signoff.mjs --phase 8`: **PASS** (`phase-8-accepted` HMAC signature & git tag verified against commit snapshot).
- `bash scripts/lint-forbidden.sh`: **PASS** (0 `any`, 0 `@ts-ignore`, 0 `@ts-expect-error`, 0 `eslint-disable`, 0 `vi.mock`, 0 `jest.mock`; `eslint.config.mjs` enforces `noInlineConfig: true` and `@typescript-eslint/no-explicit-any: 'error'`).
- `node scripts/lint-plugin-boundaries.mjs`: **PASS** (`{"ok":true,"scanned_files":28,"violations":[]}`, scanning `packages/plugin-harness/src`, `packages/nexpilot/src`, `apps/web-shell/src`, `apps/desktop/src`, `apps/owner-pwa/src`).
- `pnpm docs:check`: **PASS** (`docs:check OK — all docs aligned to phase-8-accepted`).
- **Clean-Room & Open-Source Attribution (`THIRD_PARTY_NOTICES.md`):** **PASS** — Zero `GPLv3` (`erpnext`) or `AGPLv3` (`twenty-server`/`twenty-front`) source code copied; zero `effect-ts` dependencies; clean-room Pure TypeScript adaptations from MIT libraries (`deepseek-harness`, `t3code`, `codegraph`, `ponytail`, `twenty-agent-skills`, `twenty-ui`, `archify`, `OpenSpec`, `Understand-Anything`) documented in `THIRD_PARTY_NOTICES.md`.
- **100% Offline & Windows Safety:** **PASS** — Zero external `http://`/`https://` URLs or CDN links in `docs/diagrams/phase-9.html` or `apps/web-shell/dist/public` (local `@fontsource/cairo` `.woff`/`.woff2` fonts bundled); `path.join()`/`path.resolve()` used across `plugin-manager.ts`, `developer-gate.ts`, `local-agent-scanner.ts`, `auto-connector.ts`, and `plugin-creator.ts`.

### 1.3 Security & Round 2 Remediation Verification Matrix (`docs/PROCESS.md`)

| Control / Remediation Target | Status | Code & Test Evidence |
| :--- | :---: | :--- |
| `Developer PIN` Gate (`LocalDeveloperPinProvider`) | **PASS** | `packages/plugin-harness/src/developer-gate.ts`: `Argon2id` hash stored in `developer-gate.json`, independent `5/10/15` lockout, zero hash returned over HTTP, fail-closed `enforceDeveloperPin ?? true` in `apps/web-shell/src/server.ts:1693`. Tested in `P9-T02`. |
| `POST /api/action` Developer Gate Enforcement | **PASS** | `apps/web-shell/src/server.ts:2090-2097` unconditionally rejects `core.plugin.toggle` and `core.module.toggle` with HTTP `403 DEVELOPER_PIN_REQUIRED`. Tested in `phase9-developer-gate.test.ts:295-319`. |
| `ProposalGate` & MCP Proposal Developer Gate | **PASS** | `packages/plugin-harness/src/proposal-gate.ts:34-37,204-208,278-282` (`createDryRunProposal` & `approveAndExecuteProposal`) and `packages/core/src/mcp-server.ts:258-265` (`nexpilot.proposal.{propose,create}`) block `core.plugin.toggle` and `core.module.toggle` with `DEVELOPER_PIN_REQUIRED`. Tested in `phase9-developer-gate.test.ts:322-339` and `phase9-mcp-rbac-proposal.test.ts:129-155`. |
| `POST /api/branches/setup` Preset Escalation Guard | **PASS** | `apps/web-shell/src/server.ts:2242-2267` requires valid `developer_pin` before creating a branch with `fnb` or `hybrid` preset when `nexkitchen` is disabled on default branch, leaving zero DB rows on `403`. Tested in `phase9-developer-gate.test.ts:205-221,342-362`. |
| `core.mcpToken.{issue,list,revoke}` RBAC & Isolation | **PASS** | `packages/core/src/actions/core-actions.ts:870-885,965-977,1075-1097`: forces `effectiveIssuedBy = ctx.actorId` (blocks `issued_by_user_id` forgery), blocks non-owner `all_branches` tokens (`OWNER_ROLE_REQUIRED_FOR_ALL_BRANCHES`), blocks cross-branch issue/list/revoke (`CROSS_BRANCH_TOKEN_DENIED`), and hides `all_branches` tokens from branch managers. Tested in `phase9-pilot-api.test.ts:280-315`. |
| `/api/nexpilot/agents{,/connect,/disconnect}` Isolation | **PASS** | `apps/web-shell/src/server.ts:3581-3708`: enforces `owner`/`manager` role (`403` for cashiers), filters visible connections per branch excluding `all_branches`, blocks managers from minting `all_branches` tokens, and blocks viewing/overwriting/disconnecting owner `all_branches` or cross-branch connections (`CROSS_BRANCH_CONNECT_DENIED` / `CROSS_BRANCH_DISCONNECT_DENIED`). Tested in `phase9-pilot-api.test.ts:248-368`. |
| Windows NTFS Manifest Overwrite & ID Validation | **PASS** | `packages/plugin-harness/src/plugin-manager.ts:189-197,350-358,385-393`: case-insensitive `MANIFEST_OVERWRITE_FORBIDDEN` check blocks `PLUGIN.MANIFEST.JSON` overwrite on NTFS; `listExternalPlugins()` and `listRemovedPlugins()` enforce `parsed.id === entry.name` and reject `BUILTIN_PLUGIN_IDS`. Tested in `phase9-plugin-manager-and-ledger.test.ts:83-152`. |
| Global Cross-Branch Plugin Uninstall Disable | **PASS** | `packages/plugin-harness/src/plugin-manager.ts:114-135`: `syncPluginStateInDb(..., false, false)` executes `UPDATE settings SET value_json = ?, updated_at = ? WHERE key = ?` across all branches; `accounting.journal.postFromPlugin` (`accounting-actions.ts:415-437`) fails closed (`PLUGIN_NOT_ENABLED`) across `branch_br1` and `branch_br2`. Tested in `phase9-plugin-manager-and-ledger.test.ts:343-402`. |
| Unified Ledger Bridge (`accounting.journal.postFromPlugin`) | **PASS** | `modules/accounting/src/actions/accounting-actions.ts:293-458` + `tax-and-rounding.ts:186-199,640-646`: validates active plugin status, 35-account COA (`account_code`/`account_id`/`system_role`), non-negative integer `piasters` with `SUM(debit) === SUM(credit) > 0`, closed-period trigger, `idempotency_key`, and `audit_logs` `source_plugin_id` attribution. Tested in `P9-T03` & `P9-T04`. |
| Windows Subprocess Hygiene & `.cmd` Shim Safety | **PASS** | `packages/nexpilot/src/local-agent-scanner.ts:121-152,190-278,552-566`: `sanitizeSubprocessEnv` strips `NEXCORE_*`, `DATABASE_*`, `SECRET`, `PASSWORD`, `PASSPHRASE`, `PRIVATE_KEY`, `_PIN`; `resolveNpmCmdShimToNodeScript` executes Node directly (`shell: false`); metacharacter guard rejects unsafe `.cmd` args; `runTurn` passes prompt via `stdinText`. Tested in `P9-T05`. |
| Standard `JSON-RPC 2.0` MCP & AI Read-Only Guard | **PASS** | `packages/core/src/mcp-server.ts`: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call` over `stdio` & `/mcp` HTTP + legacy REST; `MAX_MCP_BODY_BYTES` (1 MiB) enforced in HTTP (`413`) and `createJsonRpcStreamFramer`; direct `ai_agent` writes immediately blocked `403 RBAC_DENIED`; `Dry-Run + Owner PIN` executes as `actor_type = 'user'`. Tested in `P9-T05` & `P9-T06`. |
| P2 Polish Items Verification | **PASS** | `DynamicPluginView.tsx:67-82,174-179,218-223` passes `active_branch_id`; `PilotPage.tsx:316` restricts `all_branches` toggle to `owner`; `auto-connector.ts:279,301,403` uses `crypto.randomUUID()` idempotency keys; `server.ts:3765-3771` returns `403` on boundary violations in `/api/nexpilot/creator/build`; `mcp-server.ts:684,707,737,750` caps stream frames at `MAX_MCP_BODY_BYTES`. |

---

## Axis 2 — Spec, `OWNER_VISION.md`, ADRs & Live Acceptance Parity

### 2.1 Plan & `feature_list.json` (`P9-T01`..`P9-T08`) Coverage
- **`P9-T01`**: Decoupled `NexCRM` (`requires: []`) active alongside `NexBooks` while `NexCash` & `NexKitchen` are disabled; `NexCustody`, `NexContracting`, `NexFurniture` listed as `coming_soon` and blocked from activation (`PLUGIN_NOT_AVAILABLE`). Verified in `packages/plugin-harness/test/phase9-decoupled-catalog.test.ts`.
- **`P9-T02`**: `LocalDeveloperPinProvider` (`Argon2id` + `5/10/15` lockout) enforced fail-closed (`403 DEVELOPER_PIN_REQUIRED` / `INVALID_DEVELOPER_PIN`) across `/api/plugins/toggle`, `/api/plugins/preset`, `/api/action`, `/api/proposals/create`, `/api/branches/setup`, and `/api/nexpilot/creator/build`. Verified in `apps/web-shell/test/phase9-developer-gate.test.ts`.
- **`P9-T03`**: `NexCorePluginManager` path-traversal/builtin-hijack/NTFS-overwrite/boundary-guard protections, isolated `store.json`, `accounting.journal.postFromPlugin` balanced integer piaster posting + unbalanced/disabled rejection, global multi-branch uninstall disable (`.removed/` Undo), and Restore. Verified in `packages/plugin-harness/test/phase9-plugin-manager-and-ledger.test.ts`.
- **`P9-T04`**: Business OS routes (`/`, `/plugins`, `/plugin/:id`), RTL breadcrumbs, `LauncherPage`, `PluginsStorePage`, `DynamicPluginView` inside `PluginErrorBoundary`, complete disappearance of disabled `NexCash` from Launcher, sidebar, shift pill, routes, and `Ctrl+K` `AwesomeBar`, plus HTTP external plugin lifecycle and GL bridge. Verified in `apps/web-shell/test/phase9-os-launcher-and-ui.test.ts`.
- **`P9-T05`**: Windows `.cmd` shim resolution, `sanitizeSubprocessEnv()`, Phase 12 `LocalTrainedModelAdapter` slot, dual-framing `JSON-RPC 2.0` MCP (`stdio` newline + `Content-Length` and HTTP `/mcp`), branch-scoped token enforcement (`BRANCH_SCOPE_DENIED`), 1 MiB `413` guard, and immediate `401` on revocation. Verified in `packages/nexpilot/test/phase9-scanner-and-mcp-jsonrpc.test.ts`.
- **`P9-T06`**: Direct `ai_agent` writes blocked (`403 RBAC_DENIED` on REST and `-32003`/403 on JSON-RPC), Developer-PIN-gated actions blocked from MCP proposals, `nexpilot.proposal.propose` rolled-back Dry-Run draft, wrong Owner PIN rejection, and valid Owner PIN execution audited as `actor_type = 'user'`. Verified in `packages/nexpilot/test/phase9-mcp-rbac-proposal.test.ts`.
- **`P9-T07`**: `AgentAutoConnector` preserving user JSON (`claude`, `gemini`) and TOML (`codex`) configs with timestamped `.bak` backups, installing `SKILL.md` + 4 playbooks (`daily-brief.md`, `branch-restock.md`, `vat-margin-audit.md`, `vip-crm-followup.md`), issuing branch-scoped tokens, and clean disconnect revoking tokens (`401`). Verified in `packages/nexpilot/test/phase9-autoconnect-and-creator.test.ts`.
- **`P9-T08`**: `NexPilotPluginCreator` enforcing `Developer PIN`, catalog duplicate recommendation, staging `scanPluginDirectory` SQL boundary guard, live install, balanced GL posting, PIN-gated Undo/Restore, plus HTTP Pilot APIs (`PilotPage` SSR + RBAC isolation). Verified in `packages/nexpilot/test/phase9-autoconnect-and-creator.test.ts` and `apps/web-shell/test/phase9-pilot-api.test.ts`.

### 2.2 Governance Artifacts & Offline Diagrams
- `docs/adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md`: Complete architectural decision record covering Business OS Launcher, `Developer PIN Gate` (`PluginEntitlementProvider`), `NexCorePluginManager`, Unified Ledger Bridge, Hybrid Schema-Driven UI (`client_entry` slot), and `NexPilot`; **0 `TBD` placeholders**. (**PASS**)
- `docs/diagrams/phase-9.mmd` & `docs/diagrams/phase-9.html`: Complete, interactive RTL offline diagram with **0 external URLs / 0 CDN fetches**. (**PASS**)
- `acceptance/phase-9/run`: Executes `verify-signoff --phase 8`, clean working tree check, `pnpm verify`, `lint-forbidden.sh`, `lint-plugin-boundaries.mjs`, `pnpm docs:sync && pnpm docs:check`, full JUnit XML + targeted Phase 9 vitest runs, offline zero-CDN asset scan, `verify-manifest` across Phases `0..9`, and writes `acceptance-result.json`. (**PASS**)

### 2.3 Live Build & Test Suite Execution (`HEAD 68283ec`)
- `pnpm build`: **12/12 packages built cleanly** (including `@nexcore/nexpilot` skills copy to `dist/skills` and `@nexcore/web-shell` offline Vite bundle).
- `pnpm verify`: **PASS** (`typecheck` 11/11, `lint` 11/11, `vitest run` **40/40 test files, 66/66 tests passed**, 0 failures, 0 timeouts, `build` 12/12).

---

## Findings Ledger

### Open P0 / P1 Blockers
- **0 P0 Blockers**
- **0 P1 Blockers**

### Minor Non-Blocking P2 Notes (Future Phase 10/12 Hardening)
1. **P2-1 (`apps/web-shell/src/server.ts:2242-2297`):** `POST /api/branches/setup` gates `fnb`/`hybrid` preset escalation behind `Developer PIN` when `nexkitchen` is disabled on `defaultBranchId`, while newly created branches with `preset: 'retail'` inherit built-in `default_enabled: true` flags via `applyVerticalPreset`. In Phase 12, when upgrading `PluginEntitlementProvider` to org/machine-level `Ed25519` entitlements, new branches should inherit org-wide enabled plugin entitlements rather than per-branch `default_enabled: true` defaults.
2. **P2-2 (`packages/core/src/actions/core-actions.ts:970`):** In `core.mcpToken.list`, `excludeAllBranches = true` is currently nested inside `if (actor.role_code !== 'owner' && actor.branch_id)`. Moving `excludeAllBranches = true` to apply whenever `actor.role_code !== 'owner'` (matching `core.mcpToken.revoke` and `filterVisibleConnections`) provides defense-in-depth if a non-owner user is ever created without a `branch_id`.
3. **P2-3 (`packages/plugin-harness/src/plugin-manager.ts:189-197,307-320`):** As defense-in-depth behind the `Developer PIN` gate, strip trailing dots/spaces when checking `plugin.manifest.json` on Win32 NTFS and assert `manifest.id === id && !BUILTIN_PLUGIN_IDS.has(manifest.id)` inside `restoreExternalPlugin()`.
4. **P2-4 (`packages/core/src/mcp-server.ts:683-723`):** In `createJsonRpcStreamFramer`, add an explicit `headerEnd > MAX_MCP_BODY_BYTES` guard after finding `\r\n\r\n`/`\n\n` so a single oversized chunk with a >1 MiB header block is rejected before header regex parsing.

---

## Final Verdict

**VERDICT: ACCEPTED**

Phase 9 meets all NexCore architectural, security, clean-room licensing, Windows offline, and `OWNER_VISION.md` / `ADR-015` / `ADR-020` acceptance standards with 0 P0 and 0 P1 blockers. Proceeding to commit this audit report, execute `bash acceptance/phase-9/run` live on clean `HEAD`, and issue cryptographic sign-off (`phase-9-accepted`).
