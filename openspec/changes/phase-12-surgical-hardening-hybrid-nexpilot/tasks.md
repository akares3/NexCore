# Phase 12 Implementation Tasks (`phase-12-surgical-hardening-hybrid-nexpilot` — Goldfish-Hardened)

## Execution Waves & Non-Overlapping Builder Ownership (`Antigravity Swarm — Hydrogen High`)

### Wave A — Kernel, Domain Modules & Honest Sync (`Workspace: "share"`, parallel & merged before Wave B)

1. **Builder 1 — Core Actions, RBAC Intersection, MCP Schemas, CLI Parity, Thermal Printing & Backup Scheduler (`@nexcore/core`)**
   - `packages/core/src/define-action.ts` (optional `inputSchema` on `ActionDefinition`; `subjectUserId?: string | null` on BOTH `ActionExecutionOptions` and `ActionTransactionContext`; effective RBAC intersection `Perm(subject_user) ∩ Perm(role_ai_agent) ∩ ReadOnly` when `actorType === 'ai_agent'` + `subjectUserId`)
   - `packages/core/src/mcp-server.ts` (export `inputSchema` in `buildMcpToolList`, read `subject_user_id`/`auth_session_id` from `mcp_token_meta:<id>`, ban `actorType: 'system'` in `createScopedProposalRecord` using human `actorType: 'user'` resolution, enforce `PROPOSAL_FORBIDDEN_ACTIONS` including `pos.shift.closeBlind`/`closeWithExceptions`, deduplicate `proposalTools`)
   - `packages/core/src/actions/core-actions.ts` (`core.mcpToken.issue` persists `subject_user_id`/`auth_session_id`/`deployment_mode` in `mcp_token_meta:<id>`; fix `excludeAllBranches` in `core.mcpToken.list` when non-owner `branch_id` is null; add `revokeMcpTokensForSessionOrUser` helper + auto-revoke on `core.user.update` deactivation; add `core.backup.getSchedule`/`saveSchedule`, `core.security.getAutoLock`/`saveAutoLock`, `core.user.changeOwnPin`, `core.shiftControls.get`/`save`)
   - `packages/core/src/backup-engine.ts` (move default `.backup-master.key` to `<NEXCORE_HOME>/keys/.backup-master.key` with legacy read fallback; secondary external dir copy with non-blocking warning)
   - `packages/core/src/backup-scheduler.ts` (NEW: configurable `DailyBackupScheduler` — enabled, hour/minute, >24h catch-up, retention, secondary path, auto-verify, stale status)
   - `packages/core/src/printing/{escpos-formatter.ts, transports.ts, print-worker.ts}` (CP1256/CP864 Arabic codepages, structured multi-station `prep_ticket` formatting, dual printer profiles `receipt` + `kitchen`/`bar` honoring `printer_name`/station, prevent `browser_preview` from marking jobs `printed`)
   - `packages/core/src/actions/print-actions.ts` (fix synthetic `mcp_token:static` / `mcp_token:local_stdio` in `resolvePrinterActorScope`; support dual printer profiles in `getHardwareConfig`/`saveHardwareConfig`)
   - `packages/core/src/cli.ts`, `packages/core/src/index.ts`, `.gitignore`

2. **Builder 2 — Accounting, Inventory Parity, POS Shifts/Orders/KDS & Honest Sync (`@nexcore/accounting`, `@nexcore/inventory`, `@nexcore/pos`, `@nexcore/sync-engine`)**
   - `modules/accounting/src/actions/accounting-actions.ts` (control-account manual JE guard on `1210`/`2010`/`1140` scoped strictly to manual JEs `!reference_type || reference_type IN ('manual','manual_adjustment')` exempting reversals/subledger posts; distinct approver `approved_by_user_id !== shift.cashier_user_id` on drawer expenses preserving `P3-T03`; `reports.vat` default year/month + fix `OR` period/date overlap; `reports.balances` keep `include_closing: true` default for post-closing Trial Balance + add opt-in `exclude_closing: true` / `include_closing: false`)
   - `modules/inventory/src/stock-parity.ts` (NEW: unified `computeLowStockSummary()` & `computeStockVsGlParity()`)
   - `modules/inventory/src/costing-engine.ts` (role-gated `avg_cost_milli_piasters` masking for non-`owner/manager/accountant` honoring `ctx.subjectUserId`)
   - `modules/inventory/src/actions/{inventory-actions.ts, phase7-catalog-purchase-actions.ts, transfer-actions.ts}` (`assertWarehouseBelongsToBranch`, unified outbox payload shape on `recordPurchase`/`settle`, unified low-stock helper in `branchMatrix`, role-gated cost masking)
   - `modules/inventory/src/index.ts`
   - `modules/pos/src/actions/shift-actions.ts` (run `checkCloseBlindGuards` BEFORE denomination check preserving `P4-T05`; strict `sum(denominations) === counted_cash_piasters` + reject non-array JSON; remove silent electronic-tender fallback on `closeBlind`; require explicit `counted_cash_piasters` on `closeWithExceptions` while keeping its electronic fallback when omitted preserving `P4-T05`; distinct approver for non-owners + owner self-shift PIN+reason when PIN is provisioned; configurable `write_off` cap default 500 EGP storing reason/attachment zero-DDL in `settings` `shift_resolution_meta:<shiftId>` + `shift_events.notes` or charge to `1130`; drawer balance check on `deposit` + configurable 5,000 EGP drawer alert; block duplicate open shifts per cashier; mask `expected_*`/`variance_*` on `ctx.dryRun`)
   - `modules/pos/src/actions/order-actions.ts` (fix `H2` partial payment GL/COGS/stock/`1140`/outbox + settlement without double-posting + block adding/voiding on `partially_paid`/`completed`/`refunded`; zero-DDL `payment_pending_review` guard using `orders.status = 'on_hold'` + `order_payments.settlement_status = 'pending'` + `settings` `order_payment_review:<orderId>`; KDS `Auto-Fire` default on `dine_in` with configurable strict block; ignore `prep_station='none'`; block `recipe_item` without active recipe; support priced `raw_ingredient` direct sale with stock+COGS; emit structured `order_number`/`table_code`/`station`/`items`/`stations` on `prep_ticket` `print_jobs`)
   - `packages/sync-engine/src/{types.ts, supabase-config.ts, sync-engine.ts, stock-sync.ts, index.ts}` (`OfflineOnlyCloudSyncTransport` keeping outbox rows `pending` in `offline_only` mode while keeping `InMemoryCloudSyncTransport` test-only; pure `hasHistory` check in `stock-sync.ts` matching `@nexcore/inventory` without cross-package circularity)

### Wave B — Plugin Harness & Agent Parity (`Workspace: "share"`, after Wave A merges cleanly)

3. **Builder 3 — Plugin Harness (`NexReports`, `NexPulse`, `NexCRM`, `ProposalGate`, `OfflineLicense`, Per-User Chat/Memory & 2-Toggle Policy) (`@nexcore/plugin-harness` + `scripts/lint-agent-parity.mjs`)**
   - `packages/plugin-harness/src/plugins/nexreports-plugin.ts` (`posRegister` VAT KPI derived from GL `acc_2020` without `LIMIT` truncation, include `discount` & `service_charge`, clarify `grossProfit` product net sales label, reuse `computeStockVsGlParity()`)
   - `packages/plugin-harness/src/plugins/nexpulse-plugin.ts` (reuse unified `computeLowStockSummary()` & `computeStockVsGlParity()`; separate `cloud_sync_parity` from `stock_gl_parity` in `pulse.owner.summary`)
   - `packages/plugin-harness/src/plugins/nexcrm-plugin.ts` (move search/segment filtering to SQL `WHERE/HAVING` before `LIMIT/OFFSET` removing 500 cap; accept `filter` alias for `segment`; unify `branch_id` filtering; add `crm.customer.update` with `tax_id`)
   - `packages/plugin-harness/src/proposal-gate.ts` (ban `actorType:'system'` in dry-run previews using human `actorType:'user'` resolution; add `pos.shift.closeBlind` & `pos.shift.closeWithExceptions` to `PROPOSAL_FORBIDDEN_ACTIONS`; register `nexpilot.proposal.propose` alias cleanly; **preserve `if (!pinData.authenticated) {`** for `mutation-check.mjs`)
   - `packages/plugin-harness/src/chat-session-store.ts` (per-`(branchId, safeUserId)` isolation + sanitized `<= 4KB` style-only `memory.json`)
   - `packages/plugin-harness/src/nexpilot-policy.ts` (NEW: Owner-only default + per-user `2 Toggles` `allow_cli_agent` & `allow_direct_api` + `access_level` + AES-256-GCM encrypted Direct HTTP API key store under `<NEXCORE_HOME>/keys/nexpilot-direct-api.enc` + `nexpilot.policy.*` & `nexpilot.directApi.*` actions)
   - `packages/plugin-harness/src/plugins/nexpilot-chat-actions.ts` (per-user session/memory `defineAction` updates)
   - `packages/plugin-harness/src/offline-license.ts` (`core.license.status` reuses existing `getSharedActionLicenseProvider()`; **preserve `crypto.verify(`** for `mutation-check.mjs`)
   - `packages/plugin-harness/src/index.ts`, `scripts/lint-agent-parity.mjs` (remove hardcoded `'nexpilot.proposal.propose'` seed now that it is a registered `defineAction`)

### Wave C — Hybrid `NexPilot` Engine (`Workspace: "share"`, after Wave B merges cleanly)

4. **Builder 4 — Hybrid `NexPilot` Engine (`@nexcore/nexpilot`) & Clean-Room Notices**
   - `packages/nexpilot/src/acp-adapter.ts` (`opencode run` fix + `CLI Help Banner Guard` -> `PROVIDER_CLI_PROTOCOL_ERROR`)
   - `packages/nexpilot/src/openai-compatible-adapter.ts` (NEW: Direct HTTP API streaming/turn adapter + online-only check)
   - `packages/nexpilot/src/priority-queue.ts` (NEW: 5-slot priority queue `P0 Owner > P1 Manager > P2 Staff > P3 Background` -> `429 QUEUE_FULL`)
   - `packages/nexpilot/src/persona-prompt.ts` (NEW: server-side Egyptian concise persona inspired by `blader/humanizer` & `ayghri/i-have-adhd` MIT + `<user_style_preferences_data>` wrapper)
   - `packages/nexpilot/src/auto-connector.ts` (`deploymentMode: 'terminal'` writes HTTP `/mcp` URL + ephemeral token, ZERO `NEXCORE_DB`)
   - `packages/nexpilot/src/chat-orchestrator.ts` (Hybrid routing honoring Owner-only + `2 Toggles`, fallback ONLY on `PROVIDER_CLI_PROTOCOL_ERROR` / `engine_id === 'auto'` / `allow_fallback: true` preserving `P11-T05`, 5-slot queue, online-only check for cloud/HTTP providers only exempting `ollama`/test adapters, effective user RBAC intersection, server-only persona prompt, per-user memory/sessions)
   - `packages/nexpilot/src/index.ts`, `THIRD_PARTY_NOTICES.md`

### Wave D — Web Shell Server & Client UI (`Workspace: "share"`, after Wave C merges cleanly)

5. **Builder 5 — Web Shell Server, Plugins, Clean Demo Seed & CLI Start (`apps/web-shell/src`)**
   - `apps/web-shell/src/server.ts` (**ZERO `nexcore.plugin.*` strings (`P11-T02`)!** Start `ThermalPrintWorker`, start `DailyBackupScheduler`, start `syncEngine` on non-immediate interval when Supabase configured & not in `VITEST` unless opt-in, default `requireLicense` to `true` only in production, dispatch print jobs on `pos.order.fireItems`, revoke session/user MCP tokens on `POST /api/auth/logout` & `POST /api/auth/lock` & user deactivation, expose `/api/auth/change-pin`, `/api/backups/schedule`, `/api/security/autolock`, `/api/shifts/controls`)
   - `apps/web-shell/src/plugins/{nexcrm.ts, nexpilot.ts, nexpulse.ts}` (pass `branch_id` + `filter`/`segment` + `PUT /api/customers/:id`; ignore client `system_prompt` completely, enforce Owner-only + `2 Toggles` on all NexPilot endpoints, expose `/api/nexpilot/policies`, `/api/nexpilot/direct-api`, `/api/nexpilot/memory`; truthful offline sync status)
   - `apps/web-shell/src/demo-seed.ts` (100% `defineAction` realistic seed preserving all seeded IDs, low-stock alerts, and **zero open shifts** after seeding, with recipes + ingredients + KDS + linked customers + real closed shifts + `Stock-vs-GL Variance = 0`)
   - `apps/web-shell/src/cli-start.ts` (remove PIN printing, add LAN notice, pass production `requireLicense`)
   - Test alignment in `apps/web-shell/test/pre-phase10-accounting-and-stress.test.ts` (canonical denomination array format) & `apps/web-shell/test/phase9-pilot-api.test.ts` (owner enables manager delegation toggles before manager NexPilot assertions)

6. **Builder 6 — Web Shell Client UI (`Auto-Lock`, Default PIN Change, Dual Printers, Backup Schedule, CRM Edit, Hybrid `NexPilot` Config & `AR/EN` i18n)** *(can run in parallel with Builder 5 once Wave C contracts are locked, or immediately after)*
   - `packages/ui/src/i18n.ts` & `apps/web-shell/client/src/lib/{api.ts, types.ts}`
   - `apps/web-shell/client/src/App.tsx` & `apps/web-shell/client/src/components/{Layout.tsx, AutoLockModal.tsx, ChangeDefaultPinModal.tsx, PrintSettingsPanel.tsx}` (`Auto-Lock` preserving open POS cart + instant lock button; force `0000` PIN change in fresh/prod mode; dual `receipt` + `kitchen/bar` printer tabs; preserve `w-[52px]` & `data-rail-position="left"`)
   - `apps/web-shell/client/src/pages/{CustomersPage.tsx, PilotPage.tsx, SettingsPage.tsx, ShiftsPage.tsx, PosPage.tsx}` (server-side CRM search/filter + Edit drawer + `tax_id`; `PilotPage` Owner 2-toggle user delegation table + encrypted Direct API card + per-user memory prefs preserving `'ربط المساعدين ومراجعة المقترحات'`; `SettingsPage` fully editable Daily Backup Scheduler + Cash/Drawer limits + Auto-Lock timeout + KDS Auto-Fire; `ShiftsPage` drawer limit warning & write-off attachment/reason)

---

## Acceptance Tests, Architecture Docs & Sign-Off (`feature_list.json`)

- [ ] `P12-T01`: Accounting & Report Parity (`posRegister` VAT === GL `acc_2020`, `discount`/`service_charge` shown, unified `low_stock` & `stock_gl_parity` vs `cloud_sync_parity`, `reports.vat` defaults/no overlap, `reports.balances` `period_close` exclusion, control account manual JE guard)
- [ ] `P12-T02`: Cash & Shift Anti-Theft Controls (exact denomination sum + reject non-array JSON, no silent electronic/`closeWithExceptions` fallbacks, distinct approver, configurable `write_off` cap/Owner PIN/attachment/`1130`, drawer balance check + limit alert, single open shift per cashier)
- [ ] `P12-T03`: Partial Payment (`H2`) & KDS/Recipe Guards (revenue/COGS/stock/`1140`/outbox on partial payment + settlement without double-posting + `payment_pending_review`; `dine_in` `Auto-Fire` & strict toggle; ignore `prep_station='none'`; block recipe-less `recipe_item`; priced `raw_ingredient` sale; structured `prep_ticket` payload)
- [ ] `P12-T04`: Inventory Validation & NexCRM Scale Fixes (`assertWarehouseBelongsToBranch`, unified purchase/settle outbox payload, SQL-level CRM search/filter beyond 500 customers, `filter` alias, unified `branch_id`, `crm.customer.update` + `tax_id`)
- [ ] `P12-T05`: MCP Schema Export, CLI Parity & Clean `defineAction` Demo Seed (`buildMcpToolList` explicit `inputSchema`, `cli.ts --list === lint:parity`, synthetic `mcp_token:static`/`local_stdio` printer scope, `excludeAllBranches` fix, clean `demo-seed.ts` with `Stock-vs-GL Variance = 0`, zero PIN print in `cli-start.ts`)
- [ ] `P12-T06`: Real Operations — Dual Thermal Printing, Configurable Daily Backup Scheduler, Honest Offline Sync & Production Licensing (background `ThermalPrintWorker` routing `receipt` vs `kitchen`/`bar` + Arabic CP1256/CP864 + truthful `browser_preview`; configurable `DailyBackupScheduler` + separated `.backup-master.key` + secondary path warning + auto-verify; `OfflineOnlyCloudSyncTransport` keeping rows `pending`; production `requireLicense: true`)
- [ ] `P12-T07`: Hybrid `NexPilot` Engine — `OpenCode` Fix, Help Banner Guard, Direct HTTP API, 5-Slot Priority Queue & Fallback (no help banner leakage, `PROVIDER_CLI_PROTOCOL_ERROR` fallback, encrypted Direct API key never returned to browser, 5-slot `P0 > P1 > P2 > P3` + `429 QUEUE_FULL`, online-only check)
- [ ] `P12-T08`: Hybrid `NexPilot` Per-User Security — Owner Default, `2 Toggles`, Effective RBAC Intersection & 6 Security Hole Closures (`allow_cli_agent`/`allow_direct_api`, `Perm(user) ∩ Perm(ai_agent)`, ban `actorType:'system'` previews & `closeBlind` proposals + `dryRun` mask, `avg_cost` role masking, instant token revocation on logout/Auto-Lock/deactivation + zero `NEXCORE_DB` on Terminal, per-`(branchId, userId)` sessions & `<=4KB` sanitized memory, server-only persona prompt)
- [ ] `P12-T09`: Shared-Screen `Auto-Lock`, Forced `0000` PIN Change (Fresh/Prod Only) & Full `AR/EN` Client UI Parity (open POS cart preserved behind lock modal, instant lock revoking MCP tokens, `52px` left rail preserved, zero CDN/XSS/AI-Slop)
- [ ] `docs/architecture/adr/ADR-023-phase12-surgical-hardening-ops-and-hybrid-nexpilot.md`
- [ ] `docs/history/diagrams/phase-12.mmd` & `docs/history/diagrams/phase-12.html` (100% offline, zero CDN)
- [ ] `acceptance/phase-12/run` + Fresh Independent Reviewer (`docs/history/reviews/phase-12-review.md`) + `phase-12-accepted` tag
- [ ] Archive to `openspec/changes/archive/` & `pnpm docs:sync && pnpm docs:check`
