# Independent Review Report — Phase 12 (`phase-12-surgical-hardening-hybrid-nexpilot`)

**Reviewer Role:** Fresh Independent Reviewer (Round 2, empty starting context)  
**Target Implementation Commit Audited:** `4438700a9df023955b6ebdee7ab2e4e84c651024` (`git diff phase-11-accepted..HEAD`)  
**Review Scope:** Two-axis independent audit — Axis A (Standards, Security, Immutability & Clean-Room) and Axis B (Spec Completeness, Acceptance & Round 1 Blocker Closure)  
**Verdict:** **APPROVED** (0 P0 blockers, 0 P1 blockers, 2 P2 non-blocking observations)

---

## 1. Axis A — Standards, Security, Immutability & Clean-Room Audit

### 1.1 Immutable Boundaries & Phase 11 Integrity
- Verified `git diff --name-only phase-11-accepted..HEAD` against immutable boundaries (`packages/database/src/ddl.ts`, `acceptance/phase-0..11/**`, `scripts/sign-phase.mjs`): **0 modified files**.
- Verified `apps/web-shell/src/server.ts` diff against `phase-11-accepted..HEAD` for hardcoded `nexcore.plugin.*` literals: **0 matches**.
- Verified `node scripts/verify-signoff.mjs --phase 11`: exited `0` (`Verified phase 11 signoff and tag phase-11-accepted (feature_list.json verified against the signed commit snapshot)`).

### 1.2 Static Hygiene, Parity & Clean-Room Verification
- `pnpm verify`: exited `0` (`typecheck`, `lint`, `lint:parity`, `test`, `build` across all 12 workspace packages; Vitest **49 test files / 115 tests passed, 0 failed**).
- `pnpm lint:parity` & `node packages/core/dist/cli.js --list --json`: both exited `0` and matched identically at **`159`** registered actions across CLI/MCP loader, Web Shell routes, and NexPilot Skills.
- `bash scripts/lint-forbidden.sh`: exited `0` (0 matches for `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `vi.mock`, `jest.mock`).
- `node scripts/lint-plugin-boundaries.mjs`: exited `0` (`{"ok":true,"scanned_files":55,"violations":[]}`).
- Direct scans across 221 source/config files in `packages/`, `modules/`, and `apps/` (excluding `dist/` and `node_modules/`) plus `docs/history/diagrams/phase-12.html`:
  - `any`, `innerHTML`/`dangerouslySetInnerHTML` (non-test), forbidden tokens, and external CDN URLs: **0 matches** (`diagramExternalUrls: []`).
- `THIRD_PARTY_NOTICES.md` verified clean-room: `D:\Brave Downloads\Gits\erpnext` (GPLv3) and `D:\Brave Downloads\Gits\twenty` Core/Front (AGPLv3) remain domain/UX reference-only; MIT attributions updated cleanly (`blader/humanizer`, `ayghri/i-have-adhd`, `OpenMausBot` Apache-2.0 non-enterprise core, `twenty-ui`, `twenty-agent-skills`).

### 1.3 Quality Gate Tooling Verification
- `pnpm scan:dead`: exited `0` (`ok: true`, `mode: "report_only"`, `scanned_src_files: 165`, `scanned_consumer_files: 226`, `unreachable_files_count: 0`, `unused_exports_count: 440`).
- `pnpm weigh:dist`: exited `0` (`ok: true`, `violations: []`, `web-shell/dist/public: 3.81 MB / max 5.00 MB`, `largest JS chunk: 419.50 KB / max 1.50 MB (apps/web-shell/dist/public/assets/index-CEq7uCIF.js)`).
- `pnpm test:mutation`: exited `0` (`ok: true`, `total_mutants: 5`, `killed_count: 5`, `survived_count: 0` across `tax`, `retail`, `entitlement`, `license`, `proposal` in isolated temp workspace).
- `pnpm docs:check`: exited `0` (`docs:check OK — all docs aligned to phase-11-accepted`).

---

## 2. Axis B — Spec Completeness, Parity & Round 1 Blocker Closure (`P12-T01..P12-T09`)

### 2.1 Round 1 Blocker & Observation Closure Verification
1. **`[P0-1]` Instant MCP Token Revocation & Enforcement — CLOSED**
   - `apps/web-shell/src/plugins/nexpilot.ts` (`POST /api/nexpilot/agents/connect`) enforces `allow_cli_agent`, deployment mode (`hub` vs `terminal`), and passes `authSessionId: session.sid` into `autoConnector.connectAgent`.
   - `apps/web-shell/src/server.ts` injects `auth_session_id` and `subject_user_id` into `core.mcpToken.issue`, validates `isAuthSessionActive` on live `POST /mcp`, and calls `revokeMcpTokensForSessionOrUser` on `/api/auth/logout`, `/api/auth/lock`, and prior-user session switch in `/api/auth/login`.
   - `packages/core/src/actions/core-actions.ts` revokes MCP tokens on `core.user.update` (`is_active = 0`), and `packages/plugin-harness/src/nexpilot-policy.ts` auto-revokes on `allow_cli_agent = false`.
   - `packages/core/src/mcp-server.ts` (`authenticateMcpToken`, lines 253–287) rejects tokens immediately when the bound auth session is inactive, the subject user is inactive, or `nexpilot_user_policy:<userId>.allow_cli_agent` is disabled. Verified in `[P12-T08]` (`phase12-hardening-and-hybrid-nexpilot.test.ts:1494-1563`).
2. **`[P1-1]` Dual-Printer `profiles` Unification — CLOSED**
   - `profiles` (`receipt`, `kitchen`, `bar` with `enabled`) unified across `packages/core/src/actions/print-actions.ts`, `packages/core/src/printing/{escpos-formatter.ts,transports.ts,print-worker.ts}`, `apps/web-shell/client/src/components/PrintSettingsPanel.tsx`, and `[P12-T06]` (`phase12-hardening-and-hybrid-nexpilot.test.ts:744-838`).
3. **`[P1-2]` Per-User Isolated NexPilot Memory (`notes`) — CLOSED**
   - `packages/plugin-harness/src/chat-session-store.ts` isolates per-`(branchId, userId)` `sessions.json` and `memory.json` under `<NEXCORE_HOME>/pilot-chats/<safeBranchId>/<safeUserId>/`, strips system/prompt tags and numeric monetary values, and rejects payloads exceeding `4096` bytes (`MEMORY_LIMIT_EXCEEDED`).
   - Contract (`notes`) unified across `nexpilot-chat-actions.ts`, `apps/web-shell/src/plugins/nexpilot.ts` (`GET/POST /api/nexpilot/memory`), `apps/web-shell/client/src/lib/api.ts`, and `PilotPage.tsx`; verified in `[P12-T08]` (lines 1246–1306).
4. **`[P1-3]` NexPilot Policy `caller_policy` Alignment — CLOSED**
   - `GET /api/nexpilot/policy` (`apps/web-shell/src/plugins/nexpilot.ts:96-115`) returns `caller_policy` from `nexpilot.policy.get` in alignment with `api.ts` and `PilotPage.tsx`; verified in `[P12-T08]` (lines 1179–1189).
5. **`[P1-4]` Terminal Mode `mcp http-bridge` (Zero `NEXCORE_DB`) — CLOSED**
   - `packages/core/src/cli.ts:141-143` intercepts `mcp http-bridge` before `loadInstalledModules()` and `ensureInitializedDatabase()`, delegating to `startMcpHttpBridge` (`packages/core/src/mcp-server.ts`) with Hub URL + Bearer token only.
   - `packages/nexpilot/src/auto-connector.ts` omits `NEXCORE_DB` and emits `http-bridge` args + `NEXCORE_HUB_URL` in `terminal` mode. Verified end-to-end via `startMcpHttpBridge` and spawned `cli.js mcp http-bridge` in `[P12-T08]` (lines 1385–1492).
6. **`[P1-5]` Bounded 5-Slot Priority Queue (`P0 > P1 > P2 > P3`) & HTTP `429 QUEUE_FULL` — CLOSED**
   - `packages/nexpilot/src/priority-queue.ts:25-53` enforces 5 concurrency / 5 queue slots with `P0 > P1 > P2 > P3` priority ordering; `apps/web-shell/src/plugins/nexpilot.ts:412-419` returns HTTP `429` (`code: 'QUEUE_FULL'`) when full.
7. **`[P1-6]` `access_level` (`read_only` vs `read_and_propose`) Enforcement — CLOSED**
   - Enforced across `nexpilot-policy.ts`, `proposal-gate.ts` (`nexpilotProposalCreateAction` lines 193–207 & `createDryRunProposal`), `mcp-server.ts` (`createScopedProposalRecord`), `chat-orchestrator.ts` (lines 716–731), `apps/web-shell/src/plugins/nexpilot.ts` (`POST /api/proposals/create` lines 861–869), and `PilotPage.tsx`; verified in `[P12-T08]` (lines 1308–1435).
8. **`[P2-1]` & `[P2-2]` UI Controls — CLOSED**
   - `apps/web-shell/client/src/pages/SettingsPage.tsx:1585-1650` renders editable `retain_weekly`, `retain_monthly`, `catch_up_after_hours`, and `secondary_dir` inputs for `owner`.
   - `apps/web-shell/client/src/components/PrintSettingsPanel.tsx:643-668` renders the test-print station profile selector (`default`/`receipt`/`kitchen`/`bar`).

### 2.2 Domain & Phase 12 Acceptance Coverage (`P12-T01..P12-T09`)
- **Governance Artifacts Verified:** `openspec/changes/phase-12-surgical-hardening-hybrid-nexpilot/{proposal.md,design.md,tasks.md}`, all three delta `specs/*`, `feature_list.json` (`P12-T01..P12-T09`), `docs/architecture/adr/ADR-023-phase12-surgical-hardening-ops-and-hybrid-nexpilot.md`, `docs/history/diagrams/phase-12.{mmd,html}`, `.gitignore` (excludes `*.nxcbk`, `.backup-master.key`, `.env*`, `*.pem`, `license.key`), and `acceptance/phase-12/run`.
- **Financial, Stock, POS/KDS, CRM & Security Parity Verified:**
  - `modules/accounting/src/actions/accounting-actions.ts`: control-account manual JE guard (`1210` requires `owner` + `allow_control_account_override` + `override_reason`; `1140`/`2010` require subledger entity), drawer expense self-approval ban, `exclude_closing` option on balances, strict VAT month matching (`substr(entry_date, 1, 7)`), and GL `acc_2020` parity in `nexreports-plugin.ts`.
  - `modules/inventory/src/stock-parity.ts`, `inventory-actions.ts`, `transfer-actions.ts`: `assertWarehouseBelongsToBranch`, unified `computeLowStockSummary` & `computeStockVsGlParity`, role-gated `avg_cost` null masking (`canActorViewItemCost`).
  - `modules/pos/src/actions/{shift-actions.ts,order-actions.ts}`: strict denomination JSON sum check, zero silent electronic fallback on `closeBlind`, explicit `counted_cash_piasters` on `closeWithExceptions`, SoD & Owner PIN & attachment/cap checks on discrepancy resolution, deposit drawer balance + alert check, single open shift per cashier, H2 partial payment (`1140` + idempotent settlement without double revenue/COGS), `order_payment_review` hold, `dine_in` Auto-Fire KDS default/toggle, and recipe/raw-ingredient guards.
  - `packages/plugin-harness/src/plugins/nexcrm-plugin.ts` & `apps/web-shell/src/plugins/nexcrm.ts`: SQL-level search/segment/branch pagination beyond 500 customers, `tax_id`, and `PUT /api/customers/:id` (`crm.customer.update`).
  - `packages/core/src/{backup-engine.ts,backup-scheduler.ts}` & `packages/sync-engine/src/*`: separated keys vault (`resolveBackupKeysDir`), `>24h` catch-up & non-blocking USB warning, and `OfflineOnlyCloudSyncTransport` keeping `sync_outbox` rows pending.
  - `apps/web-shell/client/src/{App.tsx,components/Layout.tsx,components/AutoLockModal.tsx,components/ChangeDefaultPinModal.tsx}`: idle Auto-Lock & instant lock preserving POS state, fresh-mode `0000` default PIN replacement modal, and fixed `52px` left icon rail (`data-rail-position="left"`).

---

## 3. Non-Blocking Observations (P2)

1. **`P2-1` — Direct `POST /api/action core.mcpToken.issue` (`packages/core/src/actions/core-actions.ts:1148-1197`):** While `POST /api/nexpilot/agents/connect` blocks users with `allow_cli_agent = false` up front (`403`) and `authenticateMcpToken` (`packages/core/src/mcp-server.ts:257-287`) rejects their tokens at runtime on `/mcp`, an authorized `manager` whose `allow_cli_agent` toggle is `false` can still mint an unusable token if invoking `core.mcpToken.issue` directly via `/api/action`. Failing closed at `/mcp` authentication prevents all MCP access; adding an upfront check inside `core.mcpToken.issue` can be deferred cleanly.
2. **`P2-2` — `nexpilot.proposal.propose` `ctx.dryRun === true` branch (`packages/plugin-harness/src/proposal-gate.ts:638-672`):** When `nexpilot.proposal.propose` is called with `ctx.dryRun === true` (CLI `--dry-run`, rolling back all writes), its `dryRun` branch calls `executeRegisteredAction` without checking `access_level` or `assertProposalActionAllowed` beforehand, whereas all persisted proposal paths (`!ctx.dryRun` -> `createDryRunProposal`, MCP `createScopedProposalRecord`, and HTTP `/api/proposals/create`) strictly enforce both guards, and `pos.shift.closeBlind` itself nulls out `expected_*` / `variance_*` in `ctx.dryRun`.

---

## 4. Final Sign-Off

All Phase 12 verification gates, immutability checks, clean-room checks, Round 1 blocker closures (`[P0-1]`, `[P1-1..P1-6]`, `[P2-1..P2-2]`), and two-axis architectural audits pass with **0 P0** and **0 P1** blockers. Phase 12 (`phase-12-surgical-hardening-hybrid-nexpilot`) is **APPROVED** for clean-HEAD `acceptance/phase-12/run` execution and cryptographic sign-off (`phase-12-accepted`).
