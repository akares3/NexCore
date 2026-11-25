# Phase 9 Implementation Tasks (`WP 9.1 → WP 9.6`)

> **Execution Protocol:** Execute **one Work Package (`WP`) at a time** (optimized for single-pass clarity and zero regression). Never modify `packages/database/**` or run `scripts/sign-phase.mjs`. Zero `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, `jest.mock`.

---

## `WP 9.1` — Business OS Kernel, Decoupled Catalog & `Developer PIN Gate`
- [x] Extend `packages/plugin-harness/src/types.ts` (`PluginVertical`, `PluginUiSlotKind` + `'launcher_tile'`, `PluginAvailability`, `ui_schema?`, `client_entry?`, `PluginEntitlementProvider`).
- [x] Add `'pluginEntitlement'` CapabilitySeam in `packages/plugin-harness/src/plugin-runtime.ts`.
- [x] Create `packages/plugin-harness/src/developer-gate.ts` (`LocalDeveloperPinProvider` using `Argon2id` + independent `5/10/15` lockout, zero hash exposure via API).
- [x] Decouple `nexcore.plugin.nexcrm` from `nexcore.plugin.nexcash` and add `coming_soon` catalog entries (`nexcustody`, `nexcontracting`, `nexfurniture`) in `packages/plugin-harness/src/plugin-registry.ts`.
- [x] Enforce `developer_pin` (`403 DEVELOPER_PIN_REQUIRED`) on `/api/plugins/toggle` and `/api/plugins/preset` in `apps/web-shell/src/server.ts`.
- [x] Add & pass tests `P9-T01` (decoupled `NexCash`/`NexCRM`) and `P9-T02` (`Owner PIN` blocked / `Developer PIN` accepted); run `pnpm typecheck && pnpm lint && pnpm test`.

## `WP 9.2` — Persistent External Plugin Manager & Unified Ledger Bridge
- [x] Create `packages/plugin-harness/src/plugin-manager.ts` (`installExternalPlugin`, `uninstallExternalPlugin` -> `.removed/` for `Undo`, `restoreExternalPlugin`, `listCatalogWithStatus`, isolated per-plugin store, strict `path.resolve()` traversal guard).
- [x] Register `accounting.journal.postFromPlugin` in `modules/accounting` validating active plugin status, valid GL codes, `Number.isInteger` piasters (`SUM(debit) === SUM(credit) > 0`), `idempotency_key`, and `audit_logs` source plugin metadata.
- [x] Update `THIRD_PARTY_NOTICES.md` for `deepseek-harness` (`plugin-manager`, `creation-recommendations` — MIT) clean-room attribution.
- [x] Add & pass test `P9-T03`; run `pnpm typecheck && pnpm lint && pnpm lint:boundaries && pnpm test`.

## `WP 9.3` — `NexCore OS Launcher`, Plugin Store & `Schema-Driven UI`
- [x] Extend `packages/ui/src/router.ts` (`'launcher'` `/`, `'plugins'` `/plugins`, `'plugin'` `/plugin/:pluginId`, breadcrumbs & RTL labels).
- [x] Expose Store & External Plugin endpoints in `apps/web-shell/src/server.ts` and client API helpers (`apps/web-shell/client/src/lib/`).
- [x] Create `apps/web-shell/client/src/pages/LauncherPage.tsx`, `PluginsStorePage.tsx` (Installed + Full Catalog + `Developer PIN` prompt), and `apps/web-shell/client/src/components/DynamicPluginView.tsx` (inside `PluginErrorBoundary`).
- [x] Drive `Layout.tsx`, `App.tsx`, and `Ctrl+K` `AwesomeBar` strictly from enabled plugins (disabling `NexCash` removes `/pos` and `/shifts` from UI & navigation).
- [x] Add & pass test `P9-T04`; run `pnpm --filter @nexcore/web-shell build && pnpm typecheck && pnpm lint && pnpm test`.

## `WP 9.4` — `NexPilot` Engine: Local CLI Scanner & `JSON-RPC 2.0` MCP (`ADR-015`)
- [x] Create `packages/nexpilot/` (`package.json`, `tsconfig.json`, `src/index.ts`, `src/provider-adapter.ts` with Phase 12 `local-trained-model` slot, Windows-safe `src/local-agent-scanner.ts` with sanitized subprocess env).
- [x] Upgrade `packages/core/src/mcp-server.ts` & `packages/core/src/cli.ts` (`nexcore mcp stdio` & `nexcore mcp serve`) to standard `JSON-RPC 2.0` + backward-compatible REST, branch-scoped revocable `mcp_tokens`, `403 RBAC_DENIED` on direct AI writes, and `Dry-Run + Owner PIN` execution gate.
- [x] Add & pass tests `P9-T05` and `P9-T06`; run `pnpm typecheck && pnpm lint && pnpm test`.

## `WP 9.5` — 1-Click Skills Auto-Connector & Developer Plugin Creator
- [x] Ship `packages/nexpilot/src/skills/nexcore-erp/SKILL.md` + 4 bilingual playbooks and `packages/nexpilot/src/auto-connector.ts` (timestamped config backups + clean disconnect/token revocation).
- [x] Create `packages/nexpilot/src/plugin-creator.ts` (`Developer PIN`-gated duplicate check -> `PluginCreationCard` -> scaffold bundle + `boundary-guard` check + automated test -> install/`Undo`/`Restore`).
- [x] Create `apps/web-shell/client/src/pages/PilotPage.tsx` (`Owner Copilot` tab + `Developer PIN`-gated `Developer Studio` tab).
- [x] Add & pass tests `P9-T07` and `P9-T08`; run `pnpm verify && pnpm lint:boundaries`.

## `WP 9.6` — ADRs, Offline Diagrams & Official Phase 9 Acceptance Gate
- [x] Author `docs/adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md`.
- [x] Author 100% offline `docs/diagrams/phase-9.mmd` and `docs/diagrams/phase-9.html` (zero external CDN fetches).
- [x] Append `P9-T01..P9-T08` to `feature_list.json` without modifying `Phase 0..8` entries.
- [x] Create `acceptance/phase-9/run` (`verify-signoff --phase 8`, `pnpm verify`, `pnpm docs:sync && pnpm docs:check`, `lint-forbidden.sh`, `lint-plugin-boundaries.mjs`, `Phase 0..8` non-regression, `P9-T01..P9-T08`, zero-CDN asset check, `acceptance-result.json`).

---

## Final Independent Review Gate (Forbidden for Coordinator & Builders)
- [x] Fresh Independent Reviewer (`phase9-reviewer-r4`, `Gemini 4 Neon XHigh`, NO `fork`) audited two axes (`docs/PROCESS.md` + `OWNER_VISION.md` / `ADR-015` / `ADR-020`), wrote `docs/reviews/phase-9-review.md` (`VERDICT: ACCEPTED`), ran `bash acceptance/phase-9/run` live on clean `HEAD`, and signed `phase-9-accepted` (`9a1fcf4`).
- [x] Archive `openspec/changes/phase-9-business-os-and-nexpilot/` to `openspec/changes/archive/phase-9-business-os-and-nexpilot/` and sync `openspec/specs/` + `PROJECT_STATUS.md` + Living Docs (`pnpm docs:sync && pnpm docs:check`).
