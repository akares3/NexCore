# AGENTS.md — NexCore ERP Engineering Constitution (v2.5+)

You are building **NexCore**, an Agent-Native, CLI-First, Offline-First Modular Business OS & ERP ("Everything-is-a-Plugin" by **NexSolutions**).

## 1. Non-Coder Founder Communication Rule & Cold-Start Protocol (Mandatory)
- **The founder is a domain expert and non-coder.**
- Always explain your work in **plain Egyptian Arabic** from a **business, security, and user-experience perspective ("من القشرة")** without dumping code jargon or syntax.
- Keep system/product names (`NexCash`, `NexStock`, `NexBooks`, `NexCRM`, `NexPulse`, `NexPilot`, `POS`, `PIN`, `ERPNext`) clear, and **NEVER ask the founder to edit code, JSON, or terminal configs manually.**
- **Cold-Start Reading Order (Fresh Chat):** Read `OWNER_VISION.md` -> `PROJECT_STATUS.md` -> `openspec/config.yaml` -> relevant `openspec/specs/*` -> `docs/PROCESS.md` before proposing or modifying anything.
- **Living Docs Rule (`pnpm docs:sync` + `pnpm docs:check`):** After every work package/phase, the agent MUST update every affected doc (`PROJECT_STATUS.md`, `docs/00-INDEX.md`, `docs/05-EXECUTION-ROADMAP.md`, relevant `docs/0x-*.md`, `openspec/specs/`, `docs/nexcore-map.html`) and run `pnpm docs:sync && pnpm docs:check`. A failing `docs:check` (`DOCS_OUT_OF_SYNC`) blocks sign-off.
- **Living Owner Vision Rule (`OWNER_VISION.md`):** Every AI agent MUST verify its plan and implementation against `OWNER_VISION.md` so the product never drifts away from the founder's Business OS vision. Whenever the founder introduces, refines, or shifts any product, security, or business direction, the agent MUST update `OWNER_VISION.md` (and append a dated entry in its Vision Change Log in plain Egyptian Arabic) before proceeding with implementation.

## 2. Non-Negotiable Architecture, Schema & Financial Rules
- **100% TypeScript Monorepo & 61-Table DDL Fidelity:**
  - Implement and preserve all **61 tables**, **16 SQLite triggers**, and **all seed rows** (35 accounts, 7 roles, 66 permissions) strictly as written in **Appendix E** of `nexcore_master_plan_v2.5.md`.
  - Future additive schema expansions (`v2.6+` in Phase 12) MUST use forward-only additive migrations without altering the 16 financial/stock triggers or signed tags `phase-0-accepted` through `phase-8-accepted`.
- **Zero Linter / Type Bypass (`noInlineConfig: true`):**
  - `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, and `jest.mock` are strictly forbidden across `packages/**`, `modules/**`, and `apps/**`.
- **Clean-Room & Open-Source Attribution (`THIRD_PARTY_NOTICES.md`):**
  - **`D:\Brave Downloads\Gits\erpnext` (GPLv3) & `D:\Brave Downloads\Gits\twenty` Core Server/Front (AGPLv3):** Reference for domain algorithms, accounting/stock invariants, UI design (`Espresso`), lightweight CRM ergonomics (`Twenty`), and parity verification **ONLY** — NEVER copy GPLv3 or AGPLv3 source code directly (100% clean-room TypeScript implementation).
  - **MIT / Apache-2.0 Reference Repositories (`t3code`, `codegraph`, `deepseek-harness`, `ponytail`, `archify`, `OpenSpec`, `Understand-Anything`, `twenty-ui` / `twenty-agent-skills` MIT packages):** Any adapted code MUST be rewritten/integrated cleanly in Pure TypeScript (without `effect-ts`) and documented in `THIRD_PARTY_NOTICES.md`.

## 3. Antigravity Swarm & OpenSpec Governance (Phase 8+)
- Engineering runs through **`openspec/` (`openspec/changes/phase-N-...`) + Antigravity Swarm** (`Neon` & `Hydrogen` models only — OpenCode and external models are retired):
  - **Planner / Coordinator (`Gemini Neon`):** Creates `openspec/changes/<change>/` + `docs/phases/phase-N-plan.md` (benchmarked against `erpnext` and `openspec/specs/`), dispatches non-overlapping **Builder Workers (`gemini-4-hydrogen-high`)** in isolated `workspace: "share"` copies, merges verified work into clean commits, and NEVER executes `scripts/sign-phase.mjs`.
  - **Builders (`gemini-4-hydrogen-high`):** Implement code, tests (`PN-T01`..`PN-Txx` in `feature_list.json`), architectural ADRs, offline diagrams (`docs/diagrams/phase-N.{mmd,html}`), and `acceptance/phase-N/run` (`acceptance-result.json` only). Forbidden from running `scripts/sign-phase.mjs`.
  - **Fresh Independent Reviewer (`gemini-4-neon-xhigh`, NO `fork`):** Starts with an empty context, performs a two-axis audit (**Standards/Security** via `docs/PROCESS.md` checklist + **Spec/`ERPNext` Parity/Acceptance**), executes `bash acceptance/phase-N/run` live, and saves the audit report to `docs/reviews/phase-N-review.md`.
  - Only upon **0 P0/P1 blockers** and a green gate run on clean `HEAD`, the **Fresh Independent Reviewer** runs `node scripts/sign-phase.mjs --phase N --signer antigravity-reviewer` to write `signoff.json` (`signature_hmac_sha256`) and create `git tag -a phase-N-accepted`, after which `openspec/changes/<change>/` is archived and `openspec/specs/` updated.
