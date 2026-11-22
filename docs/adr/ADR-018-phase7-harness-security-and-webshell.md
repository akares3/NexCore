# ADR-018: Phase 7 — Harness Security, Financial Parity, Everything-is-a-Plugin Runtime & Hardened Web Shell

- **Status:** Accepted (Phase 7 Baseline)
- **Date:** 2026-11-22
- **Scope:** `packages/plugin-harness/**`, `apps/web-shell/**`, `modules/inventory/**`, `modules/pos/**`, `scripts/lint-plugin-boundaries.mjs`
- **Related:** `ADR-001`, `ADR-002`, `ADR-003`, `ADR-007`, `ADR-008`, `ADR-009`, `ADR-013`, `docs/PROCESS.md`

## Context
Following `phase-6-accepted` (`a19740d`), Phase 7 consolidates and hardens the modular `Plugin Harness` (`packages/plugin-harness`), multi-branch inventory transfers, `NexCRM`, and the 12-screen React/Vite RTL `apps/web-shell` (including `Day-1 Blank Company` onboarding). Initial security and parity audits identified critical `P0` authentication/RBAC/isolation gaps and `P1` financial/stock-vs-GL discrepancies that must be resolved before cryptographic gate sign-off (`phase-7-accepted`).

In alignment with `AGENTS.md` and `docs/PROCESS.md`:
- `ERPNext` (`auth.py` session discipline and `Stock-vs-GL Parity` accounting invariants) serves strictly as a clean-room domain reference.
- `deepseek-harness` (MIT) informs the pure TypeScript Cordis-style `Everything-is-a-Plugin` runtime.
- `Claude-BugHunter` (MIT / CC-BY-4.0) defines the two-axis security/IDOR/RBAC verification checklist.
- `archify` (Apache-2.0 / MIT) informs the offline interactive HTML architecture diagrams.

## Decisions

### 1. Everything-is-a-Plugin Runtime (`deepseek-harness` Pattern) & Boundary Enforcement
- **Cordis-Style Reversible Runtime (`packages/plugin-harness/src/plugin-runtime.ts`):**
  - `NexCorePluginRuntime` implements scoped service injection (`ctx.provide` / `ctx.get`), topological dependency ordering via declared `inject` lists, typed hook pipelines (`emit`, `waterfall`, `bail`), and `ctx.effect()` reversible disposers that automatically unregister services, hooks, and UI slots on plugin unload or failure.
  - Explicit `CapabilitySeams` isolate plugin capabilities so read-only queries and state-mutating actions remain strictly bounded by registered seams rather than raw database handles.
- **Dependency-Safe Registry (`packages/plugin-harness/src/plugin-registry.ts`):**
  - Disabling an active plugin is blocked whenever another enabled plugin declares a dependency on it (reverse-dependency disable guard).
  - All plugin enable/disable transitions execute through audited `defineAction` paths rather than untracked state mutations.
- **Multiline SQL Boundary Guard (`packages/plugin-harness/src/boundary-guard.ts` & `scripts/lint-plugin-boundaries.mjs`):**
  - Extends static boundary scanning to normalize and strip SQL/JS comments and evaluate multiline SQL statements, rejecting any direct `INSERT`, `UPDATE`, `DELETE`, or `REPLACE` against protected Kernel tables (`journal_entries`, `journal_lines`, `accounts`, `stock_movements`, `audit_logs`, `users`, `roles`, `role_permissions`, `branch_tax_policies`).
  - Integrated into the verification pipeline (`scripts/lint-plugin-boundaries.mjs`) alongside `pnpm verify` and `scripts/lint-forbidden.sh`.
- **RBAC- and PIN-Gated Dry-Run Proposal Gate (`packages/plugin-harness/src/proposal-gate.ts`):**
  - `NexPilot` write proposals continue to preview changes via `dryRun: true` rollback execution, while `approveAndExecuteProposal` enforces `owner`/`manager` RBAC + `Argon2id` PIN verification and `rejectProposal` records an explicit audited rejection reason with unified field contracts shared between API routes and `SettingsPage`.

### 2. Web Shell Security Hardening (`apps/web-shell`)
- **Server-Side `HttpOnly` Session Auth (`session-store.ts` & `server.ts`):**
  - `POST /api/auth/login` verifies credentials via `core.auth.verifyPin` (preserving progressive 5/10/15 attempt PIN lockout and route rate limiting) and issues `Cookie: nexcore_sid=<token>; HttpOnly; SameSite=Lax; Path=/`.
  - `GET /api/auth/me` and `POST /api/auth/logout` manage active session state. Pre-authentication access is strictly limited to `GET /api/health` and minimal-display `GET /api/auth/users` (returning only non-sensitive display identifiers with zero password/PIN hashes or PII).
  - Every other `/api/*` route rejects unauthenticated callers with HTTP `401`. Trusting client-supplied `body.actor_id` and falling back to `user_owner_default` are permanently removed.
- **Role-Based Access Control (`RBAC`), Blind Close Masking & Safe Reset:**
  - Route-level RBAC returns `403` when unauthorized roles (such as `cashier`) attempt accounting, purchasing, backup/export, or catalog write operations.
  - `GET /api/shifts` masks `expected_*` and `variance_*` figures when requested by `cashier` actors to uphold Blind Close cash accountability.
  - `POST /api/system/reset` is restricted to `owner` only, requires a fresh `Argon2id` PIN verification in the request, and wipes all active sessions in the store; `App.tsx` removes any automatic login behavior after reset or session expiry.
- **Transport, Payload & Day-1 Persistence Hardening:**
  - Preserves `0.0.0.0` binding so local branch POS terminals connect over the shop LAN without external internet exposure.
  - Enforces a `1MB` JSON body limit (`413 Payload Too Large`) and sanitizes `Content-Disposition` headers on binary `XLSX`/`CSV` exports and AES-256-GCM backups.
  - `demo-seed.ts` and `cli-start.ts` preserve databases initialized in `'fresh'` (`Day-1 Blank Company`) mode across restarts rather than reseeding demo fixtures over live merchant data.
  - `PluginErrorBoundary.tsx` and `Layout.tsx` wire `bootstrap.ui_slots` into the live React shell, isolating plugin UI rendering failures so core POS and back-office screens stay operational.

### 3. Financial & Stock-vs-GL Parity (`ERPNext` Clean-Room Alignment)
- **POS Pricing & Recipe Below-Cost Guards (`modules/pos`):**
  - `overrideItemPrice` in `modules/pos/src/actions/retail-actions.ts` corrects modifier math so `modifiers_total_piasters` (already scaled by `quantity`) is not multiplied twice when `qty > 1`, and compares the net ex-VAT unit price against `unitCostPiasters` for below-cost validation.
  - `modules/pos/src/actions/order-actions.ts` evaluates `oi.line_food_cost_milli_piasters` on recipe/F&B items (instead of `i.avg_cost_milli_piasters = 0`) during below-cost discount checks, and `PosPage.tsx` includes the 12% dine-in service charge in dine-in cart totals.
- **Two-Step Multi-Branch Transfers & Shrinkage GL (`modules/inventory/src/actions/transfer-actions.ts`):**
  - `transfer.confirmReceive` rejects duplicate item lines (`DUPLICATE_TRANSFER_ITEM`), rejects any `item_id` not present on the dispatch (`UNKNOWN_TRANSFER_ITEM`), and atomically posts a balanced shrinkage journal entry (`DR inventory_waste_adjustment` / `CR inventory_asset`) inside the same SQLite transaction whenever transit shortage value exceeds `0`.
- **Atomic `defineAction` Mutations for Catalog & Purchases:**
  - All direct SQL writes in `apps/web-shell/src/server.ts` (`/api/branches/setup`, `/api/warehouses`, `/api/categories`, `/api/items/create`, `PUT /api/items/:id`, `/api/purchases/record`, `/api/purchases/settle`) are replaced with registered `defineAction` commands that record full `audit_logs` attribution.
  - `inventory.purchase.recordWithGl` and `inventory.purchase.settleWithGl` post inventory, VAT input receivable, and AP settlement GL entries (`journal_entry_id` linked) inside the same atomic SQLite transaction, rolling back completely if the accounting period is closed.
- **Unified `NexCRM` & Full-Digest `stock-sync` (`packages/plugin-harness`):**
  - Unifies `NexCRM` VIP promotion thresholds (`>= 200,000` piasters lifetime spend or `>= 5` completed orders) and derives phone HMAC secrets scoped to each database instance.
  - `stock-sync` computes SHA-256 idempotency digests across all item and warehouse catalog attributes so any catalog field change produces a fresh sync event without stale collisions.

## Consequences
- Every Web Shell API mutation is authenticated via `HttpOnly` session cookies, authorized by role, bounded by payload limits, and recorded in `audit_logs` under the verified human actor.
- Stock movements and GL journal entries remain mathematically synchronized across multi-branch transfers, purchases, supplier settlements, retail price overrides, and F&B recipe discounts.
- Plugins run inside a reversible Cordis-style runtime with compile/lint-time SQL boundary protection and runtime React `PluginErrorBoundary` isolation, ready for `Phase 8` plugin management and `Phase 9` `NexPilot` expansion.
