# Third-Party Notices & Open-Source Attribution

NexCore includes clean-room TypeScript adaptations inspired by or derived from permissive open-source projects, with full license compliance:

## 1. DeepSeek Harness (`deepseek-harness`) — Phase 7
- **License:** MIT License
- **Copyright:** Copyright (c) 2026 DeepSeek
- **Scope in NexCore:** Concept and pure TypeScript runtime pattern for Cordis-style reversible plugin lifecycles (`effect()` disposers), declared dependency ordering (`inject`), typed hook pipelines (`emit`, `waterfall`, `bail`), and capability seams in `packages/plugin-harness/src/plugin-runtime.ts`.

## 2. Planned Phase 9–11 Attributions (Reserved)
- **`t3code`** (MIT License, Copyright (c) 2026 T3 Tools Inc.) — Reserved for Phase 9 (`NexPilot` Windows shim resolution, local CLI provider orchestration, ACP/MCP bridge) and Phase 11 (`Electron` desktop lifecycle pattern).
- **`codegraph`** (MIT License, Copyright (c) 2026 Colby Mchenry) — Reserved for Phase 9 (`StdioTransport` JSON-RPC 2.0 framing, teardown watchdogs, and multi-target agent config installer).
- **`ponytail`** (MIT License, Copyright (c) 2026 DietrichGebert) — Reserved for Phase 9 (`nexcore-erp` multi-agent skill bundle packaging layout).
- **`archify`** (Apache-2.0 / MIT License, Copyright (c) 2026 tt-a1i) — Offline interactive explainer/architecture HTML layout pattern used in `docs/diagrams/phase-7.html`+.

## 3. Non-Copied Clean-Room Reference Only
- **`ERPNext` (`D:\Brave Downloads\Gits\erpnext`)** is licensed under **GNU GPLv3**. NO source code from ERPNext is copied or linked into NexCore; it serves strictly as an independent domain, accounting invariant, UX pattern, and report specification reference written from scratch in TypeScript.
