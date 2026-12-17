# Phase 14 Independent Acceptance Review (Round 4)

- **Reviewer:** Antigravity Fresh Independent Acceptance Reviewer (Round 4)
- **Track:** Protected Track (`Safe-Default`, `docs/architecture/PROCESS.md` §§2.6–2.7)
- **Date:** 2026-12-17
- **Signed Baseline Before Phase 14:** `phase-13-accepted` (`01b28d03bb8635e29f3af52bf87e7c67c6ca77ed`)
- **Code Commit Audited (`HEAD`):** `85578592eba8e51036f64ba2ee7b342afd6e7e02`
- **Commits Since `phase-13-accepted`:** `6913598`, `fe0f71f`, `5240c3f`, `2d9c715`, `77983ce`, `8703593`, `27edc33`, `8557859`
- **Specifications & Design Audited:**
  - `docs/architecture/adr/ADR-025-phase14-nexcustody-non-pos-erp.md`
  - `openspec/changes/phase-14-nexcustody-non-pos-erp/` (`proposal.md`, `design.md`, `tasks.md`, `specs/nexbooks-accounting/spec.md`, `specs/nexcustody/spec.md`, `specs/nexpilot-plugins/spec.md`, `specs/ui-design-system/spec.md`)
  - `feature_list.json` (`P14-T01`..`P14-T12`) & `acceptance/phase-14/run`

---

## 1. Round 3 Finding Closure Verification

| ID | Status | Verified Implementation & Evidence |
| --- | --- | --- |
| **P1-R3-01** | **CLOSED** | `apps/web-shell/client/src/pages/CustodyPage.tsx` no longer imports or calls `callKernelAction` or `core.auth.verifyPin` over `/api/action`. Wallet creation calls `createCustodyWalletApi` (`POST /api/custody/wallets`) with `opening_balance_piasters`, `opening_date: branchOpDate`, and `owner_pin`. Server-side `custody.wallet.create` (`packages/plugin-harness/src/plugins/nexcustody-plugin.ts`) atomically gates `hasOpeningBalance` via `assertOwnerOrDelegatedCapability(ctx, 'erp.fiscal.manage', ...)`, `resolveActiveOwnerUserId`, and `verifyDbUserPinWithLockout`, inserts the wallet, and delegates to `accounting.openingBalance.set` inside the same `defineAction` SQLite transaction/savepoint. Verified by `apps/web-shell/test/phase14-nexcustody-non-pos.test.ts` (`P14-T09`: HTTP `403` rollback with zero orphan wallet on bad PIN; HTTP `201` + `-50000` balance + `0`-piaster Trial Balance variance on valid PIN) and live Playwright E2E `e2e/phase14-nexcustody-non-pos.spec.ts`. |
| **P1-R3-02** | **CLOSED** | `apps/web-shell/src/plugins/nexbooks.ts` populates `enrichCtx.payload['suppliers']` via `executeRegisteredAction('inventory.supplier.list', ...)` whenever `nexcore.plugin.nexbooks` is enabled, and `apps/web-shell/src/plugins/nexstock.ts` preserves `suppliers` when `nexcore.plugin.nexbooks` is enabled while still clearing `transfers` and `item_modifiers`. Verified by `P14-T09` disabling `NexCash` + `NexKitchen` + `NexStock` and creating a `NexBooks` supplier bill over HTTP. |
| **P2-R3-01** | **CLOSED** | `resolveActiveOwnerUserId(ctx.db, ctx.actorId)` in `packages/plugin-harness/src/plugins/nexcustody-plugin.ts` prefers the active logged-in `owner` (`ctx.actorId`) before fallback. |
| **P2-R3-02** | **CLOSED** | `apps/web-shell/client/src/pages/AccountingPage.tsx` defaults `boPaidFromAccountId` to `cash_drawer` only when `!props.bootstrap.open_shift`. |
| **P2-R3-03** | **CLOSED** | `accounting.branchCutoff.get` (`modules/accounting/src/actions/phase14-non-pos-actions.ts`) returns `current_operational_date` via `computeOperationalDateForCutoff`, and `CustodyPage.tsx` syncs initial form dates (`branchOpDate`, `fromDate`, `toDate`, `trDate`, `spendDate`, `recDate`, `revDate`, `ofDate`) once per `activeBranchId` via `opDateSyncedBranchRef`. |

---

## 2. Axis A — Independent Adversarial Security, Standards & Freeze Inspection

- **Freeze Verification:** `git diff --stat phase-13-accepted..HEAD` across `packages/nexpilot/**`, `acceptance/phase-0`..`acceptance/phase-13`, and `scripts/sign-phase.mjs` showed `0` modified files. `node scripts/verify-signoff.mjs --phase 13` exited `0`.
- **Database Schema & Baseline Integrity:** `packages/database/src/migrations-v27.ts` (`V27_SCHEMA_VERSION = 4`) applies forward-only additive DDL (`branches.operational_day_cutoff_time`, `payment_entries.paid_account_id`, 8 new tables, COA accounts `1500`/`1510..1540`/`1150`/`2050`/`4070`, `verifyBootGuard`), while preserving all 61 base SQLite tables, 16 immutable triggers, 35 original accounts, 7 roles, and 66 base permissions (`P14-T01`).
- **Auth, Owner PIN Lockout & Financial Atomicity:**
  - `verifyDbUserPinWithLockout` (`packages/core/src/security.ts`) uses `pinLockoutMirrorByDb` (`WeakMap`) so failed Owner PIN attempts and progressive lockouts persist across `defineAction` SQLite transaction rollbacks.
  - Double-entry GL entries balance in integer `piasters` (`SUM(debit) === SUM(credit)`), closed fiscal periods are rejected, and cancellations use immutable reversal postings (`docstatus = 2`).
- **Plugin Isolation & Agent-Native Parity:**
  - `packages/core/src/branch-resolver.ts`, `apps/web-shell/src/plugins/route-context.ts`, `apps/web-shell/src/plugins/nexbooks.ts`, and `apps/web-shell/src/plugins/nexcustody.ts` enforce entity branch checks (`403 CROSS_BRANCH`) and `403 PLUGIN_DISABLED` across Web Shell HTTP and MCP (`P14-T09`).
  - `pnpm lint:parity` verified `231` registered actions across CLI/MCP loader, Web Shell routes, and NexPilot Skills; `pnpm lint:boundaries` scanned `57` files with `0` violations.
- **TypeScript Strictness, Zero-CDN & Zero-Hardcoding Hygiene:**
  - `pnpm lint:forbidden` scanned `243` source/test files with `0` violations (`any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, `jest.mock`).
  - Source/test scans verified `0` runtime `innerHTML`/`dangerouslySetInnerHTML`/external CDN URLs and `0` hardcoded benchmark entity/person strings in runtime or seed code.
  - `Layout.tsx` preserves the fixed `52px`/`240px` left icon rail (`data-rail-position="left"`, `dir="ltr"`), `SettingsPage.tsx` removes the Presets grid in favor of Manual Plugin Mode, and `App.tsx` gates AwesomeBar `/api/customers` and `/api/orders` lookups via `isRouteEnabledForBootstrap`.

---

## 3. Axis B — Spec & Functional Completeness (`ADR-025` & `P14-T01`..`P14-T12`)

Every Phase 14 capability in `openspec/changes/phase-14-nexcustody-non-pos-erp/` and `feature_list.json` (`P14-T01`..`P14-T12`) matches implemented backend actions, UI flows, and automated assertions:
- Non-POS `NexBooks` back-office expenses, arbitrary cash/bank/custody safe transfers & payment entries, non-stock service/fixed-asset supplier bills (`1500`/`1510..1540`), fixed-asset register, AP aging, and party statements (`P14-T02`..`P14-T04`).
- `NexCustody` (`nexcore.plugin.nexcustody`) 9th official plugin: wallet lifecycle & auto-COA hierarchy, negative-balance lock & inter-wallet transfers, 4 custody spend modes (expense, fixed asset, supplier payment, employee advance + recovery), non-POS revenue sources, `03:30` operational day cutoff, Owner-PIN-gated owner financing, and reversal-only cancellation (`P14-T05`..`P14-T08`).
- Manual Plugin Mode decoupling (`NexCash` + `NexKitchen` + `NexStock` disablement without breaking `NexBooks` / `NexCustody`), expanded Excel Importer (`P14-T10`), generic Shadow Month closing reconciliation at `0`-piaster variance (`P14-T11`), live E2E 5-tab `NexCustody` + `0`-variance settlement (`e2e/phase14-nexcustody-non-pos.spec.ts`), and `ADR-025` + CLI `--list` parity (`P14-T12`).

---

## 4. Independent Full Gate Verification (`pnpm gate:full`)

Executed cleanly from scratch on commit `85578592eba8e51036f64ba2ee7b342afd6e7e02` (`git status --porcelain` empty):

- `typecheck`: `22 successful, 22 total` Turbo tasks + `tsc -p e2e/tsconfig.json --noEmit` — **PASS**
- `lint`: `22 successful, 22 total` Turbo tasks + `eslint --config eslint.config.mjs e2e` — **PASS**
- `lint:parity`: `231 registered actions verified` — **PASS**
- `lint:boundaries`: `scanned_files: 57, violations: []` — **PASS**
- `lint:forbidden`: `scanned 243 source/test files with 0 violations` — **PASS**
- `test` (Vitest): `54 passed (54)` test files, `145 passed (145)` tests (`139.78s`), including `P14-T01`..`P14-T12` — **PASS**
- `build`: `12 successful, 12 total` workspace builds + Vite client bundle (`1648` modules transformed) — **PASS**
- `docs:check`: `docs:check OK — all docs aligned to phase-13-accepted` — **PASS**
- `test:mutation`: `5/5` mutants killed (`survived_count: 0`, `ok: true`) — **PASS**
- `weigh:dist`: `web-shell/dist/public: 4.00 MB / max 5.00 MB`, largest JS chunk `450.38 KB / max 1.50 MB`, `violations: []` — **PASS**
- `test:e2e` (Playwright): `10 passed (1.1m)` including `e2e/phase14-nexcustody-non-pos.spec.ts` — **PASS**
- `verify-signoff --phase 13`: `Verified phase 13 signoff and tag phase-13-accepted` — **PASS**
- Overall exit code: `0`

---

## 5. Findings Summary & Non-Blocking Observations

- **P0 (Critical / Blocker):** `0`
- **P1 (Major Security / Functional / Parity Defect):** `0`
- **P2 (Non-Blocking Informational Observations for Future Hardening):**
  1. `OWNER_PIN_DIRECT_ONLY_ACTIONS` in `packages/plugin-harness/src/proposal-gate.ts` and `packages/core/src/mcp-server.ts` lists `accounting.openingBalance.set` and `custody.ownerFinancing.record` without explicitly listing `custody.wallet.create`. Not a vulnerability because `custody.wallet.create` validates live `owner_pin` itself on both `dryRun` and execution whenever `ctx.actorType === 'user'` and rejects non-zero `opening_balance_piasters` without valid Owner PIN.
  2. `resolveBranchOperationalDate` in `packages/plugin-harness/src/plugins/nexcustody-plugin.ts` uses fixed `UTC+2` (`now.getTime() + 2 * 3600 * 1000`), whereas `computeOperationalDateForCutoff` in `modules/accounting/src/actions/phase14-non-pos-actions.ts` uses host local `now.getHours()`/`now.getMinutes()`, which can differ by 1 hour under Egypt DST (`UTC+3`) or non-Cairo OS timezones if callers omit `operational_date`. Mitigated in UI by `CustodyPage.tsx` passing explicit `operational_date` synced from `accounting.branchCutoff.get`.

---

**VERDICT: ACCEPTED**
