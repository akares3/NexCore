# Third-Party Notices & Open-Source Attribution

NexCore includes clean-room TypeScript adaptations inspired by or derived from permissive open-source projects, with strict license separation:

## 1. Active Permissive Attributions (Phases 7–8 & Workspace Governance)
- **`DeepSeek Harness` (`deepseek-harness`) — MIT License** (Copyright (c) 2026 DeepSeek): Concept and pure TypeScript runtime pattern for Cordis-style reversible plugin lifecycles (`effect()` disposers), declared dependency ordering (`inject`), typed hook pipelines (`emit`, `waterfall`, `bail`), capability seams in `packages/plugin-harness/src/plugin-runtime.ts`, persistent plugin manager with `.removed/` Undo/Restore (`packages/plugin-harness/src/plugin-manager.ts`), and `creation-recommendations` plugin scaffolding.
- **`twenty-ui` (`D:\Brave Downloads\Gits\twenty/packages/twenty-ui`) — MIT License** *(strictly separated from the AGPLv3 `twenty-server`/`twenty-front` core packages per root `twenty/LICENSE`)*: Clean-room UX pattern inspiration for `NexCRM` one-click Smart Filter Chips (`الكل` / `VIP` / `غائبين > 30 يوم` / `آجل`) and Customer Timeline Side Drawer ergonomics in `Phase 8` (`apps/web-shell/client/src/pages/CustomersPage.tsx` and `@nexcore/ui` `FilterBar`/`ActivityTimeline`), implemented from scratch in TypeScript without copying AGPLv3 code or B2B deal pipelines.
- **`archify` — Apache-2.0 / MIT License** (Copyright (c) 2026 tt-a1i): Offline interactive explainer/architecture HTML layout pattern used in `docs/diagrams/phase-7.html`+, `docs/diagrams/phase-8.html`, and `docs/pitch-deck.html`.
- **`OpenSpec` (`D:\Brave Downloads\Gits\OpenSpec`) — MIT License** (Copyright (c) 2025 FISSION AI INC): Spec-driven folder schema and workflow structure (`openspec/config.yaml`, `openspec/specs/`, `openspec/changes/`, `openspec/changes/archive/`) adopted inside NexCore for AI cold-start alignment.
- **`Understand-Anything` (`D:\Brave Downloads\Gits\Understand-Anything`) — MIT License** (Copyright (c) 2026 Yuxiang Lin / Infinite Universe, Inc.): Domain knowledge-graph structure (`docs/understand/knowledge-graph.json`) and non-coder founder guided tour layout (`docs/nexcore-map.html`).

## 2. Planned Phase 9–11 Permissive Attributions (Reserved)
- **`twenty-agent-skills` inside `twenty` (`D:\Brave Downloads\Gits\twenty`) — MIT License** *(strictly separated from the AGPLv3 core server/front packages per root `twenty/LICENSE`)*: Skill manifest ergonomics reserved for `Phase 9` (`NexPilot` skills).
- **`t3code` (`D:\Brave Downloads\Gits\t3code`) — MIT License** (Copyright (c) 2026 T3 Tools Inc.): Reserved for `Phase 9` (`NexPilot` Windows shim resolution, local CLI provider orchestration, ACP/MCP bridge) and `Phase 11` (`Electron` desktop lifecycle pattern).
- **`codegraph` (`D:\Brave Downloads\Gits\codegraph`) — MIT License** (Copyright (c) 2026 Colby Mchenry): Reserved for `Phase 9` (`StdioTransport` JSON-RPC 2.0 framing, teardown watchdogs, and multi-target agent config installer).
- **`ponytail` (`D:\Brave Downloads\Gits\ponytail`) — MIT License** (Copyright (c) 2026 DietrichGebert): Reserved for `Phase 9` (`nexcore-erp` multi-agent skill bundle packaging layout).

## 3. Strict Non-Copied Clean-Room References Only (Copyleft Isolation)
- **`ERPNext` (`D:\Brave Downloads\Gits\erpnext`) — GNU GPLv3:** NO source code from ERPNext is copied or linked into NexCore; it serves strictly as an independent clean-room domain, accounting invariant, UX (`Espresso`) benchmark, and report specification reference written from scratch in TypeScript.
- **`Twenty` core server & CRM packages (`D:\Brave Downloads\Gits\twenty/packages/twenty-server`, `twenty-front`, etc.) — GNU AGPLv3:** NO AGPLv3 source code from Twenty is copied or linked into NexCore; only clean-room UX concepts (smart filter chips and customer timeline ergonomics, excluding B2B deal pipelines) are referenced and implemented from scratch in `NexCore` TypeScript UI.
