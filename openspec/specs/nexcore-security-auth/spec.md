# NexCore Security, Session Auth & Database Kernel Specification

## Purpose
Define the verified security, authentication, RBAC, auditability, `Developer PIN Gate`, cross-branch enforcement, and encrypted backup protection guarantees implemented across `packages/database`, `packages/core`, `packages/plugin-harness`, and `apps/web-shell` as of `phase-10-accepted`.

## Requirements

### Requirement: Protected 61-Table SQLite Kernel & 16 Triggers
The system SHALL preserve all 61 tables, 16 SQLite immutability/invariant triggers, 35 chart-of-accounts entries, 7 roles, and 66 RBAC permissions defined in `nexcore_master_plan_v2.5.md` (`WAL` mode, `PRAGMA foreign_keys = ON`).

#### Scenario: Prevent direct deletion or mutation of posted ledger or stock records
- **WHEN** any code attempts an `UPDATE` or `DELETE` on `journal_entries`, `journal_lines`, `stock_movements`, or a closed fiscal period
- **THEN** SQLite triggers SHALL reject the statement immediately at the database engine level

### Requirement: HttpOnly Session Authentication & Brute-Force Protection
The Web Shell server (`0.0.0.0` shop LAN) SHALL authenticate users via Argon2id PIN/password verification, issue opaque 32-byte `HttpOnly; SameSite=Lax; Path=/` session cookies (`12h` TTL), enforce 5/10/15 progressive account lockouts plus per-IP quick-PIN rate limiting (`429`), and reject unauthenticated requests to protected `/api/*` endpoints with `401`.

#### Scenario: Unauthenticated request to API endpoint
- **WHEN** a client requests `/api/bootstrap`, `/api/orders`, `/api/shifts`, `/api/accounting/overview`, or `/api/action` without a valid session cookie
- **THEN** the server SHALL respond with HTTP `401 Unauthorized`

#### Scenario: System database reset requires Owner PIN and invalidates sessions
- **WHEN** a user invokes `POST /api/system/reset`
- **THEN** the system SHALL require role `owner`, re-verify the owner's Argon2id PIN in the request payload, wipe all active sessions, clear the session cookie, and NEVER auto-login after reset

### Requirement: Zero Spoofable Actor or Override Approver Attribution
All server mutations SHALL bind `actorId` exclusively to the authenticated session user (ignoring any client-supplied `actor_id` or fallback defaults), and Manager/Owner PIN overrides on `POST /api/action` SHALL verify an active `owner`/`manager` approver matching any payload `approved_by*` field.

#### Scenario: Cashier attempts self-override or forged owner attribution
- **WHEN** a cashier submits `POST /api/action` with their own `override_by_user_id` or a mismatched/unverified `approved_by_user_id`
- **THEN** the server SHALL reject the request with HTTP `403` (`OVERRIDE_ROLE_FORBIDDEN`, `APPROVER_MISMATCH`, or `MANAGER_PIN_REQUIRED`)

### Requirement: Upgradeable Commercial `Developer PIN Gate` & MCP Token Isolation *(Signed — `phase-9-accepted`)*
All plugin entitlement transitions (`toggle`, `preset`, `install`, `uninstall`, `restore`, `creator/build`, and `fnb`/`hybrid` branch setup escalation when `nexkitchen` is disabled) SHALL enforce fail-closed verification via `PluginEntitlementProvider` (`LocalDeveloperPinProvider` using Argon2id stored outside SQLite with independent `5/10/15` lockout, returning `403 DEVELOPER_PIN_REQUIRED` without exposing hashes). Direct `core.plugin.toggle` and `core.module.toggle` execution via `/api/action`, `ProposalGate`, and MCP proposal endpoints SHALL be strictly blocked (`403 DEVELOPER_PIN_REQUIRED`). `core.mcpToken.{issue,list,revoke}` and `/api/nexpilot/agents/*` SHALL enforce strict role and branch scoping so branch managers cannot forge `issued_by_user_id`, mint `all_branches` tokens, or view/revoke/disconnect owner or cross-branch tokens and connections.

### Requirement: AES-256-GCM Encrypted Offline Backups, Deep Verification & Atomic Restore *(Signed — `phase-10-accepted`)*
The system SHALL produce AES-256-GCM encrypted SQLite backups (`salt + nonce`) with sanitized download headers, isolated deep verification (`verifyBackupDeep` + `core.backup.verify` + `POST /api/backups/verify` with tamper/checksum/integrity checks and manager branch isolation), and atomic live Restore (`POST /api/backups/restore`) strictly guarded by `owner` role, mandatory `Owner PIN`, `409 OPEN_SHIFT_BLOCKS_RESTORE` open-shift refusal, automatic `pre_migration` live safety backup, same-volume atomic DB file swap (`fs.renameSync`), and immediate full session invalidation (`sessionStore.clearAll()` -> `401`).

#### Scenario: Restore validates integrity, rejects open shifts, backs up live DB, swaps atomically, and wipes sessions
- **WHEN** an Owner triggers `POST /api/backups/restore`
- **THEN** the server SHALL abort (`409`) if any branch has an `open` shift, require `Owner PIN` (`403`), deep-verify decryption and `PRAGMA integrity_check === 'ok'` in an isolated temp DB (`422` on tamper), capture an automatic `pre_migration` safety backup first, swap cleanly via same-volume `fs.renameSync`, and invalidate every active HTTP session immediately

### Requirement: Action & Proposal Cross-Branch Containment *(Signed — `phase-10-accepted`, hardened `phase-11-accepted`)*
`POST /api/action` (`collectTargetBranchesFromPayload`), `core.audit.list`, `core.backup.verify`, `accounting.ledgerPreview`, `core.printer.*` (`getHardwareConfig`, `saveHardwareConfig`, `testPrint`, `queueList`, `retryFailed`), and `mcp-server.ts` (`assertBranchScope`) SHALL inspect both top-level and nested `payload` target IDs (`branch_id`, `warehouse_id`, `backup_id`, `transfer_id`, `order_id`, `job_id`, etc.) and reject any cross-branch read, preview, or retry attempt by a non-owner or branch-scoped MCP token with `403 CROSS_BRANCH` / `CROSS_BRANCH_DENIED` / `-32003 BRANCH_SCOPE_DENIED`.

### Requirement: Offline Commercial Licensing (`Ed25519 + Machine ID`) & Non-Test Path Containment *(Signed — `phase-11-accepted` — `ADR-022`)*
- `OfflineEd25519LicenseProvider` and `CompositePluginEntitlementProvider` (`packages/plugin-harness/src/offline-license.ts`) SHALL verify `NEXCORE-LIC-V1.<payload>.<sig>` tokens against a deterministic machine fingerprint (`NC-XXXX-XXXX-XXXX-XXXX`) 100% offline, supporting `unconfigured` permissive mode, perpetual (`expires_at: null`), expiring, and a **7-day grace period** (`in_grace` warning banner) before locking ONLY `billing_tier: 'commercial'` plugins (`403 LICENSE_EXPIRED` HTTP / `-32003` MCP) while keeping `core_free` (`nexcore.plugin.nexbooks`), plugin deactivation, historical accounting data, and encrypted backups permanently accessible.
- `core.license.activate` and `POST /api/license/activate` SHALL require role `owner` (`403 FORBIDDEN` for non-owners). External `nexcore_home`, `license_file_path`, and `machine_id_seed` overrides on `/api/action` and MCP (`POST /mcp` and legacy `POST /tools/call`) SHALL be blocked with `403` / `-32003 LICENSE_OVERRIDE_FORBIDDEN`. Outside test mode (`VITEST`/`NODE_ENV=test` unset), `server.ts`, `CustomReportStore`, and `offline-license.ts` SHALL confine license and report storage strictly to `NEXCORE_HOME` (`~/.nexcore`).

### Requirement: Production Workers, Master-Key Vault, `Auto-Lock` & Default PIN Enforcement *(Signed — `phase-12-accepted` — `ADR-023`)*
- **Daily Backup Scheduler & Vaulted Master Key:** `DailyBackupScheduler` executes configurable daily encrypted backups (`enabled`, `hour`/`minute`, `catch_up_after_hours`, daily/weekly/monthly retention, optional secondary USB path with non-blocking warning, auto-`verifyBackupDeep`), storing `.backup-master.key` outside `backups/` under `<NEXCORE_HOME>/keys/`.
- **Production Licensing & Session Security:** `server.ts` and `cli-start.ts` enable `requireLicense: true` strictly in production (`NODE_ENV === 'production'` or `NEXCORE_REQUIRE_LICENSE === '1'`), NEVER print PINs to stdout, enforce configurable shared-screen `Auto-Lock` (default `5 min` + instant top-bar lock preserving POS cart state behind PIN modal while immediately revoking bound `mcp_tokens` alongside logout and user switch), and require replacing default `0000` PIN in `fresh`/production mode.
- **Hub `/mcp` Endpoint & `mcp http-bridge`:** Web Shell exposes session-verified `POST /mcp` rejecting revoked/locked/logged-out/disabled-policy tokens with HTTP `401`, and `packages/core` provides `mcp http-bridge` (`NEXCORE_DB`-free terminal proxy).

### Requirement: Post-Phase-12 Runtime Hardening — Active-DB Backup Allowlist, Live DB Swap Resilience, Explicit `BRANCH_NOT_FOUND` & Single-Lock `Auto-Lock` *(Hotfix above `phase-12-accepted`)*
- **Active-DB Sibling Backup Allowlist (`A-04`):** `backup-engine.ts` SHALL allow `backups`/`restores` directories adjacent to the active SQLite database file (including `.nexcore-demo/backups` from `cli-start.ts`) while keeping `PATH_FORBIDDEN` containment for all unapproved directories and blocking overwrite of the active database file.
- **Live DB Swap & Background Worker Resilience:** `DailyBackupScheduler` SHALL read the live database handle dynamically (`getDb: () => dbRef.current`), both `DailyBackupScheduler.tick()` and `printPollTimer` SHALL trap errors cleanly without crashing the server process across Reset/Restore swaps, and `performDatabaseReset` / `/api/backups/restore` SHALL recover cleanly on Windows file-lock errors (`EPERM`/`EBUSY`/`EACCES`) by reopening the prior database and returning HTTP `409` (`DB_RESET_LOCKED` / `DB_RESTORE_LOCKED`) with localized `AR/EN` error messages.
- **Explicit Non-Existent Branch Rejection (`A-03`):** Explicit `branch_id` (and `from_branch_id`, `to_branch_id`, `filters.branch_id`, `payload.branch_id`) values that do not exist in `branches` SHALL be rejected with `BRANCH_NOT_FOUND` (HTTP `404` / MCP `-32602`) across `defineAction`, Web Shell HTTP routes, and MCP instead of returning empty lists or silently falling back, while preserving `'all'` on `reports.*`, omitted-branch default fallback, and `403` branch-manager isolation.
- **No Double-Lock (`Auto-Lock` + `401`):** While `Auto-Lock` (`screenLocked === true`) is active in `App.tsx`, background HTTP `401` responses SHALL NOT log the user out to `LoginScreen`, and `screenLocked` SHALL always reset to `false` on logout, reset, non-locked `401`, unlock, and fresh `LoginScreen` sign-in (`reduceAuthLockEvent`).

### Requirement: Owner-First Delegatable Permissions & Phase 13 Cross-Branch Containment *(Signed — `phase-13-accepted` — `ADR-024`)*
- **Owner-First Delegatable Permissions (`user_delegated_permissions`):** Sensitive Phase 13 capabilities (`erp.document.cancel`, `erp.document.amend`, `erp.credit.sale`, `erp.payment.entry`, `erp.coa.manage`, `erp.fiscal.manage`, `erp.period.reopen`) SHALL default strictly to active `owner` accounts (`403 OWNER_OR_DELEGATION_REQUIRED` for un-delegated users) AND SHALL always require the caller's underlying domain `permissionCode` (no cross-domain escalation). Only an active `owner` SHALL grant or revoke user delegations via `core.permission.grant` / `core.permission.revoke` / `core.permission.listDelegated` (`ai_agent` strictly blocked from write delegations).
- **Phase 13 Cross-Branch & Entitlement Containment:** `packages/core/src/branch-resolver.ts` (`resolveBranchIdFromPayload`), `apps/web-shell/src/server.ts` (`collectTargetBranchesFromPayload`), and `packages/core/src/mcp-server.ts` (`assertBranchScope`) SHALL resolve owning `branch_id` across `expense_id`, `journal_voucher_id`, `payment_entry_id`, `period_closing_voucher_id`, `period_id`, `stock_count_id`, and SQL `stock_transfers` so both cross-branch isolation (`403 CROSS_BRANCH`) and `403 PLUGIN_DISABLED` apply identically across Web Shell, CLI, and MCP.
