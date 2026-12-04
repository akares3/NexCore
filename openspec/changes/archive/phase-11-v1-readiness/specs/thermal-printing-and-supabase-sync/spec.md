# Delta Specification: Production Thermal Printing (`TCP 9100` / `USB Spooler`) & `Supabase` Cloud Sync

## Added / Modified Requirements

### Requirement: Dual-Transport ESC/POS Printing & Non-Blocking POS Queue
- `@nexcore/core` SHALL provide shared `EscPosFormatter` (`80mm` 48-col and `58mm` 32-col profiles, leading `[0x1b, 0x40]` `ESC @` init, cash drawer pulse `ESC p 0 25 250`, cutter `GS V 0`), `TcpThermalPrintTransport` (timeout + exponential retry), `WindowsSpoolerPrintTransport` (strict printer-name allowlist + `shell: false` execution + temp file cleanup), `InMemoryPrintTransport`, `ThermalPrintWorker`, and `recoverStuckPrintJobs`.
- `apps/desktop/src/print-worker.ts` SHALL re-export all shared printing symbols cleanly so Phase 5 desktop recovery tests keep 100% compatibility, and Web Shell print operations SHALL route through `core.printer.*` (`defineAction`) + `printTransport` seam without duplicating `print_jobs` worker logic.
- Printer disconnection or paper-out errors SHALL NOT abort POS order completion; print jobs SHALL remain queued in `print_jobs` for idempotent retry (`printing_started_at`, zero duplicate receipt cuts).
- Settings `PrintSettingsPanel` SHALL allow configuring transport mode (`tcp_9100` / `windows_spooler` / `browser_preview`), `80mm` / `58mm` paper width, cash-drawer toggle, failed queue retry, and a **Test Print** action (`core.printer.testPrint`).

### Requirement: Env-Only `Supabase` Cloud Sync Pack & Offline-Safe Status Card
- `@nexcore/sync-engine` SHALL implement `resolveSupabaseEnvConfig()` reading `NEXCORE_SUPABASE_URL` and `NEXCORE_SUPABASE_KEY` strictly from server environment variables: returning `{ configured: false, mode: 'offline_only' }` when both are absent, and failing fast when partially or invalidly configured.
- `supabase/schema.sql` SHALL define the idempotent PostgreSQL sync ledger (`UNIQUE(idempotency_key)`), owner KPI projection view, and RLS policies.
- `pulse.sync.status` and `pulse.sync.triggerNow` SHALL wire through `cloudSyncTransport` seam and NEVER expose `NEXCORE_SUPABASE_KEY` to clients or SQLite `settings`.

#### Scenario: POS sale succeeds when thermal printer is offline and syncs silently offline without Supabase env
- **WHEN** `NEXCORE_SUPABASE_URL` is unset and the configured TCP thermal printer is unreachable during checkout
- **THEN** POS checkout SHALL complete atomically, `print_jobs` SHALL retain the job for idempotent retry, and `CloudSyncEngine` SHALL stay cleanly in `offline_only` mode without runtime errors
