# ADR-014: Windows Electron Desktop Packaging & Dual-Transport ESC/POS Thermal Printing

- **Status:** Proposed (Approved by Founder — Scheduled for Final Sprint)
- **Date:** 2026-11-22
- **Scope:** `apps/desktop/**`, `apps/web-shell/**`, `apps/owner-pwa/**`
- **Related:** `ADR-001`, `ADR-002`, `ADR-012`, `ADR-013`

## Context
Cashiers on Windows 10/11 store terminals require a genuine double-click desktop application (`NexCore ERP`) that boots cleanly without terminal windows, manual CLI commands, or browser address bars, while preserving sub-second Node-only verification gates (`pnpm verify`), `node:sqlite` WAL zero-native-ABI guarantees (`ADR-001`), and idempotent thermal receipt printing (`ADR-012`). In addition, owners need zero-friction LAN mobile access to `NexPulse` on the branch Wi-Fi alongside standalone cloud PWA deployment.

## Decisions
1. **Electron Main Process + Embedded Local Server Lifecycle (`apps/desktop`):**
   - Package the compiled `apps/web-shell` production React UI (`dist/public/`) and the local `NexCore` branch server (`SQLite WAL` + HTTP API + `BranchLanHub` + `ThermalPrintWorker`) inside a real Windows `Electron` runtime launched via double-click.
   - Electron's main process either runs `node:sqlite` natively on an Electron release shipping Node `>= 22.14` / `24` or supervises an isolated local Node runtime child process with deterministic graceful shutdown (`app.on('before-quit')`) and port collision handling.
   - Configure `electron-builder` targets for Windows (`nsis` installer + `portable` `.exe` executable) with desktop/Start Menu shortcuts and application icon assets stored locally in the repository (zero CDN dependencies).

2. **Zero-GUI Node-Only Test Isolation (`pnpm verify` Gate Preservation):**
   - Preserve structural dependency injection (`IpcMainLike`, `ContextBridgeLike`, `BrowserWindowLike`, `PrintTransport`) in `apps/desktop/src/electron/**` and desktop lifecycle helpers so 100% of unit and integration tests run deterministically in pure Node (`vitest`) with zero Chromium or Electron GUI spawns during CI/acceptance checks.

3. **Dual-Transport ESC/POS Thermal Printer Driver (`80mm` / `58mm`):**
   - Extend `ThermalPrintWorker` (`apps/desktop/src/print-worker.ts`) and `apps/web-shell` print integration with two production `PrintTransport` adapters implementing `ESC/POS` (`80mm` 48-col and `58mm` 32-col profiles):
     - **Network TCP (`Port 9100`):** Hardened raw TCP socket transport (`TcpThermalPrintTransport`) with configurable host/port, connection/write timeouts, exponential retry on transient errors, and crash-safe idempotent deduplication via `print_jobs.printing_started_at`.
     - **USB / Windows Print Spooler Fallback:** Local raw-bytes dispatch targeting the configured Windows printer queue name so USB thermal printers attached to Windows 10/11 cashier PCs print natively without third-party cloud print agents.
   - Preserve `InMemoryPrintTransport` for deterministic offline test suites and UI preview fallback.

4. **Co-Hosted `NexPulse` Mobile Owner PWA (`/pulse`):**
   - Mount `apps/owner-pwa` assets (including local `192x192` and `512x512` icons and `manifest.webmanifest`) and live read/proposal-approval API routes under `/pulse` on the same local `apps/web-shell` branch server so owners inspect multi-branch KPIs, stock matrices, and approve/reject `NexPilot` proposals directly from mobile phones on branch Wi-Fi without opening an extra port.
   - Keep `apps/owner-pwa` independently deployable against isolated per-vendor `Supabase` instances for remote WAN monitoring (`ADR-013`).

## Consequences
- Non-technical cashiers launch the full 12-screen ERP + local branch server + thermal printer pipeline with a single Windows desktop double-click.
- Receipt printing prevents duplicate cuts across power cuts and supports both Ethernet (`TCP 9100`) and USB Windows thermal printers (`80mm` / `58mm`).
- Owners get instant mobile access at `/pulse` inside the branch and full remote access via `Supabase` outside the branch, with zero impact on Node-only CI verification speed.
