import type { DatabaseSync } from 'node:sqlite';
import { executeRegisteredAction } from '@nexcore/core';
import { createDryRunProposal, type DryRunProposalRecord } from '@nexcore/plugin-harness';
import { AcpCliProviderAdapter } from './acp-adapter.js';
import { OllamaProviderAdapter } from './ollama-adapter.js';
import type {
  NexPilotModelDescriptor,
  NexPilotProviderAdapter,
  NexPilotStreamChunk,
  NexPilotTurnResult,
} from './provider-adapter.js';

export type NexPilotChatEngineId = 'opencode' | 'agy' | 'ollama';

export const SUPPORTED_CHAT_ENGINES: readonly NexPilotChatEngineId[] = [
  'opencode',
  'agy',
  'ollama',
];

export function isSupportedChatEngine(engineId: string): engineId is NexPilotChatEngineId {
  return engineId === 'opencode' || engineId === 'agy' || engineId === 'ollama';
}

export interface ChatTurnHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatTurnPersistInput {
  sessionId: string;
  branchId: string;
  engineId: NexPilotChatEngineId;
  model?: string;
  userMessage: string;
  assistantMessage: string;
  proposals: readonly DryRunProposalRecord[];
  offlineEngine: boolean;
  error?: string;
  latencyMs: number;
}

export type ChatTurnRecorder = (input: ChatTurnPersistInput) => void | Promise<void>;

export interface NexPilotChatOrchestratorOptions {
  adapters?: Partial<Record<NexPilotChatEngineId, NexPilotProviderAdapter>>;
  recorder?: ChatTurnRecorder;
  defaultTimeoutMs?: number;
}

export interface NexPilotChatTurnInput {
  db: DatabaseSync;
  branchId: string;
  sessionId: string;
  engineId: string;
  prompt: string;
  model?: string;
  systemPrompt?: string;
  history?: readonly ChatTurnHistoryItem[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onChunk?: (chunk: NexPilotStreamChunk) => void;
  onProposal?: (proposal: DryRunProposalRecord) => void;
  recorder?: ChatTurnRecorder;
}

export interface NexPilotChatTurnResult {
  ok: boolean;
  offline_engine: boolean;
  engine_id: string;
  model?: string;
  assistant_text: string;
  proposals: DryRunProposalRecord[];
  proposal_errors: Array<{ action_name: string; error: string }>;
  context_sources: string[];
  error?: string;
  latency_ms: number;
}

export interface ParsedProposalSpec {
  actionName: string;
  summaryAr: string;
  payload: Record<string, unknown>;
}

const FENCED_PROPOSAL_RE = /```NEXCORE_PROPOSAL_JSON\s*([\s\S]*?)```/gi;
const TAG_PROPOSAL_RE = /<NEXCORE_PROPOSAL_JSON>\s*([\s\S]*?)<\/NEXCORE_PROPOSAL_JSON>/gi;
const INLINE_PROPOSAL_MARKER_RE = /NEXCORE_PROPOSAL_JSON\s*:\s*/gi;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSingleProposalJson(rawJson: string): ParsedProposalSpec | null {
  try {
    const parsed: unknown = JSON.parse(rawJson.trim());
    if (!isPlainObject(parsed)) {
      return null;
    }
    const rawAction =
      typeof parsed['action_name'] === 'string'
        ? parsed['action_name']
        : typeof parsed['actionName'] === 'string'
          ? parsed['actionName']
          : '';
    const actionName = rawAction.trim();
    if (!actionName) {
      return null;
    }
    const payload = parsed['payload'];
    if (!isPlainObject(payload)) {
      return null;
    }
    const rawSummary =
      typeof parsed['summary_ar'] === 'string'
        ? parsed['summary_ar']
        : typeof parsed['summaryAr'] === 'string'
          ? parsed['summaryAr']
          : '';
    const summaryAr = rawSummary.trim() || `مقترح تنفيذ ${actionName}`;
    return {
      actionName,
      summaryAr,
      payload,
    };
  } catch {
    return null;
  }
}

function extractBalancedJsonObject(text: string, startIndex: number): string | null {
  const openIdx = text.indexOf('{', startIndex);
  if (openIdx === -1) {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(openIdx, i + 1);
      }
    }
  }
  return null;
}

/**
 * Extracts structured `NEXCORE_PROPOSAL_JSON` blocks from assistant output without throwing on malformed JSON.
 */
export function extractProposalSpecs(assistantText: string): ParsedProposalSpec[] {
  const results: ParsedProposalSpec[] = [];
  const seenKeys = new Set<string>();

  const pushIfValid = (rawJson: string): void => {
    const parsed = parseSingleProposalJson(rawJson);
    if (!parsed) {
      return;
    }
    const dedupKey = `${parsed.actionName}::${JSON.stringify(parsed.payload)}`;
    if (seenKeys.has(dedupKey)) {
      return;
    }
    seenKeys.add(dedupKey);
    results.push(parsed);
  };

  for (const match of assistantText.matchAll(FENCED_PROPOSAL_RE)) {
    if (match[1]) {
      pushIfValid(match[1]);
    }
  }

  for (const match of assistantText.matchAll(TAG_PROPOSAL_RE)) {
    if (match[1]) {
      pushIfValid(match[1]);
    }
  }

  const strippedFences = assistantText
    .replace(FENCED_PROPOSAL_RE, '')
    .replace(TAG_PROPOSAL_RE, '');

  for (const match of strippedFences.matchAll(INLINE_PROPOSAL_MARKER_RE)) {
    const startAfterMarker = (match.index ?? 0) + match[0].length;
    const jsonSlice = extractBalancedJsonObject(strippedFences, startAfterMarker);
    if (jsonSlice) {
      pushIfValid(jsonSlice);
    }
  }

  return results;
}

interface BranchContextReadResult {
  summaryText: string;
  sources: string[];
}

function summarizeActionSlice(actionName: string, data: unknown): string {
  if (!isPlainObject(data)) {
    return `${actionName}: ok`;
  }
  if (actionName === 'accounting.overview.read') {
    const pnl = isPlainObject(data['pnl']) ? data['pnl'] : null;
    const revenue = pnl && typeof pnl['total_revenue_piasters'] === 'number' ? pnl['total_revenue_piasters'] : null;
    const expense = pnl && typeof pnl['total_expense_piasters'] === 'number' ? pnl['total_expense_piasters'] : null;
    const net = pnl && typeof pnl['net_profit_piasters'] === 'number' ? pnl['net_profit_piasters'] : null;
    return `accounting.overview.read: revenue_piasters=${revenue ?? 'n/a'}, expense_piasters=${expense ?? 'n/a'}, net_profit_piasters=${net ?? 'n/a'}`;
  }
  if (actionName === 'pos.order.list') {
    const orders = Array.isArray(data['orders']) ? data['orders'] : [];
    return `pos.order.list: recent_orders=${orders.length}`;
  }
  if (actionName === 'inventory.stock.branchMatrix') {
    const items = Array.isArray(data['items']) ? data['items'] : [];
    return `inventory.stock.branchMatrix: low_stock_items=${items.length}`;
  }
  if (actionName === 'core.audit.list') {
    const entries = Array.isArray(data['entries'])
      ? data['entries']
      : Array.isArray(data['logs'])
        ? data['logs']
        : [];
    return `core.audit.list: recent_entries=${entries.length}`;
  }
  return `${actionName}: available`;
}

/**
 * Reads branch-scoped context strictly through `executeRegisteredAction` as `role_ai_agent`
 * with plugin entitlement checks enabled (zero direct SQLite reads or writes).
 */
function fetchReadOnlyBranchContext(db: DatabaseSync, branchId: string): BranchContextReadResult {
  const candidates: Array<{ actionName: string; input: Record<string, unknown> }> = [
    { actionName: 'accounting.overview.read', input: { branch_id: branchId } },
    { actionName: 'pos.order.list', input: { branch_id: branchId, limit: 10 } },
    {
      actionName: 'inventory.stock.branchMatrix',
      input: { branch_id: branchId, low_stock_only: true },
    },
    { actionName: 'core.audit.list', input: { branch_id: branchId, limit: 10 } },
  ];

  const sources: string[] = [];
  const lines: string[] = [];

  for (const candidate of candidates) {
    try {
      let result;
      try {
        result = executeRegisteredAction(candidate.actionName, candidate.input, {
          db,
          actorType: 'ai_agent',
          actorId: 'ai_nexpilot',
          branchId,
          enforcePluginEntitlements: true,
        });
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        if (msg.includes('FOREIGN KEY')) {
          // If 'ai_nexpilot' service-account row is not yet present in users, keep strict ai_agent RBAC with null actorId
          result = executeRegisteredAction(candidate.actionName, candidate.input, {
            db,
            actorType: 'ai_agent',
            actorId: null,
            branchId,
            enforcePluginEntitlements: true,
          });
        } else {
          throw firstErr;
        }
      }
      sources.push(candidate.actionName);
      lines.push(`- ${summarizeActionSlice(candidate.actionName, result.data)}`);
    } catch {
      // Module not registered or plugin disabled in this branch — skip safely
    }
  }

  return {
    summaryText: lines.length > 0 ? lines.join('\n') : '- No branch context slices available.',
    sources,
  };
}

function buildEffectiveSystemPrompt(params: {
  branchId: string;
  contextSummary: string;
  callerSystemPrompt?: string;
}): string {
  const baseInstructions = [
    'أنت مساعد NexPilot الذكي داخل نظام NexCore ERP.',
    `الفرع النشط (branch_id): ${params.branchId}`,
    'قواعد الأمان الصارمة:',
    '- أنت تعمل بصلاحية قراءة فقط (role_ai_agent) ولا يمكنك تعديل قاعدة البيانات مباشرة.',
    '- عند اقتراح أي تعديل (مثل السعر أو المخزون أو قيد)، أرفق كتلة JSON صالحة بصيغة:',
    '```NEXCORE_PROPOSAL_JSON',
    '{"action_name":"<action>","summary_ar":"<وصف عربي مختصر>","payload":{...}}',
    '```',
    '- سيُحوَّل المقترح إلى مسودة فحص (Dry-Run) ولن يُنفَّذ إلا بعد إدخال PIN المالك.',
    '',
    'ملخص بيانات الفرع الحالية (قراءة فقط):',
    params.contextSummary,
  ];

  if (params.callerSystemPrompt?.trim()) {
    baseInstructions.push('', params.callerSystemPrompt.trim());
  }

  return baseInstructions.join('\n');
}

function buildConversationPrompt(
  prompt: string,
  history?: readonly ChatTurnHistoryItem[],
): string {
  if (!history || history.length === 0) {
    return prompt;
  }
  const recent = history.slice(-8);
  const formatted = recent.map((item) =>
    `${item.role === 'user' ? 'المستخدم' : 'المساعد'}: ${item.content}`,
  );
  formatted.push(`المستخدم: ${prompt}`);
  return formatted.join('\n\n');
}

function buildCalmOfflineMessage(
  adapter: NexPilotProviderAdapter,
  reason: 'not_installed' | 'needs_login' | 'unreachable',
): string {
  if (reason === 'needs_login') {
    return `المحرك (${adapter.displayNameAr}) مثبّت لكنه يحتاج تسجيل دخول أولاً. يمكنك إكمال الربط من تبويب «الإعدادات» مع بقاء محادثاتك السابقة متاحة للقراءة.`;
  }
  if (reason === 'unreachable') {
    return `تعذر الاتصال بالمحرك (${adapter.displayNameAr}) حالياً. تأكد من تشغيله أو راجع تبويب «الإعدادات» لاختيار محرك آخر، وستبقى محادثاتك السابقة متاحة للقراءة.`;
  }
  return `المحرك (${adapter.displayNameAr}) غير مثبّت أو غير جاهز حالياً على هذا الجهاز. يمكنك مراجعة حالة الربط من تبويب «الإعدادات» أو التبديل إلى محرك آخر، وستبقى محادثاتك السابقة متاحة للقراءة.`;
}

function isOfflineTurnFailure(engineId: NexPilotChatEngineId, errorMessage?: string): boolean {
  if (!errorMessage) {
    return false;
  }
  if (
    errorMessage.startsWith('AGENT_NOT_INSTALLED') ||
    errorMessage.startsWith('OLLAMA_UNAVAILABLE_OR_NO_MODELS') ||
    errorMessage.startsWith('OLLAMA_CONNECTION_ERROR') ||
    errorMessage.includes('ENOENT') ||
    errorMessage.includes('ECONNREFUSED')
  ) {
    return true;
  }
  return engineId === 'ollama' && errorMessage.startsWith('TIMEOUT:');
}

/**
 * Embedded NexPilot chat orchestrator strictly scoped in Phase 11 to Unified `ACP` (`opencode`, `agy`)
 * and local `ollama`, enforcing `role_ai_agent` read-only context and `Dry-Run + Owner PIN` proposals.
 */
export class NexPilotChatOrchestrator {
  private readonly adapters: Record<NexPilotChatEngineId, NexPilotProviderAdapter>;
  private readonly recorder?: ChatTurnRecorder;
  private readonly defaultTimeoutMs: number;

  public constructor(options?: NexPilotChatOrchestratorOptions) {
    this.adapters = {
      opencode: options?.adapters?.opencode ?? new AcpCliProviderAdapter('opencode'),
      agy: options?.adapters?.agy ?? new AcpCliProviderAdapter('agy'),
      ollama: options?.adapters?.ollama ?? new OllamaProviderAdapter(),
    };
    this.recorder = options?.recorder;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 45_000;
  }

  public getAdapter(engineId: NexPilotChatEngineId): NexPilotProviderAdapter {
    return this.adapters[engineId];
  }

  public async listModels(engineId: string): Promise<NexPilotModelDescriptor[]> {
    if (!isSupportedChatEngine(engineId)) {
      return [];
    }
    const adapter = this.adapters[engineId];
    if (!adapter.listModels) {
      return [];
    }
    try {
      return await adapter.listModels();
    } catch {
      return [];
    }
  }

  public async runChatTurn(input: NexPilotChatTurnInput): Promise<NexPilotChatTurnResult> {
    const start = Date.now();
    const effectiveRecorder = input.recorder ?? this.recorder;

    if (!isSupportedChatEngine(input.engineId)) {
      const unsupportedErr = `UNSUPPORTED_CHAT_ENGINE: '${input.engineId}' is not supported in Phase 11 chat (allowed: opencode, agy, ollama)`;
      input.onChunk?.({ type: 'error', error: unsupportedErr });
      input.onChunk?.({ type: 'done' });
      return {
        ok: false,
        offline_engine: false,
        engine_id: input.engineId,
        model: input.model,
        assistant_text: '',
        proposals: [],
        proposal_errors: [],
        context_sources: [],
        error: unsupportedErr,
        latency_ms: Date.now() - start,
      };
    }

    const engineId = input.engineId;
    const adapter = this.adapters[engineId];

    // Pre-check ACP CLI installation & auth before running turn
    if (engineId === 'opencode' || engineId === 'agy') {
      const detection = adapter.detect();
      if (!detection.installed) {
        const calmText = buildCalmOfflineMessage(adapter, 'not_installed');
        const offlineCode = `ENGINE_OFFLINE: ${engineId} is not installed`;
        const latencyMs = Date.now() - start;
        if (effectiveRecorder) {
          await effectiveRecorder({
            sessionId: input.sessionId,
            branchId: input.branchId,
            engineId,
            model: input.model,
            userMessage: input.prompt,
            assistantMessage: calmText,
            proposals: [],
            offlineEngine: true,
            error: offlineCode,
            latencyMs,
          });
        }
        input.onChunk?.({ type: 'error', error: offlineCode, text: calmText });
        input.onChunk?.({ type: 'done' });
        return {
          ok: false,
          offline_engine: true,
          engine_id: engineId,
          model: input.model,
          assistant_text: calmText,
          proposals: [],
          proposal_errors: [],
          context_sources: [],
          error: offlineCode,
          latency_ms: latencyMs,
        };
      }

      const auth = adapter.checkAuthStatus();
      if (auth.status === 'needs_login' || auth.status === 'not_installed') {
        const reason = auth.status === 'needs_login' ? 'needs_login' : 'not_installed';
        const calmText = buildCalmOfflineMessage(adapter, reason);
        const offlineCode = `ENGINE_OFFLINE: ${engineId} (${auth.status})`;
        const latencyMs = Date.now() - start;
        if (effectiveRecorder) {
          await effectiveRecorder({
            sessionId: input.sessionId,
            branchId: input.branchId,
            engineId,
            model: input.model,
            userMessage: input.prompt,
            assistantMessage: calmText,
            proposals: [],
            offlineEngine: true,
            error: offlineCode,
            latencyMs,
          });
        }
        input.onChunk?.({ type: 'error', error: offlineCode, text: calmText });
        input.onChunk?.({ type: 'done' });
        return {
          ok: false,
          offline_engine: true,
          engine_id: engineId,
          model: input.model,
          assistant_text: calmText,
          proposals: [],
          proposal_errors: [],
          context_sources: [],
          error: offlineCode,
          latency_ms: latencyMs,
        };
      }
    }

    // Fetch read-only branch context strictly as role_ai_agent
    const branchContext = fetchReadOnlyBranchContext(input.db, input.branchId);
    const systemPrompt = buildEffectiveSystemPrompt({
      branchId: input.branchId,
      contextSummary: branchContext.summaryText,
      callerSystemPrompt: input.systemPrompt,
    });
    const composedPrompt = buildConversationPrompt(input.prompt, input.history);
    const timeoutMs = input.timeoutMs ?? this.defaultTimeoutMs;

    let turnResult: NexPilotTurnResult;
    if (adapter.streamTurn) {
      turnResult = await adapter.streamTurn({
        prompt: composedPrompt,
        systemPrompt,
        branchId: input.branchId,
        model: input.model,
        timeoutMs,
        signal: input.signal,
        onDelta: (delta) => {
          if (delta) {
            input.onChunk?.({ type: 'delta', text: delta });
          }
        },
      });
    } else {
      turnResult = await adapter.runTurn({
        prompt: composedPrompt,
        systemPrompt,
        branchId: input.branchId,
        model: input.model,
        timeoutMs,
        signal: input.signal,
      });
      if (turnResult.ok && turnResult.outputText) {
        input.onChunk?.({ type: 'delta', text: turnResult.outputText });
      }
    }

    if (!turnResult.ok && isOfflineTurnFailure(engineId, turnResult.error)) {
      const calmText = buildCalmOfflineMessage(
        adapter,
        engineId === 'ollama' ? 'unreachable' : 'not_installed',
      );
      const offlineCode = turnResult.error ?? `ENGINE_OFFLINE: ${engineId}`;
      const latencyMs = Date.now() - start;
      if (effectiveRecorder) {
        await effectiveRecorder({
          sessionId: input.sessionId,
          branchId: input.branchId,
          engineId,
          model: input.model,
          userMessage: input.prompt,
          assistantMessage: calmText,
          proposals: [],
          offlineEngine: true,
          error: offlineCode,
          latencyMs,
        });
      }
      input.onChunk?.({ type: 'error', error: offlineCode, text: calmText });
      input.onChunk?.({ type: 'done' });
      return {
        ok: false,
        offline_engine: true,
        engine_id: engineId,
        model: input.model,
        assistant_text: calmText,
        proposals: [],
        proposal_errors: [],
        context_sources: branchContext.sources,
        error: offlineCode,
        latency_ms: latencyMs,
      };
    }

    const assistantText = turnResult.outputText;
    const proposals: DryRunProposalRecord[] = [];
    const proposalErrors: Array<{ action_name: string; error: string }> = [];

    if (assistantText) {
      const specs = extractProposalSpecs(assistantText);
      for (const spec of specs) {
        try {
          const proposal = createDryRunProposal(input.db, {
            branchId: input.branchId,
            actionName: spec.actionName,
            payload: spec.payload,
            proposedByAgentId: engineId,
            summaryAr: spec.summaryAr,
          });
          proposals.push(proposal);
          input.onProposal?.(proposal);
          input.onChunk?.({
            type: 'proposal',
            text: JSON.stringify(proposal),
          });
        } catch (err) {
          const errMessage = err instanceof Error ? err.message : String(err);
          proposalErrors.push({
            action_name: spec.actionName,
            error: errMessage,
          });
          input.onChunk?.({
            type: 'error',
            error: `PROPOSAL_REJECTED (${spec.actionName}): ${errMessage}`,
          });
        }
      }
    }

    if (!turnResult.ok && turnResult.error) {
      input.onChunk?.({ type: 'error', error: turnResult.error });
    }

    const latencyMs = Date.now() - start;
    if (effectiveRecorder) {
      await effectiveRecorder({
        sessionId: input.sessionId,
        branchId: input.branchId,
        engineId,
        model: input.model,
        userMessage: input.prompt,
        assistantMessage: assistantText,
        proposals,
        offlineEngine: false,
        error: turnResult.error,
        latencyMs,
      });
    }

    input.onChunk?.({ type: 'done' });

    return {
      ok: turnResult.ok,
      offline_engine: false,
      engine_id: engineId,
      model: input.model,
      assistant_text: assistantText,
      proposals,
      proposal_errors: proposalErrors,
      context_sources: branchContext.sources,
      error: turnResult.error,
      latency_ms: latencyMs,
    };
  }
}
