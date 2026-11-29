# ADR-002: Offline-First Local Server Topology

- **Status:** Accepted (Final)
- **Date:** 2026-11-15
- **Scope:** `packages/core`, `packages/database`, branch server deployment

## Context
F&B branches require continuous POS, KDS, and inventory operations even during internet outages or power interruptions. Multi-device conflicts on sequence numbers and financial ledgers must be avoided deterministically.

## Decision
Each branch runs a single authoritative **Local Server** (`branches.is_local_server = 1`, `devices.device_type = 'server'`) that owns the canonical SQLite database file (`WAL` mode) and issues monotonically increasing `last_sequence_number` values and `event_outbox` / `sync_outbox` records.

All operational commands flow through `defineAction` inside `BEGIN IMMEDIATE` SQLite transactions:
1. Validate input and enforce `idempotency_key` deduplication via `audit_logs.deduplicated_of_audit_id`.
2. Persist domain state, `audit_logs`, and `event_outbox` atomically in a single transaction.
3. Process outbox events asynchronously and recover stuck `processing` events via `recoverStuckOutboxEvents`.
4. Expose tools identically over CLI (`nexcore <action>`) and authenticated localhost HTTP MCP (`127.0.0.1`, Bearer token).

## Consequences
- Zero split-brain writes on the local branch database.
- Satellite POS/KDS terminals communicate with the Local Server over LAN (`device_token_hash` auth in Phase 5).
- Cloud synchronization runs asynchronously from `sync_outbox` without blocking checkout.
