# Phase 12 Delta Spec — Production Operations (Dual Thermal Printing, Configurable Daily Backup, Honest Sync & Licensing)

## Requirements

### Requirement: Live Background Thermal Print Worker, Dual Profiles & Arabic ESC/POS (`P12-02`)
- `apps/web-shell/src/server.ts` SHALL start a live `ThermalPrintWorker` loop (recovering stuck jobs and draining `queued` jobs cleanly on shutdown) and SHALL trigger print dispatch on both `pos.order.payAndComplete` and `pos.order.fireItems`.
- Branch printer configuration (`core.printer.getHardwareConfig` / `saveHardwareConfig`) SHALL support dual printer profiles (`receipt` + `kitchen` / `bar`) respecting `job.printer_name` and station routing while remaining backward-compatible with single-printer configs.
- `formatEscPosDocument` SHALL encode Arabic text using configurable ESC/POS codepage (`ESC t` `CP1256` / `CP864`) and render structured `prep_ticket` items/table/station cleanly (never raw JSON).
- When transport is `browser_preview`, the print worker SHALL NOT falsely mark hardware jobs as physically `printed`.

#### Scenario: Dine-in order routes receipt to cashier printer and prep ticket to kitchen/bar printer
- **WHEN** a branch configures separate `receipt` and `kitchen` printer profiles and completes a dine-in order
- **THEN** the receipt job SHALL dispatch to the `receipt` transport and the kitchen prep ticket SHALL format structured items and dispatch to the `kitchen` transport independently

### Requirement: Fully Configurable Daily Backup Scheduler & Master Key Separation (`P12-03`)
- `packages/core` SHALL provide a `DailyBackupScheduler` wired in `apps/web-shell/src/server.ts` with 100% user-editable Settings (`core.backup.getSchedule` / `saveSchedule`): `enabled`, daily `hour`/`minute` (default `03:00`), missed-run `catch_up_after_hours` (default `24h` on startup), retention policy (`7` daily / `4` weekly / `12` monthly), and optional `secondary_dir` (e.g. external USB drive).
- Scheduled runs SHALL automatically execute `verifyBackupDeep` and surface a stale-backup warning if > `catch_up_after_hours` elapsed since the last verified backup. If `secondary_dir` is disconnected/unavailable, the local encrypted backup SHALL still succeed and record a calm non-blocking warning.
- `.backup-master.key` SHALL be generated and stored outside the `backups/` directory (`<NEXCORE_HOME>/keys/.backup-master.key` with `0o600` permissions, retaining read fallback to legacy `<backupDir>/.backup-master.key` for previously created archives). `.gitignore` SHALL exclude `*.nxcbk`, `.backup-master.key`, `.env*`, `*.pem`, and `license.key`.

### Requirement: Honest Offline Cloud Sync (`P12-04`)
- In `offline_only` mode (when `NEXCORE_SUPABASE_URL` and `NEXCORE_SUPABASE_KEY` are unset), `createConfiguredCloudSyncTransport` SHALL return an `OfflineOnlyCloudSyncTransport` that leaves `sync_outbox` records honestly as `pending` (`local_only`) and NEVER marks them `synced` via `InMemoryCloudSyncTransport`.
- When valid `Supabase` credentials are configured, `apps/web-shell/src/server.ts` SHALL invoke `syncEngine.start()` on a non-immediate interval (skipping automatic polling under `VITEST === 'true'` unless explicitly enabled, preserving offline `P11-T08` tests) and `stop()` cleanly on shutdown.

### Requirement: Production License Activation & Status Alignment (`P12-05`)
- `apps/web-shell/src/server.ts` and `cli-start.ts` SHALL default `requireLicense` to `true` strictly in production (`NODE_ENV === 'production'` or `NEXCORE_REQUIRE_LICENSE === '1'`), keeping local dev/demo (`pnpm start`) and test (`VITEST`/`NODE_ENV=test`) flows unblocked unless explicitly enabled.
- `core.license.status` SHALL reuse the existing shared `getSharedActionLicenseProvider()` from `action-entitlement-guard.ts` (when no custom paths are supplied) so API and action license status reports agree identically without duplicate singletons.
