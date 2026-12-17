# AGENTS.md — NexCore Engineering Router

You build **NexCore**, an Offline-First, Agent-Native, `Everything-is-a-Plugin` Business OS & ERP by **NexSolutions**.

## Founder Communication
- The founder is a non-coder domain expert. Explain work in **plain Egyptian Arabic** from a business, security, and UX perspective ("من القشرة").
- Keep product names (`NexCash`, `NexStock`, `NexBooks`, `NexCRM`, `NexPulse`, `NexReports`, `NexPilot`, `POS`, `PIN`, `ERPNext`) intact.
- Handle all code, config, JSON, and terminal edits yourself; never ask the founder to edit files or run commands manually.

## Context Pointers (Load Only What Your Branch Needs)
- [`OWNER_VISION.md`](./OWNER_VISION.md) — **Always read first in a fresh chat.** Product, business, security, and launch compass. Update it (with a dated Arabic entry in its Vision Change Log) whenever the founder shifts product or business direction.
- [`PROJECT_STATUS.md`](./PROJECT_STATUS.md) — **Always read in a fresh chat.** Current verified baseline (`phase-0-accepted` → `phase-14-accepted`) and the immediate next step.
- [`openspec/specs/`](./openspec/specs/) — **Read the matching domain spec before editing behavior.** Literal source of truth for every system capability.
- [`docs/architecture/PROCESS.md`](./docs/architecture/PROCESS.md) — **Read ONLY when entering the Protected Track.** Full `OpenSpec + Clarify + Swarm + Fresh Independent Reviewer + Sign-Off` procedure.
- [`docs/business/ROADMAP-AND-BACKLOG.md`](./docs/business/ROADMAP-AND-BACKLOG.md) — **Read ONLY when discussing post-`.exe` features or `NexPilot v2`.** Deferred roadmap and backlog outside strict gate checks.

## Two-Track Decision Tree

Choose the track before planning or editing:

### 1. Protected Track (`Safe-Default`)
**Enter immediately** if the task touches ANY of:
1. Database schema or migrations (`packages/database`, DDL, triggers, seeds)
2. Accounting, GL entries, taxes (`VAT`), periods, or financial reports
3. Inventory valuation, moving-average costing, or stock-to-GL flows
4. Auth, RBAC, `PIN` (`Owner PIN` / `Developer PIN`), sessions, or licensing
5. Plugin security boundaries, `403 PLUGIN_DISABLED`, or `defineAction` parity

- **Safe-Default Rule:** If there is even **1% doubt** whether a change touches any area above, enter **Protected Track** immediately.
- **Action:** Read [`docs/architecture/PROCESS.md`](./docs/architecture/PROCESS.md) and [`openspec/config.yaml`](./openspec/config.yaml), then follow every step through `pnpm gate:full` and independent sign-off.

### 2. Fast Track
**Use ONLY** for UI/UX adjustments, documentation, tests, tooling, or operational fixes that stay completely outside the 5 Protected areas.
- Skip `openspec/changes/`, `ADR`, `signoff.json`, and git tags.
- **Done criteria:** Implement the change → add or update automated tests → run `pnpm gate:fast` until exit `0` → update the exact affected line in `openspec/specs/` (if feature behavior changed) and one line in `PROJECT_STATUS.md`.

## Non-Negotiable Guardrails
- **Immutable Baseline (`phase-0-accepted` → `phase-14-accepted`):** Keep all 61 base SQLite tables, 16 triggers, 35 original accounts, 7 roles, 66 base permissions, `v2.6`/`v2.7` additive tables (`user_version = 4`), `acceptance/**`, and signed tags intact. Future schema growth uses forward-only additive migrations without altering the 16 triggers.
- **Stock-vs-GL Parity & Closed Periods:** Every stock-value change posts balanced atomic double-entry GL lines in integer `piasters` (`SUM(debit) === SUM(credit)`) and rejects writes into closed periods.
- **Strict TypeScript (`noInlineConfig: true`):** Write strict typed code across `packages/**`, `modules/**`, `apps/**`, and `e2e/**`. Never use `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, or `jest.mock`.
- **Agent-Native Parity & Plugin Boundaries:** Route every Web Shell read/write through registered `defineAction` handlers so Web, CLI, and MCP share identical RBAC, branch isolation, and `403 PLUGIN_DISABLED` enforcement (`pnpm lint:parity` & `pnpm lint:boundaries`). Load client plugins lazily via `ClientPluginRegistry`.
- **Bilingual Concise UI:** Keep buttons to 1–3 action words with zero code jargon, full offline `AR`/`EN` coverage, and fixed spatial layout (`52px` Slim Left Icon Rail always on the left).
- **Windows Offline-First:** Use `path.join()` / `path.resolve()` and keep all runtime UI/docs 100% offline with zero external CDN dependencies.
- **Clean-Room Licensing:** Use `D:\Brave Downloads\Gits\erpnext` (GPLv3) and `D:\Brave Downloads\Gits\twenty` core (AGPLv3) for domain logic and parity verification only — write 100% clean-room TypeScript with zero copied code. Never copy `OpenMausBot/enterprise/`. Log MIT/Apache-2.0 adaptations in `THIRD_PARTY_NOTICES.md`.
- **`NexPilot` Freeze:** Keep `NexPilot` code untouched in its stable state until after `NexCore-Setup.exe` launches (post-`.exe` work is tracked in [`docs/business/ROADMAP-AND-BACKLOG.md`](./docs/business/ROADMAP-AND-BACKLOG.md)).

## Mandatory Session-End Check
After completing the session goal and passing its required gate (`pnpm gate:fast` or `pnpm gate:full`), end your reply by asking the founder:
> «هل تريد تشغيل جولة فحص استكشافي سريعة بالمتصفح الحي على التعديلات التي أنجزناها؟»
