# Phase 12 Architecture & Module Boundary Design (Goldfish-Hardened)

## 1. Strict Workspace Dependency DAG (Zero Circular Dependencies, Zero DDL Changes)

```text
@nexcore/database (IMMUTABLE: 61 tables, 16 triggers, 35 accounts, 7 roles, 66 permissions)
   └─► @nexcore/core
         ├── define-action.ts (explicit optional `inputSchema`, `subjectUserId` on `ActionExecutionOptions` & `ActionTransactionContext`, RBAC intersection `Perm(user) ∩ Perm(ai_agent)`)
         ├── mcp-server.ts (export `inputSchema` in `buildMcpToolList`, `mcp_token_meta:<id>` subject_user_id/auth_session_id, ban `actorType:'system'` previews)
         ├── backup-engine.ts & backup-scheduler.ts (separated `<NEXCORE_HOME>/keys/.backup-master.key`, configurable `DailyBackupScheduler` + secondary path + auto-verify)
         ├── printing/{escpos-formatter.ts, transports.ts, print-worker.ts} (CP1256/CP864 Arabic codepages, multi-printer profiles `receipt` + `kitchen`/`bar`, truthful `browser_preview` status)
         ├── actions/{core-actions.ts, print-actions.ts} (`excludeAllBranches` fix, synthetic `mcp_token:static`/`local_stdio` scope fix, session-bound MCP token revocation, `core.backup.schedule*`, `core.security.autoLock*`, `core.user.changeOwnPin`)
         └── cli.ts (exact action count parity with `lint:parity`)
   ├─► @nexcore/inventory
   │     ├── stock-parity.ts (NEW unified `computeLowStockSummary()` & `computeStockVsGlParity()`)
   │     ├── costing-engine.ts (role-gated `avg_cost_milli_piasters` masking for non-owner/manager/accountant)
   │     └── actions/{inventory-actions.ts, phase7-catalog-purchase-actions.ts, transfer-actions.ts} (`assertWarehouseBelongsToBranch`, canonical outbox payload, unified low-stock helper, cost masking)
   ├─► @nexcore/accounting
   │     └── actions/accounting-actions.ts (control account `1210/2010/1140` manual JE guard, distinct approver on expenses, `reports.vat` defaults + date/period overlap fix, `reports.balances` `period_close` exclusion with `include_closing`)
   ├─► @nexcore/pos
   │     └── actions/{shift-actions.ts, order-actions.ts} (strict denomination sum/JSON check, distinct approver + configurable `write_off` cap/attachment + `1130` employee charge + drawer deposit cap/alert + single open shift per cashier + blind-close `dryRun` mask; partial-payment GL/COGS/stock/1140 + `payment_pending_review` + KDS `Auto-Fire` + ignore `prep_station='none'` + block recipe-less `recipe_item` + priced `raw_ingredient` sale + structured `prep_ticket` payload)
   └─► @nexcore/sync-engine
         ├── supabase-config.ts & sync-engine.ts (`OfflineOnlyCloudSyncTransport` leaving outbox `pending`/`local_only`, keeping `InMemoryCloudSyncTransport` test-only)
         └── stock-sync.ts (uses unified `hasHistory` low-stock semantics matching `@nexcore/inventory`)
               │
               ▼
       @nexcore/plugin-harness
         ├── proposal-gate.ts (ban `actorType:'system'` in dry-run preview; forbid `closeBlind`/`closeWithExceptions`; register `nexpilot.proposal.propose` alias cleanly; preserve `if (!pinData.authenticated) {` for mutation-check)
         ├── chat-session-store.ts (per-`(branchId, safeUserId)` sessions + `memory.json` `<= 4KB` style-only sanitized store)
         ├── nexpilot-policy.ts (NEW: Owner-only default + per-user `2 Toggles` (`allow_cli_agent`, `allow_direct_api`, `access_level`) + encrypted Direct HTTP API key store under `<NEXCORE_HOME>/keys/nexpilot-direct-api.enc`)
         ├── offline-license.ts (`core.license.status` consults shared provider so `requireLicense` stays consistent)
         └── plugins/{nexreports-plugin.ts, nexpulse-plugin.ts, nexcrm-plugin.ts, nexpilot-chat-actions.ts}
               │
               ▼
       @nexcore/nexpilot
         ├── acp-adapter.ts (`opencode run` fix + `CLI Help Banner Guard` -> `PROVIDER_CLI_PROTOCOL_ERROR`)
         ├── openai-compatible-adapter.ts (NEW: Direct HTTP API streaming/turn adapter, online-only check)
         ├── priority-queue.ts (NEW: 5-slot priority queue `P0 > P1 > P2 > P3` -> `429 QUEUE_FULL`)
         ├── persona-prompt.ts (NEW: server-side concise Egyptian/English persona inspired by `humanizer` + `i-have-adhd` MIT, wrapped `<user_style_preferences_data>`)
         ├── auto-connector.ts (`deploymentMode: 'terminal'` writes HTTP `/mcp` URL + ephemeral token, ZERO `NEXCORE_DB`)
         └── chat-orchestrator.ts (Hybrid routing: Owner CLI / Terminal CLI vs Direct HTTP API fallback, 5-slot queue, effective user RBAC intersection, server-only system prompt)
               │
               ▼
       apps/web-shell (Server & Client)
         ├── src/server.ts (ZERO `nexcore.plugin.*` strings! Start `ThermalPrintWorker`, `DailyBackupScheduler`, conditional `syncEngine.start()`, production `requireLicense`, revoke session MCP tokens on logout/lock/user-disable, `fireItems` print dispatch)
         ├── src/plugins/{nexcrm.ts, nexpilot.ts, nexpulse.ts} (strip client `system_prompt`, enforce 2-toggle policy, pass `branch_id` + `filter`/`segment` to CRM, truthful sync status)
         ├── src/{demo-seed.ts, cli-start.ts} (100% `defineAction` realistic seed with `Stock-vs-GL = 0`; remove PIN printing; LAN notice)
         └── client/src/* (`Auto-Lock` modal preserving open POS cart + instant lock button, mandatory `0000` PIN change modal in fresh/prod mode, `CustomersPage` server search + edit + `tax_id`, `PilotPage` 2-toggle delegation + encrypted Direct API config, `SettingsPage` backup schedule + cash thresholds + dual printers, `PrintSettingsPanel` dual printer profiles)
```

---

## 2. Key Technical Decisions (Zero DDL & Zero Regressions)

### 2.1 Zero-DDL Persistence Strategy for Phase 12
All new Phase 12 state uses either the existing `settings` table or encrypted/JSON files under `<NEXCORE_HOME>` (zero SQLite schema changes):
- `settings` (`branch_id = 'GLOBAL'` or branch-scoped):
  - `mcp_token_meta:<tokenId>`: `{ all_branches: boolean, subject_user_id: string | null, auth_session_id: string | null, deployment_mode: 'hub' | 'terminal' }` (graduates to `mcp_tokens` columns in `Wave 13A`).
  - `nexpilot_user_policy:<userId>`: `{ allow_cli_agent: boolean, allow_direct_api: boolean, access_level: 'read_only' | 'read_and_propose', updated_by, updated_at }`.
  - `shift_resolution_meta:<shiftId>`: `{ resolution_action, reason, attachment_path, approver_user_id, decided_at }` (zero-DDL companion to `shifts` + `shift_events.notes` + `audit_logs.after_json`).
  - `order_payment_review:<orderId>`: `{ status: 'payment_pending_review', payment_method, reference_no, flagged_at, actor_id }` (paired with valid DDL `orders.status = 'on_hold'` + `order_payments.settlement_status = 'pending'`, avoiding `orders.status` CHECK violation).
  - `shift_controls:<branchId>`: `{ write_off_approval_cap_piasters: 50000, drawer_cash_alert_piasters: 500000, kds_auto_fire_on_pay: true }`.
  - `backup_schedule:GLOBAL`: `{ enabled: true, hour: 3, minute: 0, catch_up_after_hours: 24, retain_daily: 7, retain_weekly: 4, retain_monthly: 12, secondary_dir: null }`.
  - `security_autolock:<branchId>`: `{ enabled: true, idle_minutes: 5 }`.
  - `print_hardware:<branchId>`: extended JSON object preserving backward-compatible top-level fields (`transport`, `tcp_host`, `tcp_port`, `windows_printer_name`, `paper_width_mm`, `open_cash_drawer`) plus optional `profiles: { receipt?: ..., kitchen?: ..., bar?: ... }`.
- `<NEXCORE_HOME>/keys/` (outside `backups/` and outside SQLite):
  - `.backup-master.key` (mode `0o600`; legacy fallback read from `<backupDir>/.backup-master.key` if present for older backups).
  - `nexpilot-direct-api.enc` (AES-256-GCM encrypted Direct HTTP API key + base_url + model; key never returned to browser).
- `<NEXCORE_HOME>/pilot-chats/<safeBranchId>/<safeUserId>/`:
  - `sessions.json` (isolated per branch AND per user; owner falls back smoothly to legacy `<safeBranchId>/sessions.json` if needed).
  - `memory.json` (hard limit `4096` bytes; style preferences only, stripped of numbers/amounts and prompt-injection patterns).

### 2.2 Dual-Printer Routing Without Breaking `print_jobs` Unique Constraint
- `ddl.ts` L980 enforces `UNIQUE(order_id, document_type, round_number)` on `print_jobs`.
- `pos.order.fireItems` keeps inserting 1 `prep_ticket` row per `(order_id, round_number)` (preserving `P4-T01`), with structured `payload_json`:
  `{ order_id, order_number, table_code, round_number, ticket_ids, station, items: [...], stations: [{ station: 'kitchen'|'bar', items: [...] }] }`.
- `ThermalPrintWorker` inspects `document_type` and `stations[]`:
  - For `receipt` / `z_report`: formats with `receipt` profile (`CP1256`/`CP864` Arabic encoding) and sends to `receipt` printer transport.
  - For `prep_ticket`: formats each station group cleanly (never raw JSON) and routes to the matching `kitchen` or `bar` printer profile (falling back to `receipt` only if no separate kitchen/bar profile is configured).
  - When transport is `browser_preview`, `ThermalPrintWorker` does NOT mark queued hardware jobs as physically `printed` (leaves them `queued` / returns preview-only state so operators are never misled).

### 2.3 Partial Payment (`H2`) Accounting Flow (Using Existing 35 Accounts)
- When `pos.order.payAndComplete` completes with `allow_partial: true` and `remaining_due > 0`:
  - Order transitions to `partially_paid`, recognizes full revenue + VAT (`4010..4060`, `2020`), deducts inventory + posts COGS (`Dr 5010 / Cr 1210`), debits received tender(s) (`1010/1030/1040/1050`), and debits the exact unpaid remainder to **`1140` (`customer_receivable`)** with `subledger_entity_type: 'customer'` (when `customer_id` is attached; otherwise null).
  - Emits outbox event so `NexPulse` stays in 0-piaster sync.
  - Blocks adding/voiding items on `partially_paid`/`completed`/`refunded` orders.
  - On subsequent payment settling the remaining balance on a `partially_paid` order, posts ONLY the settlement entry (`Dr cash/card/wallet / Cr 1140 customer_receivable`) without double-posting revenue or double-deducting inventory!
  - Adds zero-DDL `payment_pending_review` handling when an electronic payment payload flags `pending_confirmation: true`: keeps `orders.status = 'on_hold'` (valid DDL CHECK value), records pending tender with `settlement_status = 'pending'`, stores `order_payment_review:<orderId>` in `settings`, returns `payment_review_status: 'payment_pending_review'`, and blocks item add/void while active.

### 2.4 Hybrid NexPilot Dry-Run Actor Resolution & Fallback Precision (Goldfish-Hardened)
- **Zero `actorType: 'system'` in Dry-Run Previews:** `createDryRunProposal`, `nexpilot.proposal.create`, and `mcp-server.ts:createScopedProposalRecord` NEVER pass `actorType: 'system'`. Instead they execute previews as `actorType: 'user'` using `actorId = subjectUserId ?? issuedByUserId ?? input.actorId` (strictly enforcing the human user's RBAC), falling back to `user_owner_default` as `actorType: 'user'` ONLY for legacy `static`/`local_stdio` MCP tokens or legacy internal calls without `actorId` (while all Web Shell HTTP routes and per-user MCP tokens always provide an explicit authenticated `actorId`). `PROPOSAL_FORBIDDEN_ACTIONS` (`pos.shift.closeBlind`, `pos.shift.closeWithExceptions`, plus existing forbidden actions) are enforced identically in BOTH `proposal-gate.ts` and `mcp-server.ts`.
- **Cross-Engine Fallback & Online Check:** Automatic cross-engine fallback triggers ONLY on `PROVIDER_CLI_PROTOCOL_ERROR` (help banner / CLI failure), `engine_id === 'auto'`, or opt-in `allow_fallback: true` (preserving explicit `engine_id: 'opencode'` offline banner `offline_engine: true` in `P11-T05`). Online connectivity probes apply strictly to remote cloud/HTTP providers (`direct_api`) and NEVER block `ollama` or injected test adapters.
- **Reuse Shared License Provider:** `core.license.status` reads the existing `getSharedActionLicenseProvider()` from `action-entitlement-guard.ts` when no custom paths are passed (zero duplicate singletons).
- **Offline Test Safety for `syncEngine.start()`:** `server.ts` starts `syncEngine` on a non-immediate interval (`15_000ms`) and skips auto-polling when `VITEST === 'true'` unless explicitly requested via option so offline test suites (`P11-T08`) never trigger outbound DNS/HTTPS probes.

### 2.5 Preserved Invariants & Regression Guards
- **Zero `nexcore.plugin.*` literals in `apps/web-shell/src/server.ts`** (`P11-T02`).
- **`proposal-gate.ts` preserves `if (!pinData.authenticated) {`** (`scripts/mutation-check.mjs`).
- **`settings_panel` slot retains `'السحابي'`** (`P11-T03`).
- **`Layout.tsx` retains `w-[52px]` and `data-rail-position="left"`** (`P11-T09`).
- **`PilotPage.tsx` retains `'ربط المساعدين ومراجعة المقترحات'`** (`P11-T09`).
- **`cli.ts --list` === `lint:parity`:** Register `nexpilot.proposal.propose` via `defineAction` in `packages/plugin-harness/src/proposal-gate.ts` (delegating to `nexpilot.proposal.create`), remove the hardcoded seed in `scripts/lint-agent-parity.mjs`, and deduplicate `proposalTools` in `mcp-server.ts` so every count matches 100%.
