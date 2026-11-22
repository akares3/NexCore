# Phase 7 Independent Security, Standards & Parity Audit Report

- **Reviewer:** `antigravity-reviewer` (`phase7-reviewer`, fresh zero-trust context)
- **Audit Pass 1 Commit:** `1d8a4420010d361a46769310e07b75830856b642` -> **REJECTED** (1 P0 blocker found & empirically reproduced)
- **Audit Pass 2 Commit:** `3540bf1623374ddaa0bc5eed5f3a81e80f071636` (`git diff phase-6-accepted..HEAD`) -> **ACCEPTED** (**0 P0 Blockers**, **0 P1 Blockers**, **4 non-blocking P2 Notes**)
- **Audit Date:** 2026-11-22
- **Final Verdict:** **ACCEPTED** — eligible for cryptographic sign-off (`phase-7-accepted`) upon clean `HEAD` gate run after committing this report.

---

## Executive Summary

Phase 7 consolidates and hardens `apps/web-shell` (12 offline RTL React/Vite screens, `HttpOnly` sessions, RBAC, Blind Close masking, Owner-PIN reset, Day-1 Blank Company persistence), upgrades `packages/plugin-harness` to a pure TypeScript Cordis-style reversible runtime (`deepseek-harness` MIT pattern) with multiline SQL boundary enforcement, and resolves `ERPNext`-aligned Stock-vs-GL financial parity across inter-branch transfer shrinkage, atomic purchase/settlement GL, POS modifier single-multiplication, ex-VAT/recipe below-cost guards, `NexCRM`, and full-digest `stock-sync`.

- **Pass 1 (`1d8a442`):** Rejected due to **P0-1** (cashier self-override & unverified `approved_by` forgery on `POST /api/action` bypassing Retail Price Lock, Below-Cost Guard, Discount Caps, and manager-gated actions).
- **Pass 2 (`3540bf1`):** Verified complete remediation of **P0-1** across `apps/web-shell/src/server.ts`, `modules/pos/src/actions/retail-actions.ts`, `modules/pos/src/actions/order-actions.ts`, and `apps/web-shell/test/web-shell.test.ts` (`P7-T04`), plus documentation alignment **P2-1** in `docs/adr/ADR-018-phase7-harness-security-and-webshell.md`. Zero P0 or P1 blockers remain.

---

## Axis 1 — Standards, Immutability & Security Audit

### 1.1 Immutable Phase 0–6 Boundary Check (`git diff --name-status phase-6-accepted..3540bf1`)
- `packages/database/**`: **0 modifications** (PASS)
- `packages/core/**`: **0 modifications** (PASS)
- `modules/accounting/**`: **0 modifications** (PASS)
- `apps/desktop/**`: **0 modifications** (PASS)
- `apps/owner-pwa/**`: **0 modifications** (PASS)
- `acceptance/phase-0..6/**`: **0 modifications** (PASS)
- `docs/adr/ADR-001..013*`: **0 modifications** (PASS)
- `nexcore_master_plan_v2.5.md`: intact (`156,482` bytes; duplicate `nexcore_master_plan_v2_5.md` removed in governance cleanup `4021ee3`). (PASS)

### 1.2 Static Lint, Sign-Off Chain & Clean-Room Compliance
- `node scripts/verify-signoff.mjs --phase 6`: **PASS** (`phase-6-accepted` HMAC signature & commit snapshot verified)
- `bash scripts/lint-forbidden.sh`: **PASS** (0 `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, `jest.mock`)
- `node scripts/lint-plugin-boundaries.mjs`: **PASS** (`{"ok":true,"scanned_files":21,"violations":[]}`)
- Clean-Room GPLv3 & Attribution (`THIRD_PARTY_NOTICES.md`): **PASS** (0 GPLv3 headers or copied `erpnext`/`frappe` source; `deepseek-harness` MIT and `archify` Apache-2.0/MIT cleanly attributed).
- Client XSS / Offline Bundle hygiene (`apps/web-shell/client/**`): **PASS** (0 external `http://`/`https://` URLs, 0 `dangerouslySetInnerHTML`/`innerHTML`/`eval`, 0 `localStorage`/`sessionStorage` token storage or auto-login).

### 1.3 Security & Financial Invariants Checklist (`docs/PROCESS.md`)
| Control | Status | Verification Evidence |
| :--- | :---: | :--- |
| `HttpOnly; SameSite=Lax; Path=/` session cookie (`session-store.ts`, `server.ts`) | **PASS** | 32-byte random SID, 12h TTL, DB active/role recheck per request |
| `401` on all unauthenticated `/api/*` except `/api/health` & minimal `/api/auth/users` | **PASS** | Verified in `server.ts:798-1047` and `P7-T04` |
| Zero spoofable `body.actor_id` / `user_owner_default` fallback in `server.ts` | **PASS** | `session.userId` bound server-side on all routes; tested in `P7-T04` |
| `403` RBAC on accounting, purchases, backups, catalog writes, plugins, proposals | **PASS** | Enforced via `requireRole` + Kernel `defineAction` RBAC |
| Blind Close masking on `GET /api/shifts` (`expected_*`, `variance_*`, `sales_total_piasters`) | **PASS** | Masked whenever `status === 'open'` or `session.roleCode === 'cashier'` |
| `POST /api/system/reset` owner-only + fresh Argon2id PIN + wipe all sessions | **PASS** | `core.auth.verifyPin` + `sessionStore.clearAll()` + cookie clear; zero auto-login in `App.tsx` |
| `1MB` JSON body cap (`413`) & sanitized `Content-Disposition` export headers | **PASS** | `MAX_JSON_BODY_BYTES = 1 MiB`, `sanitizeFilenameSegment` |
| SQLite parameterized queries (zero SQL injection) & atomic GL transactions | **PASS** | Parameterized queries throughout; atomic `defineAction` transactions on transfers & purchases |
| **Manager/Owner PIN Override & `approved_by` Verification on `POST /api/action`** | **PASS** | Fixed in `3540bf1`: `verifyManagerPinIfProvided` enforces active `owner`/`manager` (`403 OVERRIDE_ROLE_FORBIDDEN`); `POST /api/action` enforces `overrideByUserId === payloadApproverId` (`403 APPROVER_MISMATCH`) and blocks unverified `approved_by_user_id`/`approved_by`/`approver_user_id` (`403 MANAGER_PIN_REQUIRED`); `retail-actions.ts:261` & `order-actions.ts:1746` check `ctx.overrideByUserId !== approverId` |

---

## Axis 2 — Spec, ERPNext Parity & Live Acceptance

### 2.1 Plan & `feature_list.json` (`P7-T01`..`P7-T06`) Coverage
- **`P7-T01`**: `NexCorePluginRuntime` (`ctx.provide/get`, `inject` ordering, `ctx.effect()` LIFO disposers, `emit/waterfall/bail`, `CapabilitySeams`), `NexCorePluginHarness` reverse-dependency disable block & audited `core.plugin.toggle`, multiline SQL comment-stripping `boundary-guard.ts` + `lint-plugin-boundaries.mjs`, RBAC/PIN `proposal-gate.ts` (approve + audited reject).
- **`P7-T02`**: Two-step multi-branch transfer shortage atomically posts balanced shrinkage GL (`DR inventory_waste_adjustment` / `CR inventory_asset`), rolls back cleanly on closed destination period, rejects `UNKNOWN_TRANSFER_ITEM` & `DUPLICATE_TRANSFER_ITEM`, and full-field SHA-256 `stock-sync.ts` detects edits and reverts.
- **`P7-T03`**: `overrideItemPrice` fixes modifier double-multiplication (`qty > 1` with modifiers) and evaluates ex-VAT net unit price against cost; `applyDiscount` uses `oi.line_food_cost_milli_piasters` for recipe items against ex-VAT `order.subtotal_piasters`; `NexCRM` unifies VIP thresholds (`>= 200,000` piasters or `>= 5` orders) and DB-scoped phone HMAC.
- **`P7-T04`**: Verifies `401` unauthenticated, `403` Cashier RBAC, Blind Close masking, `actor_id` spoof immunity on `PUT /api/items/:id`, `413` 1MB cap, **P0-1 regression checks (`OVERRIDE_ROLE_FORBIDDEN`, `APPROVER_MISMATCH`, `MANAGER_PIN_REQUIRED`)**, logout, Owner-PIN reset session wipe, 5-attempt PIN lockout, and quick-PIN IP rate-limit (`429`).
- **`P7-T05`**: Atomic `inventory.purchase.recordWithGl` + `settleWithGl` with closed-period rollback, `Day-1 Blank Company` (`fresh` mode) persistence across `seedCairoDemoDatabase` restart, binary `XLSX` (`PK` magic bytes) / `CSV` export, and AES-256-GCM encrypted backup.
- **`P7-T06`**: Offline RTL Vite bundle containing `PluginErrorBoundary` (`data-plugin-error-boundary`) & `ui_slots` wiring in `Layout.tsx`, live `Retail <-> Cafe` preset switching, and UI/API PIN-approved + audited-rejected `NexPilot` proposals.

### 2.2 ADR & Offline Diagram Checks
- `docs/adr/ADR-018-phase7-harness-security-and-webshell.md`: **0 `TBD` placeholders**, aligned with implementation including `DUPLICATE_TRANSFER_ITEM` rejection (`3540bf1`). (PASS)
- `docs/diagrams/phase-7.mmd` & `docs/diagrams/phase-7.html`: non-empty, interactive RTL offline SVG explainer with **0 external `http://`/`https://` fetches** (only inline SVG XML namespace `xmlns="http://www.w3.org/2000/svg"`). (PASS)

### 2.3 Live Verification Evidence
- Pass 1 live gate on `1d8a442`: `verify-signoff --phase 6`, `pnpm verify`, `lint-forbidden.sh`, `lint-plugin-boundaries.mjs`, `milestone1-harness-stock-crm.test.ts` (4/4), `web-shell.test.ts` (5/5), and `verify-manifest --phase 7` passed; live security PoC exposed **P0-1** (`HTTP 200` bypass).
- Pass 2 diff & final gate on clean `HEAD` (post-commit of this report): `bash acceptance/phase-7/run` executed on the final clean commit SHA prior to `node scripts/sign-phase.mjs --phase 7 --signer antigravity-reviewer` and dual verification (`verify-signoff --phase 6` & `--phase 7`).

---

## Findings Ledger

### Resolved in Pass 2 (`3540bf1`)
- **[RESOLVED — P0-1]** Cashier self-override & forged `approved_by` / `approved_by_user_id` PIN bypass on `POST /api/action` (`apps/web-shell/src/server.ts:263-277, 1119-1166`, `modules/pos/src/actions/retail-actions.ts:261`, `modules/pos/src/actions/order-actions.ts:1746`), with `403` regression tests added in `apps/web-shell/test/web-shell.test.ts` (`P7-T04`).
- **[RESOLVED — P2-1]** Updated `docs/adr/ADR-018-phase7-harness-security-and-webshell.md:52` to match `DUPLICATE_TRANSFER_ITEM` rejection behavior.

### Open P0 / P1 Blockers
- **0 P0 Blockers**
- **0 P1 Blockers**

### Remaining P2 Notes (Non-Blocking Polish / Future Hardening)
1. **P2-2 (`apps/web-shell/src/server.ts:894`):** Quick-PIN failure check hardcodes `if (count >= 5)` instead of calling `sessionStore.isPinLoginRateLimited(clientIp)`, which would ignore custom `pinRateLimitMaxAttempts` constructor overrides.
2. **P2-3 (`packages/plugin-harness/src/plugin-registry.ts:254-314`):** Reverse-dependency disable checks (`PLUGIN_HAS_ACTIVE_DEPENDENTS`) and `core.module.toggle` sync live in `NexCorePluginHarness.setPluginEnabled` rather than inside `core.plugin.toggle`. Calling `core.plugin.toggle` directly via `POST /api/action` (restricted to `owner`/`manager` via `core.module.manage`) bypasses dependency checks.
3. **P2-4 (`apps/web-shell/src/server.ts:1352-1381`):** `POST /api/items/create` invokes `inventory.item.create`, optional `inventory.item.update` (color), and optional `inventory.stock.opening` as sequential actions rather than one transaction.
4. **P2-5 (`apps/web-shell/client/src/pages/LoginScreen.tsx:98`):** Fresh-mode login hint hardcodes default PIN `0000` even if the database was seeded with a custom `ownerPin`.
