# Independent Review Report — Phase 11 (`phase-11-v1-readiness`)

**Reviewer Role:** Fresh Independent Reviewer (Round 3, empty starting context)  
**Target Commit Audited:** `42ffb4b6b61f1cd29df7891a180cdcf86f87d474` (`git diff phase-10-accepted..HEAD`)  
**Review Scope:** Two-axis independent audit — Axis A (Standards, Security, Immutability & Clean-Room) and Axis B (Spec Completeness, Acceptance & Governance)  
**Verdict:** **APPROVED** (0 P0 blockers, 0 P1 blockers, 2 P2 non-blocking observations)

---

## 1. Axis A — Standards, Security, Immutability & Clean-Room Audit

### 1.1 Immutable Boundaries & Phase 10 Integrity
- Verified `git diff --name-only phase-10-accepted..HEAD` against immutable boundaries (`packages/database/**`, `acceptance/phase-0..10/**`, `scripts/sign-phase.mjs`, `modules/pos/src/actions/order-actions.ts`): **0 modified files**.
- Verified `node scripts/verify-signoff.mjs --phase 10`: exited `0` (`Verified phase 10 signoff and tag phase-10-accepted (feature_list.json verified against the signed commit snapshot)`).

### 1.2 Static Hygiene, Parity & Clean-Room Verification
- `pnpm verify`: exited `0` (`typecheck` 22/22, `lint` 22/22, `lint:parity` 145 actions, `test` **48 test files / 106 tests passed**, `build` 12/12).
- `bash scripts/lint-forbidden.sh`: exited `0` (0 matches for `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `vi.mock`, `jest.mock`).
- `node scripts/lint-plugin-boundaries.mjs`: exited `0` (`scanned_files: 51`, `violations: []`).
- `pnpm lint:parity`: exited `0` (`[lint:parity] PASS — 145 registered actions verified across CLI/MCP loader, Web Shell routes, and NexPilot Skills.`).
- Direct `rg` scans across `packages`, `modules`, `apps` (excluding `dist/` and `node_modules/`):
  - `:\s*any\b|\bas\s+any\b|<any>`: **0 matches**.
  - `innerHTML|dangerouslySetInnerHTML` (excluding `test/`): **0 matches**.
  - External CDN URLs across `packages`, `modules`, `apps`, and `docs/history/diagrams/phase-11.html`: **0 matches**.
- `THIRD_PARTY_NOTICES.md` verified present; zero GPLv3/AGPLv3 or `OpenMausBot/enterprise/` code imported.

### 1.3 Quality Gate Tooling (`P11-T10`)
- `pnpm scan:dead`: exited `0` (`"ok": true`, `"mode": "report_only"`, `scanned_src_files: 157`, `scanned_consumer_files: 217`, `unreachable_files_count: 0`).
- `pnpm weigh:dist`: exited `0` (`"ok": true`, `violations: []`, `web-shell/dist/public: 3.77 MB / max 5.00 MB`, `largest JS chunk: 394.10 KB / max 1.50 MB`).
- `pnpm test:mutation`: exited `0` (`"ok": true`, `total_mutants: 5`, `killed_count: 5`, `survived_count: 0` across `tax`, `retail`, `entitlement`, `license`, `proposal` in isolated temp workspace).
- `pnpm docs:check`: exited `0` (`docs:check OK — all docs aligned to phase-10-accepted`).

### 1.4 Live Non-Vitest Runtime Verification (Round 3)
1. **Production `cli-start.js` boot** (`NODE_ENV` unset, `VITEST` unset, `NEXCORE_HOME` unset, isolated temp `NEXCORE_DB`):
   - Server reached ready state with `stderr_len: 0` on clean startup.
   - Owner login (`user_owner_default`) returned `200`.
   - `GET /api/bootstrap`, `GET /api/license/status`, `POST /api/action` (`core.license.status`), `GET /api/reports/catalog`, `GET /api/printer/hardware`, `GET /api/sync/status`, `GET /api/nexpilot/chat/models`, `GET /api/nexpilot/quick-prompts`, and `GET /pulse` all returned `200 OK`.
   - User home `~/.nexcore` remained completely unmutated.
2. **Separated `NEXCORE_HOME` vs `dbPath` outside Vitest** (`startWebShellServer` with `NODE_ENV` & `VITEST` unset, dedicated temp `NEXCORE_HOME` separated from `dbPath`, ephemeral Ed25519 keypair):
   - `GET /api/license/status`: `200` (`state: "unconfigured"`).
   - `POST /api/action` (`core.license.status`): `200`.
   - External override attempt `{ nexcore_home }` on `core.license.status`: `403` (`LICENSE_OVERRIDE_FORBIDDEN`).
   - Manager (`user_manager_1`) `POST /api/license/activate`: `403` (`FORBIDDEN`).
   - Owner (`user_owner_default`) `POST /api/license/activate`: `200`, persisting `<NEXCORE_HOME>/license.key` (`licenseFileWritten: true`), transitioning `GET /api/license/status` to `state: "valid"`.

### 1.5 Security-Critical Surfaces Inspected
- **Windows USB Print Spooler (`packages/core/src/printing/transports.ts`):**
  - Enforces `WINDOWS_PRINTER_NAME_REGEX = /^[a-zA-Z0-9 _().-]{1,64}$/` (line 45).
  - Spawns PowerShell with `shell: false` (line 287), `-NoProfile -NonInteractive -Command` + `WINDOWS_RAW_SPOOLER_PS_SCRIPT` (lines 209, 330), and `buildSanitizedSpoolerEnv` (line 260) stripping `NEXCORE_*` secrets while passing raw payload path and target printer via sanitized env vars.
- **Offline Ed25519 Commercial Licensing (`packages/plugin-harness/src/offline-license.ts`, `packages/core/src/mcp-server.ts`, `apps/web-shell/src/server.ts`):**
  - Non-test `nexcoreHome` / `reportsDir` containment fixed in `42ffb4b` (`server.ts:962-978`) via `resolveNexcoreHomeDir()` and `resolveDefaultReportsDir()`, while restricting `os.tmpdir()` fallback in `offline-license.ts:590-600` to `VITEST=true` / `NODE_ENV=test`.
  - Blocks untrusted external overrides (`403` HTTP / `-32003 LICENSE_OVERRIDE_FORBIDDEN` MCP), preserves `core_free` (`nexcore.plugin.nexbooks` + backups), enforces `DEFAULT_LICENSE_GRACE_DAYS = 7` (`offline-license.ts:20`), and enforces post-grace `403` / `-32003 LICENSE_EXPIRED`.
- **Printer Cross-Branch Isolation (`packages/core/src/actions/print-actions.ts`, `packages/core/src/mcp-server.ts`, `apps/web-shell/src/server.ts`):**
  - `resolvePrinterActorScope` (`print-actions.ts:87-147`) and `assertPrinterBranchAccess` (`print-actions.ts:149-162`) enforce strict branch isolation across `getHardwareConfig`, `saveHardwareConfig`, `testPrint`, `queueList`, `retryFailed`, and `order_id`/`job_id`.
  - Round 2 fix in `42ffb4b` (`print-actions.ts:97-123`) strips the `mcp_token:` prefix before querying `mcp_tokens` and fails closed when a `mcp_token:*` actor ID is not found in `mcp_tokens`.
  - Live HTTP `/mcp` probe verified: DB-issued `branch_br1` token returned `200` on `branch_br1` and `-32003 BRANCH_SCOPE_DENIED` (`httpStatus: 403`) on `branch_br2`, while unknown `mcp_token:unknown_999` failed closed (`CROSS_BRANCH_DENIED`).
- **Supabase Cloud Sync (`packages/sync-engine/src/supabase-config.ts`, `packages/plugin-harness/src/plugins/nexpulse-plugin.ts`, `supabase/schema.sql`):**
  - Partial/invalid env fails fast with `SUPABASE_CONFIG_INVALID`; unset env stays silently in `offline_only`; `redactSecretsFromError` (`supabase-config.ts:159,180`) prevents secret leakage; `supabase/schema.sql` enforces `CONSTRAINT nexcore_sync_records_idempotency_key_unique UNIQUE (idempotency_key)` (line 17) and `ENABLE ROW LEVEL SECURITY` + service/authenticated policies (lines 68-92).
- **NexPilot Embedded RTL Chat (`packages/nexpilot/src/chat-orchestrator.ts`, `packages/plugin-harness/src/chat-session-store.ts`, `packages/plugin-harness/src/proposal-gate.ts`, `apps/web-shell/client/src/components/Layout.tsx`):**
  - Local per-branch JSON chat storage under `<NEXCORE_HOME>/pilot-chats/<safeBranchId>/sessions.json` (`chat-session-store.ts:58,119`) with zero SQLite DDL modifications.
  - Enforces `role_ai_agent` read-only execution (`chat-orchestrator.ts:253,517`), `DRY_RUN_REQUIRED` (`proposal-gate.ts:168`), Owner PIN approval card, calm offline fallback (`chat-orchestrator.ts:447,483,557`), and fixed `52px` left icon rail (`Layout.tsx:490-493`: `data-rail-position="left"`, `w-[52px]`).

---

## 2. Axis B — Spec Completeness, Acceptance & Governance

- Verified presence and completeness of all Phase 11 artifacts:
  - `openspec/changes/phase-11-v1-readiness/proposal.md`, `design.md`, `tasks.md` (`P11-T01`..`P11-T10`, `ADR-022`, and `phase-11.{mmd,html}` checked `[x]`; sign-off and OpenSpec archive pending review closure).
  - `feature_list.json` Phase 11 entries `P11-T01` through `P11-T10`.
  - `docs/architecture/DESIGN.md`, `docs/architecture/adr/ADR-022-v1-readiness-decoupling-licensing-chat-hardware.md`, `docs/history/diagrams/phase-11.mmd`, `docs/history/diagrams/phase-11.html`, `THIRD_PARTY_NOTICES.md`, `supabase/schema.sql`, and `acceptance/phase-11/run`.

---

## 3. Non-Blocking Observations (P2)

1. **P2-1 — Synthetic static/stdio MCP actor IDs on `core.printer.*` (`packages/core/src/actions/print-actions.ts:97-123` & `packages/core/src/mcp-server.ts:441-443`):** Static `--token` (`mcp_token:static`) and local stdio (`mcp_token:local_stdio`) sessions do not have rows in `mcp_tokens` and therefore fail closed (`CROSS_BRANCH_DENIED`) in `resolvePrinterActorScope`. DB-issued tokens (`core.mcpToken.issue`) resolve branch scope properly. Failing closed preserves zero-trust IDOR protection and does not block V1.0 (browser UI and DB-issued branch tokens handle printer operations), though a later cleanup may optionally whitelist explicit local admin stdio if needed.
2. **P2-2 — Action count display between `cli.js --list --json` (`144`) and `lint-agent-parity.mjs` (`145`):** Both commands succeed (`cli.js --list --json` exits `0` with `ok: true`, and `pnpm lint:parity` passes all `145` actions); a minor cleanup can align `cli.js`'s module list so `--list --json` surfaces the same `145` count.

---

## 4. Final Sign-Off

All Phase 11 gates, live non-Vitest runtime checks, immutability checks, clean-room checks, and security-critical audits pass with **0 P0** and **0 P1** blockers. Phase 11 (`phase-11-v1-readiness`) is **APPROVED** for `acceptance/phase-11/run` execution and cryptographic sign-off (`phase-11-accepted`).
