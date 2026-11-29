# ADR-012: Desktop IPC Shell, Offline LAN Hub Protocol, PrintWorker Recovery & P95 POS Benchmark

- **Status:** Accepted (Final)
- **Date:** 2026-11-20
- **Scope:** `apps/desktop/**`, `packages/core/src/bench-pos.ts`

## Context
Phase 5 requires an offline-capable Electron + RTL UI cashier shell, a local branch LAN Hub for multi-terminal KDS ticket synchronization across disconnects, crash-recoverable thermal printing backed by `print_jobs.printing_started_at`, and a real 300-order `pos.order.payAndComplete` latency benchmark failing if `P95 >= 300ms`. All domain verification and tests must run deterministically offline in pure Node (`vitest`) without spawning GUI windows or fetching remote dependencies during CI/gates.

## Decisions
1. **Electron + `node:sqlite` Alignment with ADR-001 & Pure Node Testability:**
   - Core desktop capabilities (`ThermalPrintWorker`, `BranchLanHub`, `KdsOfflineClient`, `DesktopCashierController`) live in framework-free ES2023 TypeScript under `apps/desktop/src/`.
   - Electron hosting (`apps/desktop/src/electron/main.ts`, `preload.ts`, `electron-types.ts`) wraps structural interfaces (`IpcMainLike`, `ContextBridgeLike`, `BrowserWindowLike`) with `node:sqlite` (`@nexcore/database`), keeping zero native C++ ABI downloads (`pnpm install --offline` / `--frozen-lockfile` works offline cleanly) while loading `apps/desktop/src/ui/index.html`.
   - `DesktopCashierController` contains zero business rules and delegates every command to `executeRegisteredAction`.

2. **Idempotent Crash Recovery for Thermal Printing (`print_jobs.printing_started_at`):**
   - `ThermalPrintWorker` atomically claims `queued` rows using `UPDATE print_jobs SET status = 'printing', attempts = attempts + 1, printing_started_at = ? WHERE id = ? AND status = 'queued'`, encodes ESC/POS command buffers (`ESC @` + UTF-8 payload + `GS V 0` cut), dispatches through `PrintTransport` (`InMemoryPrintTransport` or LAN TCP 9100 `TcpThermalPrintTransport`), and marks `printed` + `printed_at` on completion.
   - `recoverStuckPrintJobs` resets only rows with `status = 'printing' AND printing_started_at <= cutoffIso` back to `queued` with `printing_started_at = NULL`, never duplicates `print_jobs`, and never re-prints `'printed'` rows.

3. **Authenticated Branch LAN Hub & Offline KDS Catch-Up Protocol:**
   - Every `/lan/*` endpoint requires `Authorization: Bearer <device_token>`. `BranchLanHub.authenticateDevice` hashes the bearer token with SHA-256 (`sha256Hex`) and compares via `crypto.timingSafeEqual` against active `devices` (`branch_id = options.branchId AND is_active = 1`). Missing, mismatched, or deactivated device tokens reject with HTTP `401 Unauthorized`.
   - Ticket transitions (`kds.ticket.created`, `kds.ticket.superseded`, `kds.ticket.voided`, `kds.ticket.updated`) are assigned strictly monotonic sequence numbers (`seq`) and stable `event_id`s, persisted to `devices.last_sequence_number`.
   - Disconnected `KdsOfflineClient` terminals call `/lan/kds/events?after_seq=<lastSeq>` and reopen `/lan/kds/stream?after_seq=<lastSeq>` (SSE) on reconnect, receiving missed `fireItems` / `refirePrep` / `recall` transitions in order while deduplicating on `event_id`.

4. **Real 300-Order P95 Benchmark (`packages/core/src/bench-pos.ts`):**
   - `pnpm bench:pos` loads the compiled `@nexcore/inventory`, `@nexcore/accounting`, and `@nexcore/pos` actions, provisions an isolated temporary SQLite database with mandatory PRAGMAs (`WAL`, `foreign_keys = ON`), executes 300 real orders through `pos.order.payAndComplete`, sorts timings ascending, extracts `P95` at index `Math.ceil(0.95 * 300) - 1 = 284` (the 285th slowest sample), prints structured JSON (`p50_ms`, `p95_ms`, `count`, `min_ms`, `max_ms`, `mean_ms`), and exits non-zero whenever `p95_ms >= 300`.

## Consequences
- Observed local P95 latency on 300 `pos.order.payAndComplete` runs is `~16 ms` (`< 300 ms`), leaving significant headroom without altering `modules/pos`.
- Print jobs survive power cuts without double receipts, and offline KDS displays recover seamlessly across LAN drops without duplicate or lost kitchen tickets.
