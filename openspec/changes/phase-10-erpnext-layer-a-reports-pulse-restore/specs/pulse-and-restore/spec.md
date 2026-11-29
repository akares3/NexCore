# NexPulse Live `/pulse` Owner PWA & Encrypted Backup Verify & Restore Specification

## Purpose
Define Owner-only local hosting of the `NexPulse` mobile PWA at `/pulse` (with offline icons and PIN-gated `NexPilot` proposal approval) and safe atomic Encrypted Backup Verification and Restore in Kernel Settings.

## Requirements

### Requirement: Owner-Only Live Hosting of `NexPulse` at `/pulse`
When `nexcore.plugin.nexpulse` is enabled, the Web Shell server SHALL serve the `NexPulse` mobile PWA offline at `/pulse` along with `/pulse/manifest.webmanifest`, `/pulse/sw.js`, and real bundled offline PNG icons (`/pulse/icons/icon-192.png`, `/pulse/icons/icon-512.png`).

#### Scenario: Non-owner attempts to access `/pulse` data or proposals
- **WHEN** an authenticated `manager`, `accountant`, or `cashier` requests `GET /api/pulse/summary` or `POST /api/pulse/proposals/:id/approve`
- **THEN** the server SHALL respond with HTTP `403 RBAC_DENIED` (`OWNER_ONLY_PULSE`)

#### Scenario: Owner inspects multi-branch parity and approves a `NexPilot` proposal from `/pulse`
- **WHEN** an authenticated `owner` opens `/pulse` and approves a pending `NexPilot` proposal with their valid `owner_pin`
- **THEN** `/api/pulse/summary` SHALL show `0`-piaster parity across active branches AND the proposal SHALL execute under the owner's audited actor identity (never `ai_agent`), rejecting missing or wrong `owner_pin` with `403 OWNER_PIN_REQUIRED`

#### Scenario: `NexPulse` plugin is disabled
- **WHEN** `nexcore.plugin.nexpulse` is disabled via `Developer PIN`
- **THEN** `/pulse` and `/api/pulse/*` SHALL respond with HTTP `403 PLUGIN_DISABLED`

### Requirement: Isolated Encrypted Backup Verification (`POST /api/backups/verify`)
Authorized supervisors (`owner`, `accountant`, `manager` for their branch) SHALL be able to verify any encrypted backup in `backups_log`.

#### Scenario: Verifying a valid vs. tampered encrypted backup
- **WHEN** `POST /api/backups/verify` runs against a backup ID
- **THEN** the kernel SHALL verify file existence, SHA-256 checksum, non-plaintext header (`NXCBK01`), AES-256-GCM decryption into an isolated temporary SQLite database, `PRAGMA integrity_check === 'ok'`, and presence of core tables, cleaning up the temp file afterward; tampered or truncated backup files SHALL report `verified: false` without touching the live database

### Requirement: Safe Atomic Encrypted Backup Restore (`POST /api/backups/restore`)
Restoring an encrypted backup onto the live database SHALL be restricted strictly to `owner` with mandatory `owner_pin` re-verification and zero-data-loss safeguards.

#### Scenario: Restore attempted while a POS shift is open
- **WHEN** an `owner` submits `POST /api/backups/restore` with a valid `owner_pin` while any branch has a shift with `status = 'open'`
- **THEN** the server SHALL abort with HTTP `409 OPEN_SHIFT_BLOCKS_RESTORE` and leave the live database untouched

#### Scenario: Valid restore succeeds safely with automatic safety backup and session wipe
- **WHEN** an `owner` submits `POST /api/backups/restore` with valid `owner_pin` and zero open shifts
- **THEN** the server SHALL:
  1. Verify & decrypt the target backup in an isolated temporary SQLite database (`PRAGMA integrity_check === 'ok'`),
  2. Automatically create a `pre_migration` encrypted safety backup of the current live database,
  3. Atomically replace the live SQLite database and reopen `dbRef.current`,
  4. Immediately invalidate ALL active sessions and clear the caller's session cookie (`Set-Cookie` expired) so every user must re-authenticate against the restored database
