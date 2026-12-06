import type { DatabaseSync } from 'node:sqlite';
import { executeRegisteredAction } from '@nexcore/core';
import {
  PilotUserMemoryStore,
  createDryRunProposal,
  resolveUserNexPilotPolicy,
  type DryRunProposalRecord,
  type UserNexPilotPolicy,
} from '@nexcore/plugin-harness';
import { AcpCliProviderAdapter } from './acp-adapter.js';
import { OllamaProviderAdapter } from './ollama-adapter.js';
import { OpenAiCompatibleProviderAdapter } from './openai-compatible-adapter.js';
import { buildNexPilotPersonaPrompt } from './persona-prompt.js';
import { NexPilotPriorityQueue, type PriorityLevel } from './priority-queue.js';
import type {
  NexPilotModelDescriptor,
  NexPilotProviderAdapter,
  NexPilotStreamChunk,
  NexPilotTurnResult,
} from './provider-adapter.js';

export type NexPilotChatEngineId = 'opencode' | 'agy' | 'ollama' | 'direct-api';

export const SUPPORTED_CHAT_ENGINES: readonly NexPilotChatEngineId[] = [
  'opencode',
  'agy',
  'ollama',
  'direct-api',
];

export function isSupportedChatEngine(engineId: string): engineId is NexPilotChatEngineId {
  return (
    engineId === 'opencode' ||
    engineId === 'agy' ||
    engineId === 'ollama' ||
    engineId === 'direct-api'
  );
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
  maxConcurrency?: number;
  maxQueueSize?: number;
  nexcoreHome?: string;
}

export interface NexPilotChatTurnInput {
  db: DatabaseSync;
  branchId: string;
  sessionId: string;
  engineId: string;
  prompt: string;
  actorUserId?: string;
  priority?: PriorityLevel;
  allowFallback?: boolean;
  nexcoreHome?: string;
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
 * intersected with caller `subjectUserId` (zero direct SQLite reads or writes).
 */
function fetchReadOnlyBranchContext(
  db: DatabaseSync,
  branchId: string,
  subjectUserId?: string,
): BranchContextReadResult {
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
          subjectUserId: subjectUserId ?? null,
          branchId,
          enforcePluginEntitlements: true,
        });
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        if (msg.includes('FOREIGN KEY')) {
          result = executeRegisteredAction(candidate.actionName, candidate.input, {
            db,
            actorType: 'ai_agent',
            actorId: null,
            subjectUserId: subjectUserId ?? null,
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
      // Module not registered, RBAC intersection denied, or plugin disabled — skip safely
    }
  }

  return {
    summaryText: lines.length > 0 ? lines.join('\n') : '- No branch context slices available.',
    sources,
  };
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
    errorMessage.startsWith('PROVIDER_CLI_PROTOCOL_ERROR') ||
    errorMessage.startsWith('DIRECT_API_NOT_CONFIGURED') ||
    errorMessage.startsWith('DIRECT_API_NETWORK_ERROR') ||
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
 * Embedded Hybrid NexPilot chat orchestrator supporting Unified `ACP` (`opencode`, `agy`),
 * local `ollama`, and AES-256-GCM Direct HTTP API (`direct-api`), enforcing Owner-only defaults
 * with 2 independent per-user toggles, 5-slot priority queueing, RBAC intersection, and Dry-Run + PIN proposals.
 */
export class NexPilotChatOrchestrator {
  private readonly adapters: Record<NexPilotChatEngineId, NexPilotProviderAdapter>;
  private readonly recorder?: ChatTurnRecorder;
  private readonly defaultTimeoutMs: number;
  private readonly queue: NexPilotPriorityQueue;

  public constructor(options?: NexPilotChatOrchestratorOptions) {
    this.adapters = {
      opencode: options?.adapters?.opencode ?? new AcpCliProviderAdapter('opencode'),
      agy: options?.adapters?.agy ?? new AcpCliProviderAdapter('agy'),
      ollama: options?.adapters?.ollama ?? new OllamaProviderAdapter(),
      'direct-api':
        options?.adapters?.['direct-api'] ??
        new OpenAiCompatibleProviderAdapter({ nexcoreHome: options?.nexcoreHome }),
    };
    this.recorder = options?.recorder;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 180_000;
    this.queue = new NexPilotPriorityQueue(
      options?.maxConcurrency ?? 5,
      options?.maxQueueSize ?? 5,
    );
  }

  public canAcceptTurn(): boolean {
    return this.queue.canAccept();
  }

  public getAdapter(engineId: NexPilotChatEngineId): NexPilotProviderAdapter {
    return this.adapters[engineId];
  }

  public getQueueStats(): ReturnType<NexPilotPriorityQueue['getStats']> {
    return this.queue.getStats();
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

  private resolveEngineSelection(
    requestedEngineId: string,
    policy: UserNexPilotPolicy | null,
  ): { ok: true; engineId: NexPilotChatEngineId } | { ok: false; error: string } {
    if (requestedEngineId === 'auto') {
      const canDirect = policy ? policy.allow_direct_api : true;
      const canCli = policy ? policy.allow_cli_agent : true;
      if (canDirect && this.adapters['direct-api'].detect().installed) {
        return { ok: true, engineId: 'direct-api' };
      }
      if (canCli && this.adapters.opencode.detect().installed) {
        return { ok: true, engineId: 'opencode' };
      }
      if (canCli && this.adapters.agy.detect().installed) {
        return { ok: true, engineId: 'agy' };
      }
      return { ok: true, engineId: 'ollama' };
    }

    if (!isSupportedChatEngine(requestedEngineId)) {
      return {
        ok: false,
        error: `UNSUPPORTED_CHAT_ENGINE: '${requestedEngineId}' is not supported (allowed: opencode, agy, ollama, direct-api, auto)`,
      };
    }

    if (policy) {
      if ((requestedEngineId === 'opencode' || requestedEngineId === 'agy') && !policy.allow_cli_agent) {
        return {
          ok: false,
          error:
            'NEXPILOT_CLI_AGENT_DISABLED: Owner has not enabled local CLI Agent access for this user',
        };
      }
      if (requestedEngineId === 'direct-api' && !policy.allow_direct_api) {
        return {
          ok: false,
          error:
            'NEXPILOT_DIRECT_API_DISABLED: Owner has not enabled Direct HTTP API access for this user',
        };
      }
    }

    return { ok: true, engineId: requestedEngineId };
  }

  public runChatTurn(input: NexPilotChatTurnInput): Promise<NexPilotChatTurnResult> {
    let policy: UserNexPilotPolicy | null = null;
    if (input.actorUserId) {
      try {
        policy = resolveUserNexPilotPolicy(input.db, input.actorUserId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        input.onChunk?.({ type: 'error', error: msg });
        input.onChunk?.({ type: 'done' });
        return Promise.resolve({
          ok: false,
          offline_engine: false,
          engine_id: input.engineId,
          model: input.model,
          assistant_text: '',
          proposals: [],
          proposal_errors: [],
          context_sources: [],
          error: msg,
          latency_ms: 0,
        });
      }
    }

    const priority: PriorityLevel =
      input.priority ??
      (!policy || policy.role_code === 'owner'
        ? 'P0'
        : policy.role_code === 'manager'
          ? 'P1'
          : 'P2');
    return this.queue.enqueue(() => this.executeChatTurn(input, policy), {
      priority,
      signal: input.signal,
    });
  }

  private async executeChatTurn(
    input: NexPilotChatTurnInput,
    policy: UserNexPilotPolicy | null,
  ): Promise<NexPilotChatTurnResult> {
    const start = Date.now();
    const effectiveRecorder = input.recorder ?? this.recorder;

    const selection = this.resolveEngineSelection(input.engineId, policy);
    if (!selection.ok) {
      input.onChunk?.({ type: 'error', error: selection.error });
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
        error: selection.error,
        latency_ms: Date.now() - start,
      };
    }

    let engineId = selection.engineId;
    let adapter = this.adapters[engineId];

    // Pre-check ACP CLI installation & auth before running turn
    if (engineId === 'opencode' || engineId === 'agy') {
      const detection = adapter.detect();
      const auth = detection.installed ? adapter.checkAuthStatus() : null;
      const cliBlocked =
        !detection.installed ||
        (auth && (auth.status === 'needs_login' || auth.status === 'not_installed'));
      if (cliBlocked) {
        const canFallbackToDirect =
          (input.engineId === 'auto' || input.allowFallback === true) &&
          (!policy || policy.allow_direct_api) &&
          this.adapters['direct-api'].detect().installed;
        if (canFallbackToDirect) {
          engineId = 'direct-api';
          adapter = this.adapters['direct-api'];
        } else {
          const reason = !detection.installed
            ? 'not_installed'
            : auth?.status === 'needs_login'
              ? 'needs_login'
              : 'not_installed';
          const calmText = buildCalmOfflineMessage(adapter, reason);
          const offlineCode = !detection.installed
            ? `ENGINE_OFFLINE: ${engineId} is not installed`
            : `ENGINE_OFFLINE: ${engineId} (${auth?.status ?? 'not_installed'})`;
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
    }

    // Fetch read-only branch context strictly as role_ai_agent ∩ subject_user
    const branchContext = fetchReadOnlyBranchContext(input.db, input.branchId, input.actorUserId);
    const userMemoryNotes = input.actorUserId
      ? new PilotUserMemoryStore({ nexcoreHome: input.nexcoreHome }).getMemory(
          input.actorUserId,
          input.branchId,
        ).notes
      : null;
    const systemPrompt = buildNexPilotPersonaPrompt({
      branchId: input.branchId,
      roleCode: policy?.role_code,
      contextSummary: branchContext.summaryText,
      userMemoryNotes,
    });
    const composedPrompt = buildConversationPrompt(input.prompt, input.history);
    const timeoutMs = input.timeoutMs ?? this.defaultTimeoutMs;

    const invokeAdapter = async (
      targetAdapter: NexPilotProviderAdapter,
    ): Promise<NexPilotTurnResult> => {
      if (targetAdapter.streamTurn) {
        return targetAdapter.streamTurn({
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
      }
      const res = await targetAdapter.runTurn({
        prompt: composedPrompt,
        systemPrompt,
        branchId: input.branchId,
        model: input.model,
        timeoutMs,
        signal: input.signal,
      });
      if (res.ok && res.outputText) {
        input.onChunk?.({ type: 'delta', text: res.outputText });
      }
      return res;
    };

    let turnResult = await invokeAdapter(adapter);

    // Fallback to Direct HTTP API ONLY on protocol failure, explicit auto mode, or allowFallback
    if (
      !turnResult.ok &&
      engineId !== 'direct-api' &&
      (turnResult.error?.startsWith('PROVIDER_CLI_PROTOCOL_ERROR') ||
        input.engineId === 'auto' ||
        input.allowFallback === true) &&
      (!policy || policy.allow_direct_api) &&
      this.adapters['direct-api'].detect().installed
    ) {
      engineId = 'direct-api';
      adapter = this.adapters['direct-api'];
      turnResult = await invokeAdapter(adapter);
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
      const canPropose =
        !policy || policy.role_code === 'owner' || policy.access_level === 'read_and_propose';
      for (const spec of specs) {
        if (!canPropose) {
          const deniedMsg =
            'NEXPILOT_PROPOSAL_ACCESS_DENIED: صلاحية المستخدم مضبوطة على قراءة فقط ولا تسمح بإنشاء مقترحات';
          proposalErrors.push({
            action_name: spec.actionName,
            error: deniedMsg,
          });
          input.onChunk?.({
            type: 'error',
            error: `PROPOSAL_REJECTED (${spec.actionName}): ${deniedMsg}`,
          });
          continue;
        }
        try {
          const proposal = createDryRunProposal(input.db, {
            branchId: input.branchId,
            actionName: spec.actionName,
            payload: spec.payload,
            proposedByAgentId: engineId,
            summaryAr: spec.summaryAr,
            actorType: input.actorUserId ? 'user' : 'ai_agent',
            actorId: input.actorUserId,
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
