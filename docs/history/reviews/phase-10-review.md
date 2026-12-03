# Phase 10 Independent Review & Sign-Off Report (Round 2)

- **Phase:** 10 — NexReports (8th Official Plugin), ERPNext Layer A Parity, NexPulse Live `/pulse` Owner Mobile PWA & Verified Backup Safe Restore
- **Target Commit Audited:** `4906c2cff2a746570fb36a968d95ca1a651452f4` (`phase-9-accepted..HEAD`, 6 commits: `5d7e757`, `c4ffe66`, `a66ed66`, `d552bf8`, `a46b635`, `4906c2c`)
- **Reviewer:** `antigravity-reviewer` (Fresh Independent Zero-Trust Context — Round 2)
- **Review Baseline:** `OWNER_VISION.md`, `AGENTS.md`, `docs/architecture/PROCESS.md`, `docs/architecture/adr/ADR-021-nexreports-erpnext-layer-a-and-pulse.md`, `openspec/changes/phase-10-erpnext-layer-a-reports-pulse-restore/*`
- **VERDICT:** **ACCEPTED** (`0 P0 blockers`, `0 P1 blockers`, `3 P2 non-blocking hardening notes`)

---

## 1. Round 1 Remediation Verification Matrix

All five Round 1 remediation targets were verified directly against `HEAD` (`4906c2c`), source implementations, and live test/lint execution:

| Remediation Target | Verified Evidence on `4906c2c` | Status |
|---|---|---|
| **1. Concurrent Test Stability** (`vitest.config.ts`, `apps/web-shell/test/phase10-layer-a.test.ts`) | `vitest.config.ts` configures `testTimeout: 15000`; `phase10-layer-a.test.ts` sets `{ timeout: 60000 }` on heavy integration cases (`P10-T01`..`P10-T10`). Full concurrent `pnpm verify` passed **46/46 test files** and **95/95 tests** in `104.44s` with zero timeouts or skipped assertions. | **VERIFIED** |
| **2. `/pulse` Owner Mobile PWA** (`apps/web-shell/src/plugins/nexpulse.ts`, `packages/plugin-harness/src/plugins/nexpulse-plugin.ts`, `apps/owner-pwa/public/index.html`, `sw.js`, `manifest.webmanifest`) | `GET /api/pulse/summary` returns `branches` matching `apps/owner-pwa/public/index.html` and multi-branch `proposals` (`include_all_branches: true` for `owner`). `index.html` renders strictly with safe DOM APIs (`createElement`, `textContent`, `replaceChildren` — zero `innerHTML`/`dangerouslySetInnerHTML`), includes a working `AR/EN` toggle (`btn-lang`), enforces strict `owner`-only RBAC (`403 RBAC_DENIED: OWNER_ONLY_PULSE`), enforces `403 PLUGIN_DISABLED` when `nexcore.plugin.nexpulse` is off, and keeps offline assets (`nexcore-owner-pwa-v1`, zero CDNs). | **VERIFIED** |
| **3. Cross-Branch Isolation** (`apps/web-shell/src/server.ts`, `packages/core/src/actions/core-actions.ts`, `packages/core/src/actions/document-context.ts`, `packages/core/src/mcp-server.ts`, `modules/accounting/src/actions/layer-a-preview.ts`) | `core.audit.list` restricts non-`owner` roles to `actor.branch_id` even when `branch_id` is omitted. `core.backup.verify` validates `backups_log.branch_id` against the actor's branch (`assertBranchScope`). `apps/web-shell/src/server.ts` (`collectTargetBranchesFromPayload`, lines `1687-1713`) and `layer-a-preview.ts` (`collectReferencedBranches`, lines `186-211`) inspect nested `payload` identifiers (including `warehouse_id`) while preserving source/destination branch access for `inventory.transfer.dispatch` and `inventory.transfer.confirmReceive`. `document-context.ts` checks `assertDocBranchAccess`, `enforceDocPlugin`, and `ACCOUNTING_VIEW_ROLES`. | **VERIFIED** |
| **4. Financial RBAC & `Owner PIN` Consistency** (`apps/web-shell/src/server.ts`, `packages/plugin-harness/src/proposal-gate.ts`, `packages/core/src/mcp-server.ts`, `modules/accounting/src/actions/accounting-actions.ts`) | `accounting.openingBalance.set` requires `owner` role + live `Owner PIN` (`core.auth.verifyPin`) in `/api/action` (`server.ts:1499-1533`) and is blocked from `ProposalGate` (`OWNER_PIN_DIRECT_ONLY_ACTIONS`, `proposal-gate.ts:43-67`) and MCP (`ai_agent`). `accounting.journal.post` and `accounting.safe.transfer` enforce `['owner', 'accountant']` on direct `/api/action` (`server.ts:1493-1498`), block manager/cashier proposal creation via `assertProposalActionAllowed` (`proposal-gate.ts:68-73`), and restrict proposal approval to `owner` only (`proposal-gate.ts:74-78`). | **VERIFIED** |
| **5. `reports_dir` Containment & Builder Security** (`packages/plugin-harness/src/custom-report-engine.ts`, `packages/plugin-harness/src/plugins/nexreports-plugin.ts`, `apps/web-shell/src/plugins/nexreports.ts`, `apps/web-shell/src/server.ts`, `packages/core/src/mcp-server.ts`) | Arbitrary/external `reports_dir` overrides are rejected by `CustomReportStore` via `resolveSafeReportsDir` / `assertPathWithinAllowedRoots` (`custom-report-engine.ts:461-484`), by `POST /api/action` (`server.ts:1666-1678`, returning `403 REPORTS_DIR_OVERRIDE_FORBIDDEN`), and by MCP JSON-RPC/stdio `handleMcpJsonRpcRequest` (`mcp-server.ts:757-770`, returning `403/-32003 REPORTS_DIR_OVERRIDE_FORBIDDEN`). Custom blueprints forbid raw SQL (`FORBIDDEN_RAW_SQL_PATTERN`), validate against explicit datasets/columns, and enforce fail-closed `Developer PIN` on save/update/delete (`nexreports.ts:280-375`). | **VERIFIED** |

---

## 2. Two-Axis Audit Summary (`docs/architecture/PROCESS.md`)

### Axis 1 — Standards, Security & Immutability

- **Immutable Boundaries Preserved:** `git diff --name-only phase-9-accepted..HEAD` returned zero modifications to `packages/database/**` (`61` tables, `16` SQLite triggers, `35` COA / `7` roles / `66` permissions seeds), `acceptance/phase-0..9/**`, or `scripts/sign-phase.mjs`. `node scripts/verify-signoff.mjs --phase 9` passed cleanly against `phase-9-accepted`. `feature_list.json` preserved Phases `0..9` verbatim and appended Phase `10` (`P10-T01`..`P10-T10`).
- **Zero Forbidden Bypasses:** `bash scripts/lint-forbidden.sh` passed with zero `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, or `jest.mock`. Client + Owner PWA XSS/CDN scan showed zero `dangerouslySetInnerHTML`, zero `innerHTML`, and zero external CDN dependencies (only optional WhatsApp invoice share link `https://wa.me/...` in `PosPage.tsx:1412`).
- **Agent-Native & Plugin Boundaries:**
  - `node scripts/lint-plugin-boundaries.mjs` passed: `{"ok":true,"scanned_files":43,"violations":[]}`.
  - `pnpm lint:parity` passed: `[lint:parity] PASS — 129 registered actions verified across CLI/MCP loader, Web Shell routes, and NexPilot Skills.`
  - `NexReports` (`nexcore.plugin.nexreports`) integrated as the 8th official plugin across presets, runtime hooks, `ClientPluginRegistry` (`React.lazy` + `PluginErrorBoundary`), and MCP/HTTP `403 PLUGIN_DISABLED`.
  - `NexKitchen` (`nexcore.plugin.nexkitchen`) cleanly gates Dining Floor Plan (`KdsPage.tsx:235-315`) and Delivery COD / Aggregators (`OrdersPage.tsx:524-547`).
- **Clean-Room & Docs Parity:** `THIRD_PARTY_NOTICES.md` documents MIT attributions cleanly; `ADR-021-nexreports-erpnext-layer-a-and-pulse.md` and offline zero-CDN diagrams `docs/history/diagrams/phase-10.{mmd,html}` match the delivered architecture.

### Axis 2 — Functional, ERPNext Layer A Parity & UX

- **NexReports & Built-In Financial Parity (`P10-T01`..`P10-T04`):** Balance Sheet (`0`-piaster equity/asset-liability parity), General Ledger Detail (`opening`/`running`/`closing`), AR/AP Aging buckets, Gross Profit dynamic grouping, Stock Ledger (`acc_1210` `0`-piaster Stock-vs-GL parity), POS Register, UTF-8 BOM CSV (`buildUtf8CsvBuffer` in `modules/accounting/src/export-engine.ts:52-57`), binary XLSX export, and Developer-PIN custom blueprint builder + NexPilot report design (`ReportsPage.tsx`) verified end-to-end.
- **Dry-Run Ledger Preview (`P10-T05`):** `accounting.ledgerPreview` (`modules/accounting/src/actions/layer-a-preview.ts`) uses `executeRegisteredAction(..., { dryRun: true, onBeforeDryRunRollback })` to inspect exact balanced GL & stock impacts with zero DB mutations across `AccountingPage.tsx`, `StockPage.tsx`, and `PurchasesPage.tsx` (`LedgerPreviewModal`).
- **Operations & Governance (`P10-T06`..`P10-T10`):** Manual Journal (`accounting.journal.post`), Safe Transfer (`accounting.safe.transfer`), Owner-PIN Opening Balances (`accounting.openingBalance.set`), read-only Audit Trail (`SettingsPage.tsx:1332-1423`), Recipes & Modifiers BOM (`CatalogPage.tsx`), Scan-Mode Stock Reconciliation & Duplicate Guards (`StockPage.tsx`, `PurchasesPage.tsx`), F4 Hold Cart (`PosPage.tsx:1046-1050`), Z-Report Blind Close masking (`ShiftsPage.tsx:960-1056`), and Deep Verify + Safe Restore (`SettingsPage.tsx:243-285`, `2060-2127` enforcing `409` open shift block, `Owner PIN`, `pre_migration` safety backup, atomic swap, and immediate session wipe).
- **Pre-Commit Live Gate Results on `4906c2c`:**
  - `node scripts/verify-signoff.mjs --phase 9` -> Exit `0`
  - `pnpm verify` (typecheck 12 packages, eslint, `lint:parity`, `vitest run` 46/46 files & 95/95 tests, `turbo run build` 12/12 packages + offline Vite build) -> Exit `0`
  - `bash scripts/lint-forbidden.sh` -> Exit `0`
  - `node scripts/lint-plugin-boundaries.mjs` -> Exit `0`
  - `pnpm docs:check` -> Exit `0`

---

## 3. Non-Blocking P2 Notes (Recommended for Phase 11/12)

1. **`P2-1` — MCP Legacy `/tools/call` `reports_dir` & `allowedRoots` Tightening:** `handleMcpJsonRpcRequest` (`packages/core/src/mcp-server.ts:757-770`) explicitly rejects `reports_dir` overrides with `403 REPORTS_DIR_OVERRIDE_FORBIDDEN`, whereas the legacy REST route `POST /tools/call` (`packages/core/src/mcp-server.ts:1241-1269`) relies solely on `resolveSafeReportsDir` (`custom-report-engine.ts:461-471`). External/arbitrary paths are still blocked (`assertPathWithinAllowedRoots`), and `CustomReportStore` strictly validates `custom-reports.json` against the allowlisted blueprint schema with zero raw SQL, so there is no external file disclosure or SQL injection. In Phase 11/12, mirror the explicit `REPORTS_DIR_OVERRIDE_FORBIDDEN` pre-check in `/tools/call`, consider narrowing `getAllowedReportsDirs()` (`custom-report-engine.ts:452-460`) to exclude `process.cwd()`/`os.tmpdir()` in non-test environments, and consider defaulting/confining MCP `reports.export.generate` `output_path` (`nexreports-plugin.ts:2041`) to `os.tmpdir()`.
2. **`P2-2` — Defense-in-Depth on `nexpilot.proposal.create` Action Handler:** `createDryRunProposal` (`proposal-gate.ts`) and `approveAndExecuteProposal` (`proposal-gate.ts:395`) both enforce `assertProposalActionAllowed` (blocking `accounting.openingBalance.set` proposals/approvals and restricting `journal.post`/`safe.transfer` approvals to `owner`). Mirroring `assertProposalActionAllowed` directly inside `nexpilotProposalCreateAction.handler` (`proposal-gate.ts:164-173`) ensures even direct `POST /api/action` `nexpilot.proposal.create` calls reject non-proposable financial actions upfront rather than at approval time.
3. **`P2-3` — Remaining Legacy Arabic-Only Strings in Sub-Modals:** Newer Phase 10 UI components consistently use bilingual `tx(ar, en)` / `t(...)`, whereas a few pre-existing sub-sections (e.g., `ShiftsPage.tsx:903-940` Discrepancy modal, `OrdersPage.tsx:921-1008` Order detail totals, and some placeholders in `SettingsPage.tsx:1444-1689`) retain Arabic-only copy when toggled to `EN`. Complete `tx(...)` localization across these older views in Phase 11.
