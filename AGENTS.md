# AGENTS.md — NexCore ERP Engineering Constitution (v2.5+)

You are building **NexCore**, an Agent-Native, CLI-First, Offline-First Modular Business OS & ERP ("Everything-is-a-Plugin" by **NexSolutions**).

## 1. Non-Coder Founder Communication Rule & Cold-Start Protocol (Mandatory)
- **The founder is a domain expert and non-coder.**
- Always explain your work in **plain Egyptian Arabic** from a **business, security, and user-experience perspective ("من القشرة")** without dumping code jargon or syntax.
- Keep system/product names (`NexCash`, `NexStock`, `NexBooks`, `NexCRM`, `NexPulse`, `NexPilot`, `POS`, `PIN`, `ERPNext`) clear, and **NEVER ask the founder to edit code, JSON, or terminal configs manually.**
- **Cold-Start Reading Order (Fresh Chat):** Read `OWNER_VISION.md` -> `AGENTS.md` -> `PROJECT_STATUS.md` -> `openspec/config.yaml` -> relevant `openspec/specs/*` -> `docs/architecture/PROCESS.md` before proposing or modifying anything.
- **Single Source of Truth & Living Docs (`pnpm docs:sync` + `pnpm docs:check`):**
  - 5 root entrypoints have strictly non-overlapping roles (`README.md`, `OWNER_VISION.md`, `AGENTS.md`, `PROJECT_STATUS.md`, `openspec/`), and `docs/` is organized cleanly into `docs/business/`, `docs/architecture/`, and `docs/history/`.
  - After every work package/phase, update affected docs (`PROJECT_STATUS.md`, `docs/00-INDEX.md`, `docs/architecture/*`, `docs/business/*`, `openspec/specs/`) and run `pnpm docs:sync && pnpm docs:check`. A failing `docs:check` (`DOCS_OUT_OF_SYNC`) blocks sign-off.
- **Living Owner Vision Rule (`OWNER_VISION.md`):** Every AI agent MUST verify its plan and implementation against `OWNER_VISION.md` so the product never drifts away from the founder's Business OS vision. Whenever the founder introduces, refines, or shifts any product, security, or business direction, the agent MUST update `OWNER_VISION.md` (and append a dated entry in its Vision Change Log in plain Egyptian Arabic) before proceeding with implementation.

## 2. Non-Negotiable Architecture, Schema & Financial Rules
- **100% TypeScript Monorepo & 61-Table DDL Fidelity:**
  - Implement and preserve all **61 tables**, **16 SQLite triggers**, and **all seed rows** (35 accounts, 7 roles, 66 permissions) strictly as written in **Appendix E** of `nexcore_master_plan_v2.5.md`.
  - Future additive schema expansions (`v2.6+` in `Phase 13 / V2.1`, post-V1.0 launch) MUST use forward-only additive migrations without altering the 16 financial/stock triggers or signed tags `phase-0-accepted` through `phase-10-accepted` (keeping all 61 tables + 16 triggers immutable through V1.0 `Phase 11` and `Phase 12`).
- **Perpetual Inventory (`Stock-vs-GL Parity`) & Closed-Period Protection:**
  - Every stock-value-changing operation (`inventory.stock.opening`, `recordWaste`, `reconcile`, purchases, transfers shortage, POS sales/refunds) MUST post balanced atomic double-entry GL lines in integer `piasters` and reject writes into closed accounting periods.
- **Zero Linter / Type Bypass (`noInlineConfig: true`):**
  - `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, and `jest.mock` are strictly forbidden across `packages/**`, `modules/**`, and `apps/**`.
- **Unbreakable Agent-Native / Everything-CLI Parity (`scripts/lint-agent-parity.mjs`) & Plugin Boundaries (`scripts/lint-plugin-boundaries.mjs`):**
  - Every UI read/list/report or write operation in `apps/web-shell` (kernel + server plugins) MUST be backed by a registered `defineAction` so Web, CLI, and MCP share 100% identical capabilities, RBAC, branch isolation, and `403 PLUGIN_DISABLED` locks. Bypassing `defineAction` with direct Web Shell SQL writes is an automatic **P0 Blocker**.
- **True `Everything-is-a-Plugin` Runtime & Client Registry:**
  - Server plugins run on `NexCorePluginRuntime` with real `CapabilitySeam` providers (`sessionStore`, `pluginEntitlement`, `cloudSyncTransport`, `printTransport`, `nexpilotProvider`), decoupled runtime hooks, and strict `403 PLUGIN_DISABLED` enforcement across Server and MCP.
  - Client sector pages load lazily through `ClientPluginRegistry` (`React.lazy` + `PluginErrorBoundary`) with zero static sector imports in `App.tsx`.
- **Strict UX Microcopy & Full Bilingual (`AR`/`EN`) Stability:**
  - All UI copy MUST be concise and action-oriented (1–3 words maximum on buttons; zero explanatory sentences inside buttons, badges, or placeholders; zero code jargon; zero mixed Arabic+English clutter).
  - Every UI screen and error translation MUST support both `AR` and `EN` via the offline i18n dictionary while keeping spatial layout geometry (including the `52px` Slim Left Icon Rail on the LEFT) 100% fixed across language switches.
- **Clean-Room & Open-Source Attribution (`THIRD_PARTY_NOTICES.md`):**
  - **`D:\Brave Downloads\Gits\erpnext` (GPLv3) & `D:\Brave Downloads\Gits\twenty` Core Server/Front (AGPLv3):** Reference for domain algorithms, accounting/stock invariants, UI design (`Espresso`), lightweight CRM ergonomics (`Twenty`), and parity verification **ONLY** — NEVER copy GPLv3 or AGPLv3 source code directly (100% clean-room TypeScript implementation).
  - **MIT / Apache-2.0 Reference Repositories (`t3code`, `OpenMausBot` Apache-2.0 core outside `enterprise/`, `codegraph`, `deepseek-harness`, `ponytail`, `archify`, `OpenSpec`, `Understand-Anything`, `twenty-ui` / `twenty-agent-skills` MIT packages):** Any adapted code MUST be rewritten/integrated cleanly in Pure TypeScript (without `effect-ts`, never copying `OpenMausBot/enterprise/` or trademarks) and documented in `THIRD_PARTY_NOTICES.md`.

## 3. Antigravity Swarm & OpenSpec Governance (Phase 8+)
- Engineering runs through **`openspec/` (`openspec/changes/phase-N-...`) + Antigravity Swarm** (`Neon` & `Hydrogen` models only — OpenCode and external models are retired; no more duplicate `docs/phases/phase-N-plan.md` files from Phase 10 onward):
  - **Pre-Build Gate 1 — `Clarify` (Spec-Kit pattern):** Before freezing a phase proposal, ask the founder 3–5 concise, decisive questions in plain Egyptian Arabic to resolve business/UX ambiguities.
  - **Pre-Build Gate 2 — `Goldfish Pre-Code Review` (Elephant-Goldfish pattern, NO `fork`):** Before dispatching Builders, a fresh empty-context reviewer audits `openspec/changes/<change>/` on 3 filters: (1) Simplicity & anti-bloat, (2) Spec completeness with zero hidden assumptions, (3) Full alignment with `Everything-is-a-Plugin`, Agent-Native parity, and Perpetual Inventory.
  - **Planner / Coordinator (`Gemini Neon`):** Creates `openspec/changes/<change>/` (benchmarked against `erpnext` and `openspec/specs/`), completes `Clarify` + `Goldfish Pre-Code Review`, dispatches non-overlapping **Builder Workers (`gemini-4-hydrogen-high`)** in isolated `workspace: "share"` copies, merges verified work into clean commits, and NEVER executes `scripts/sign-phase.mjs`.
  - **Builders (`gemini-4-hydrogen-high`):** Implement code, tests (`PN-T01`..`PN-Txx` in `feature_list.json`), architectural ADRs (`docs/architecture/adr/`), offline diagrams (`docs/history/diagrams/phase-N.{mmd,html}`), and `acceptance/phase-N/run` (`acceptance-result.json` only). Forbidden from running `scripts/sign-phase.mjs`.
  - **Fresh Independent Reviewer (`gemini-4-neon-xhigh`, NO `fork`):** Starts with an empty context, performs a two-axis audit (**Standards/Security** via `docs/architecture/PROCESS.md` checklist + **Spec/`ERPNext` Parity/Acceptance**), executes `bash acceptance/phase-N/run` live, and saves the audit report to `docs/history/reviews/phase-N-review.md`.
  - Only upon **0 P0/P1 blockers** and a green gate run on clean `HEAD`, the **Fresh Independent Reviewer** runs `node scripts/sign-phase.mjs --phase N --signer antigravity-reviewer` to write `signoff.json` (`signature_hmac_sha256`) and create `git tag -a phase-N-accepted`, after which `openspec/changes/<change>/` is archived and `openspec/specs/` updated.
