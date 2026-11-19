# ADR-013: Idempotent Cloud Sync Outbox Protocol & Exact-Piaster Owner Mobile PWA

- **Status:** Accepted (Final)
- **Date:** 2026-11-20
- **Scope:** `packages/sync-engine/**`, `apps/owner-pwa/**`
- **Related:** `ADR-002`, `ADR-003`, `ADR-005`, `ADR-012`

## Context
Phase 6 introduces branch-to-cloud telemetry and an Owner Mobile PWA (`@nexcore/owner-pwa`) while maintaining 100% offline-first operation per ADR-002 and strict accounting decoupling per ADR-003. Local POS & Accounting tables (`modules/pos`, `modules/accounting`, `apps/desktop`) already record financial truth in the single-writer local SQLite database. Cloud sync and mobile dashboards must operate cleanly without modifying prior tested POS/Accounting/Desktop modules, without external cloud SDK dependencies during offline CI gates, and with mathematical guarantees of zero duplicate cloud records and exact-piaster parity across outages and partial retries.

## Decisions
1. **Non-Invasive Outbox Capture & `sync_outbox` Lifecycle:**
   - `captureBranchOperationsToSyncOutbox` reads committed local branch state (`shifts`, `orders` excluding `'open'`/`'on_hold'`, `order_payments`, `shift_deposits`, `shift_events`, `tip_payouts`, `courier_settlements`, `expenses`, `journal_entries` + `journal_lines`) and inserts JSON payloads into `sync_outbox` via `INSERT OR IGNORE` keyed by deterministic `idempotency_key`s (`sync:<entity>:<id>:<state>`). Re-capturing unchanged state inserts zero new outbox rows.
   - `CloudSyncEngine` reads only `status IN ('pending', 'failed')` ordered chronologically (`ORDER BY created_at ASC, rowid ASC`). Rows with `status = 'synced'` are strictly never re-selected or re-uploaded.
   - Successful delivery (`'applied'` or `'duplicate_noop'`) transitions the row to `status = 'synced'` with `synced_at` and clears `error`. Any transport/remote failure transitions the row to `status = 'failed'` with a non-empty `error` string and never deletes `pending` or `failed` rows.

2. **Swappable `CloudSyncTransport` Interface & Commit-After-Ack-Drop Idempotency:**
   - `CloudSyncTransport` abstracts delivery (`pushRecord(record): Promise<CloudPushResult>`) into two interchangeable adapters:
     - `InMemoryCloudSyncTransport`: deterministic offline sink backed by a `Map<string, StoredCloudSyncRecord>` keyed by `idempotency_key`, supporting failure injection (`setOffline`, `failOnceForKey`, `failAlwaysForKey`, and `dropAckAfterPersistOnce` simulating crash/disconnect after cloud commit).
     - `SupabaseHttpCloudSyncTransport`: production PostgreSQL/PostgREST HTTP adapter using `?on_conflict=idempotency_key` and `Prefer: resolution=ignore-duplicates,return=representation` with built-in `fetch` (zero external SDK packages in `pnpm-lock.yaml`).
   - Any duplicate delivery of an already-committed `idempotency_key` returns `outcome: 'duplicate_noop'` and stores zero duplicate records.

3. **Pure Read-Only Owner Mobile PWA & Exact-Piaster Parity Check:**
   - `apps/owner-pwa` (`@nexcore/owner-pwa`) is strictly a read-only aggregation shell with zero new domain/business logic. All Owner KPIs (`OwnerBranchSummary`) are computed directly from deduplicated `StoredCloudSyncRecord` snapshots (`computeCloudOwnerBranchSummary`) using pure integer piaster math and the exact §3 item 4 shift formulas (`formatPiastersAsEgp` converts via integer division without floating-point math).
   - `verifyOwnerDashboardParity` compares all 27 numeric KPIs (`completed_orders_count`, `order_vat_piasters`, `net_collected_piasters`, `expected_*_total_piasters`, `gl_vat_output_net_piasters`, `gl_net_vat_payable_piasters`, etc.) against `computeLocalOwnerBranchSummary(db, branchId)` and fails on any variance >= 1 piaster.
   - Static offline PWA assets (`public/index.html`, `public/manifest.webmanifest`, `public/sw.js`) use standalone RTL Arabic UI without external CDN links.

## Consequences
- POS cashiers remain completely insulated from WAN connectivity outages (`sync_outbox` queues reliably as `pending`/`failed` and catches up idempotently on reconnect with zero duplicate cloud rows).
- Existing Phase 0–5 modules (`modules/**`, `apps/desktop/**`, `packages/database/**`, `packages/core/**`) remain unmodified.
- Owner financial visibility matches branch POS & Accounting ledgers to the exact single piaster (`0` discrepancy).
