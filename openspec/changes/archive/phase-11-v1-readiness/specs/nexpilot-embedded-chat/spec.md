# Delta Specification: Embedded NexPilot RTL Chat (`ACP` + `Ollama`), Extensible Quick Prompts & Inline Owner PIN

## Added / Modified Requirements

### Requirement: Clean-Room `ACP` (`OpenCode` + `Antigravity`) + `Ollama` Streaming Engine
- `@nexcore/nexpilot` (strictly downstream of `@nexcore/plugin-harness`) SHALL provide `AcpCliProviderAdapter` (`opencode`, `agy`) reusing `resolveNpmCmdShimToNodeScript` and `sanitizeSubprocessEnv` from `local-agent-scanner.ts` (`shell: false`), and `OllamaProviderAdapter` (`/api/tags` + NDJSON `/api/chat` streaming) without any code from `OpenMausBot/enterprise/`.
- Synchronous per-branch JSON persistence (`chat-session-store.ts`, `quick-prompts.ts`) and synchronous `defineAction` handlers (`nexpilot.chat.*`, `nexpilot.quickPrompt.*`) SHALL live in `@nexcore/plugin-harness` under `<NEXCORE_HOME>/pilot-chats/<safeBranchId>/sessions.json` (`path.resolve()` containment, zero changes to the 61 SQLite tables), while async streaming `NexPilotChatOrchestrator` (`@nexcore/nexpilot`) orchestrates `POST /api/nexpilot/chat/stream` (SSE) and delegates persistence to synchronous `executeRegisteredAction`.
- A read-only Windows temp cache diagnostic (`inspectAntigravityWindowsTempCache`) SHALL surface cleanup guidance inside the `Config` tab.

### Requirement: 4-Tab `PilotPage`, Extensible Quick Prompts & Inline `Owner PIN` Card
- `packages/ui/src/router.ts` and `PilotPage.tsx` SHALL support 4 tabs (`copilot`, `proposals`, `config`, `studio` — preserving `/pilot/studio` compatibility and protected string `'ربط المساعدين ومراجعة المقترحات'`):
  1. `المساعد الذكي` (`copilot`, default): live-streaming RTL chat, per-branch conversation sidebar, engine/model selector (`OpenCode (ACP)`, `Antigravity (ACP)`, `Ollama`), calm offline-engine banner with 1-click jump to `Config` (keeping history readable), customizable Quick Prompts bar (4 business defaults + add/edit/delete/hide modal), and an inline `Owner PIN` Proposal Approval Card.
  2. `المقترحات` (`proposals`): proposals review queue.
  3. `الإعدادات (Config)` (`config`): CLI scanner/1-click connect cards + Windows Antigravity temp cache notice.
  4. `إنشاء إضافة` (`studio`): `Developer PIN` plugin studio.
- All AI chat data queries SHALL execute strictly under `role_ai_agent` (`actorType: 'ai_agent'`) scoped to the active branch, and any suggested state mutation SHALL become a `Dry-Run` proposal requiring explicit `Owner PIN` approval.

#### Scenario: Switching branches isolates NexPilot chat history and blocks cross-branch writes
- **WHEN** an owner switches active branch or requests a price/stock change in chat
- **THEN** only that branch's local chat sessions SHALL load, and the suggested change SHALL appear as an inline `Dry-Run` approval card requiring `Owner PIN` before mutating SQLite
