# ADR-023: Phase 12 — Surgical Field-Audit Hardening, Real Operations (`Print`/`Backup`/`Sync`/`License`) & Per-User Hybrid `NexPilot` (Zero DDL Changes)

- **Status:** Accepted & Signed (`phase-12-accepted` — `605bfdf`)
- **Date:** 2026-12-06
- **Scope:** `packages/core/src/**`, `modules/{accounting,inventory,pos}/src/**`, `packages/sync-engine/src/**`, `packages/plugin-harness/src/**`, `packages/nexpilot/src/**`, `packages/ui/src/i18n.ts`, `apps/web-shell/{src,client/src}/**`, `THIRD_PARTY_NOTICES.md`, `scripts/lint-agent-parity.mjs`
- **Related:** [OWNER_VISION.md](../../../OWNER_VISION.md) · [ADR-014](./ADR-014-desktop-electron-and-thermal-printer.md) · [ADR-015](./ADR-015-nexpilot-agent-harness-mcp-and-skills.md) · [ADR-017](./ADR-017-erpnext-inspired-erp-core-expansion.md) · [ADR-022](./ADR-022-v1-readiness-decoupling-licensing-chat-hardware.md)

---

## Context

Following `phase-11-accepted` (`05a0c8e`), a systematic field audit against `ERPNext`, `Twenty CRM`, and production POS/accounting failure modes uncovered real operational and security gaps across reporting parity, blind-shift anti-theft controls, partial payments, KDS preparation, CRM scaling beyond 500 records, idle background hardware/backup workers, and `NexPilot` multi-user governance.

Before expanding schemas in Phase 13 (`Wave 13A`) or packaging the Windows `.exe` installer in Phase 14, **Phase 12** resolves every confirmed defect while preserving the sealed **61 SQLite tables**, **16 triggers**, **35 GL accounts**, **7 roles**, **66 permissions**, and `phase-0-accepted..phase-11-accepted` tags with **zero DDL changes**.

---

## Decisions

### 1. Financial, Stock Parity & Anti-Theft Shift Hardening (Zero DDL)
- **Unified Parity Calculations:** Extracted shared `computeLowStockSummary()` and `computeStockVsGlParity()` into `modules/inventory/src/stock-parity.ts` reused across `NexStock`, `NexReports`, and `NexPulse`. Separated `cloud_sync_parity` from `stock_gl_parity` in `pulse.owner.summary`.
- **VAT & Closing Controls:** Linked `NexReports` `posRegister` VAT directly to GL `acc_2020`, exposed untruncated discount/service charges, added `year`/`month` defaults and strict date-range non-overlap to `accounting.reports.vat`, added `exclude_closing` opt-in to `accounting.reports.balances`, and blocked manual JEs targeting control accounts (`1210`, `2010`, `1140`) without subledger provenance.
- **Anti-Theft Shift Controls:** Enforced strict JSON array & exact `sum(denominations) === counted_cash_piasters`, removed silent electronic tender fallback in `closeBlind`, required explicit `counted_cash_piasters` in `closeWithExceptions`, enforced separation of duties (`approver !== cashier` or Owner PIN + reason), added configurable store write-off caps (default 500 EGP) + attachment refs (`settings: shift_resolution_meta:<id>`) vs `1130` cashier receivable charge, blocked drawer deposits exceeding drawer cash, added configurable 5,000 EGP drawer cash alert, blocked duplicate open shifts per cashier, and masked expected/variance amounts during `dryRun`.
- **H2 Partial Payment & KDS:** Fixed initial partial payment GL/COGS/stock + `1140` receivable vs idempotent settlement without double-posting, stored pending payment review metadata zero-DDL via `orders.status = 'on_hold'` + `settings: order_payment_review:<id>`, defaulted `dine_in` KDS to `Auto-Fire` (editable strict toggle), ignored `prep_station = 'none'`, blocked recipe-less `recipe_item` orders, supported priced `raw_ingredient` sales, and emitted structured multi-station `prep_ticket` payloads.
- **Clean 100% `defineAction` Seed:** Rewrote `demo-seed.ts` to seed through registered actions (`inventory.stock.opening`, `inventory.recipe.set`, closed shift cycle) with `Stock-vs-GL Variance = 0`, 0 open shifts, and no plaintext PIN output in `cli-start.ts`.

### 2. SQL-Scale `NexCRM` & Complete Agent-Native MCP Parity
- Moved `crm.customer.list` search, `segment`/`filter` alias, and unified `branch_id` filtering into SQL before `LIMIT/OFFSET` so directories scale beyond 500 customers; added `crm.customer.update` and `tax_id` editing in `CustomersPage`.
- Attached explicit `inputSchema` export via `buildMcpToolList()`, eliminated static hardcoded parity allowlist seeds so `cli.ts --list` matches `lint-agent-parity.mjs` 1:1 (159 actions), fixed `excludeAllBranches`, and supported synthetic `mcp_token:static` / `mcp_token:local_stdio` printer scope resolution.

### 3. Production Workers (Thermal Printing, Daily Backups, Honest Sync & Prod Licensing)
- **Dual Thermal Printing:** Added CP1256/CP864 Arabic codepage encoding, multi-station hardware routing (`receipt`, `kitchen`, `bar`), and truthful `browser_preview` handling in `@nexcore/core`; started background print worker polling and KDS prep dispatch in `apps/web-shell/src/server.ts`.
- **Daily Backup Scheduler:** Moved `.backup-master.key` outside `backups/` into `<NEXCORE_HOME>/keys/` (with legacy read fallback) and added `DailyBackupScheduler` (`03:00` default, >24h startup catch-up, retention pruning, optional secondary USB folder warning, auto-verify).
- **Honest Offline Sync & Prod License:** Replaced optimistic offline transport in production runtime with `OfflineOnlyCloudSyncTransport` keeping outbox rows `pending`; enabled `requireLicense` automatically in production while preserving test-mode defaults.

### 4. Per-User Hybrid `NexPilot`, 6 Security Closures & Shared-Screen `Auto-Lock`
- **Owner-Only Default + 2 Independent Toggles:** Only `owner` is enabled by default; non-owner users require explicit `allow_cli_agent` and/or `allow_direct_api` toggles (`nexpilot_user_policy:<userId>`).
- **Hybrid Engine & Security:** Fixed `opencode run`, guarded CLI help banners (`PROVIDER_CLI_PROTOCOL_ERROR`), added AES-256-GCM Direct HTTP API (`<NEXCORE_HOME>/keys/nexpilot-api.enc.json`), 5-slot priority queue (`P0 Owner > Staff`, `429 QUEUE_FULL`), effective RBAC intersection `Perm(subject_user) ∩ Perm(ai_agent) ∩ ReadOnly`, banned `system`-actor previews & `closeBlind`/`closeWithExceptions` proposals, role-gated `avg_cost` masking, instant MCP token revocation on logout/`Auto-Lock`/deactivation (metadata in `mcp_token_meta:<id>`), zero `NEXCORE_DB` on `terminal` mode, per-user isolated sessions & `<=4KB` sanitized style memory inside `<user_style_preferences_data>`, and server-only persona prompt (clean-room MIT notes documented in [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md)).
- **Shared-Screen UX:** Added configurable idle `Auto-Lock` + top-bar instant lock button preserving open POS cart state behind PIN unlock modal, plus mandatory `0000` default PIN change in fresh/production mode.

---

## Consequences
- Zero SQLite schema migrations were added in Phase 12; temporary metadata keys (`mcp_token_meta:<id>`, `shift_resolution_meta:<id>`, `order_payment_review:<id>`) will promote to typed columns cleanly in Phase 13 (`Wave 13A` additive migration).
- All controls (backup schedule, USB path, write-off cap, drawer alert, Auto-Lock timeout, KDS Auto-Fire, printer codepage/stations, NexPilot user toggles) remain 100% editable in the UI without hard locks.
