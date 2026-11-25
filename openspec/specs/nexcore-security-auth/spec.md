# NexCore Security, Session Auth & Database Kernel Specification

## Purpose
Define the verified security, authentication, RBAC, auditability, `Developer PIN Gate`, and database protection guarantees implemented in `packages/database`, `packages/core`, `packages/plugin-harness`, and `apps/web-shell` as of `phase-9-accepted`.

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

### Requirement: AES-256-GCM Encrypted Offline Backups
The system SHALL produce AES-256-GCM encrypted SQLite backups (`salt + nonce`) with sanitized download headers.

#### Scenario: Backup verify & restore workflow *(Planned — Phase 10)*
- **WHEN** an Owner triggers backup verification or restore in Settings (`Phase 10`)
- **THEN** the system SHALL require Owner PIN verification and test restoring into an isolated temp database before replacing live state
