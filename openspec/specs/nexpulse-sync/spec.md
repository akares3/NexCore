# NexPulse Owner Mobile PWA & Cloud Sync Specification

## Purpose
Define offline-first outbox synchronization (`sync_outbox`), exact-piaster Owner Mobile dashboard parity (`NexPulse`), and full-field catalog sync digest integrity.

## Requirements

### Requirement: Idempotent Multi-Branch Cloud Sync & Stock Parity
`packages/sync-engine` (`CloudSyncEngine`, `stock-sync.ts`) SHALL record branch operational summaries and stock matrices with unique `idempotency_key` digests computed across all item and warehouse attributes (16-char SHA-256 prefix), preventing duplicate ingestion across outages and dropped ACKs while detecting and propagating every catalog edit/revert.

#### Scenario: Editing and reverting an item name triggers fresh sync
- **WHEN** an item's name or price changes and then reverts
- **THEN** `stock-sync.ts` SHALL generate distinct idempotency keys rather than colliding on stale entity IDs

#### Scenario: Owner summary matches local branch database to 0 piasters
- **WHEN** local branch operations sync to cloud summary projections
- **THEN** `verifyOwnerDashboardParity` and `verifyBranchStockMatrixParity` SHALL report zero piaster and zero unit discrepancy

### Requirement: Owner-Only Live `/pulse` PWA Hosting & Proposal Approval *(Signed — `phase-10-accepted`)*
When `nexcore.plugin.nexpulse` is enabled, the Web Shell server SHALL serve the `NexPulse` mobile PWA offline at `/pulse`, `/pulse/manifest.webmanifest`, `/pulse/sw.js` (`'nexcore-owner-pwa-v1'`), and real PNG icons (`192x192`, `512x512`) with zero external CDN dependencies and a bilingual `AR/EN` switch using safe DOM rendering (zero raw `innerHTML` string interpolation).
- `/api/pulse/summary`, `/api/pulse/proposals`, `/api/pulse/proposals/:id/approve`, and `/api/pulse/proposals/:id/reject` SHALL enforce strict **`owner`-only RBAC** (`403 RBAC_DENIED`), emit multi-branch `branches` snapshots + owner-wide pending `proposals`, require valid `Owner PIN` on proposal approvals, and return `403 PLUGIN_DISABLED` when `nexcore.plugin.nexpulse` is disabled.

### Requirement: Production Supabase Pack *(Planned — Phase 11)*
- **`Phase 11`:** Production `Supabase` env-only configuration (`NEXCORE_SUPABASE_URL` / `NEXCORE_SUPABASE_KEY` fail-fast) and `supabase/schema.sql` (`UNIQUE(idempotency_key)`).
