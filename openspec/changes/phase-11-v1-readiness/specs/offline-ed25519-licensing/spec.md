# Delta Specification: Offline Ed25519 + Machine ID Commercial Licensing

## Added / Modified Requirements

### Requirement: Deterministic Machine Fingerprint & Offline Ed25519 Signed Tokens
- `@nexcore/plugin-harness` SHALL compute a deterministic machine fingerprint (`NC-XXXX-XXXX-XXXX-XXXX`) from host identity via SHA-256 without network calls.
- Offline license keys (`NEXCORE-LIC-V1.<base64urlPayload>.<base64urlSignature>`) SHALL be signed and verified using `Ed25519` (`node:crypto`), binding `machine_id`, `licensed_plugins` (or `'*'`), `issued_at`, and optional `expires_at` (`null` for perpetual licenses).
- Tampered signatures or mismatched `machine_id` SHALL be rejected deterministically (`INVALID_LICENSE_SIGNATURE` / `LICENSE_MACHINE_MISMATCH`).
- When NO license file (`<NEXCORE_HOME>/license.key`) or `NEXCORE_LICENSE_KEY` env is configured (and `requireLicense` is not forced), `OfflineEd25519LicenseProvider` SHALL evaluate as `unconfigured` (permissive), preserving full backwards compatibility with `Developer PIN`-only deployments and Phase 0–10 signed tests.

### Requirement: 7-Day Grace Period, Core Financial Preservation & `403` Enforcement
- Expiring licenses past `expires_at` SHALL enter a **7-day grace period** (`in_grace`, surfacing a non-blocking owner warning banner) during which plugins remain usable.
- Once the 7-day grace period elapses (`expired`, or on `invalid`/`machine_mismatch` when a license is configured/required), ONLY plugins marked `billing_tier: 'commercial'` SHALL be locked across `action-entitlement-guard.ts`, `PluginRouteRegistry`, and `CompositePluginEntitlementProvider` (`403 LICENSE_EXPIRED` / `INVALID_LICENSE_SIGNATURE` / `LICENSE_MACHINE_MISMATCH` on Web Shell HTTP & `-32003` on MCP).
- Disabling an already-enabled plugin SHALL always remain permitted, and `nexcore.plugin.nexbooks` (`billing_tier: 'core_free'`), historical financial reports, audit logs, and encrypted backups SHALL remain 100% accessible.
- `OfflineEd25519LicenseProvider` SHALL compose cleanly with `LocalDeveloperPinProvider` on the `pluginEntitlement` seam (`CompositePluginEntitlementProvider`).

#### Scenario: Expired license after 7-day grace locks commercial plugins while preserving NexBooks and backups
- **WHEN** a configured expiring license is 8 days past `expires_at`
- **THEN** commercial plugin actions/routes/enables (e.g. `nexcash`, `nexstock`, `nexcrm`) SHALL fail with HTTP `403 LICENSE_EXPIRED` (MCP `-32003`), whereas `nexcore.plugin.nexbooks` and `core.backup.*` remain fully accessible
