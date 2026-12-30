import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Hammer,
  Link2,
  Lock,
  MessageSquarePlus,
  Pencil,
  RefreshCw,
  Send,
  Settings2,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Unlink,
  Wrench,
} from 'lucide-react';
import type { PluginVertical } from '@nexcore/plugin-harness';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import { PilotMarkdown } from '../components/PilotMarkdown';
import { Badge, Button, Card, Modal, PageHeader } from '../components/UiPrimitives';
import {
  apiPost,
  buildCreatorPluginApi,
  connectPilotAgentApi,
  deletePilotChatSessionApi,
  deleteQuickPromptApi,
  disconnectPilotAgentApi,
  fetchPilotAgentsApi,
  fetchPilotChatModelsApi,
  fetchPilotDirectApiConfigApi,
  fetchPilotMemoryApi,
  fetchPilotPolicyApi,
  getPilotChatSessionApi,
  listPilotChatSessionsApi,
  listQuickPromptsApi,
  previewCreatorPluginApi,
  savePilotDirectApiConfigApi,
  savePilotMemoryApi,
  setPilotUserAccessApi,
  streamPilotChatTurnApi,
  upsertQuickPromptApi,
  type AntigravityTempCacheReportDto,
  type PilotChatEngineId,
  type PilotChatModelDto,
  type PilotConnectionDto,
  type PilotCreatorPreviewDto,
  type PilotScannedAgentDto,
} from '../lib/api';
import { formatDateTime, formatNumber, translateError } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type {
  AuthUser,
  BootstrapData,
  DirectApiMaskedConfigDto,
  NavRoute,
  PilotChatSession,
  PilotChatTurn,
  PilotQuickPrompt,
  ProposalRecord,
  QuickPromptCategory,
  UserNexPilotPolicyDto,
} from '../lib/types';

export type PilotTabId = 'copilot' | 'proposals' | 'config' | 'studio';

interface ChatUiMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  engine?: string;
  model?: string;
  errorMessage?: string;
  retryPrompt?: string;
  proposal?: ProposalRecord;
  proposalRef?: {
    proposal_id: string;
    action_name: string;
    summary_ar: string;
    status: 'pending_approval' | 'executed' | 'rejected';
  };
}

function isValidPilotTab(raw: string | undefined): raw is PilotTabId {
  return raw === 'copilot' || raw === 'proposals' || raw === 'config' || raw === 'studio';
}

function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function InlineChatProposalCard(props: {
  proposalId: string;
  summaryAr: string;
  actionName: string;
  status: 'pending_approval' | 'executed' | 'rejected' | 'failed';
  activeDeviceId: string;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onStatusChange: (proposalId: string, nextStatus: 'executed' | 'rejected') => void;
}): JSX.Element {
  const { lang, tx } = useI18n();
  const [ownerPin, setOwnerPin] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);

  const handleApproveInline = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!ownerPin.trim()) return;
    setBusy(true);
    try {
      await apiPost('/api/proposals/approve', {
        proposal_id: props.proposalId,
        approver_pin: ownerPin.trim(),
        device_id: props.activeDeviceId,
        reason: tx('موافق عليه من محادثة NexPilot', 'Approved from NexPilot chat'),
      });
      setOwnerPin('');
      props.onStatusChange(props.proposalId, 'executed');
      props.notify('success', tx('تم تنفيذ المقترح بعد اعتماد PIN المالك', 'Proposal approved and executed'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setBusy(false);
    }
  };

  const handleRejectInline = async (): Promise<void> => {
    setBusy(true);
    try {
      await apiPost('/api/proposals/reject', {
        proposal_id: props.proposalId,
        reason: tx('رفض من محادثة NexPilot', 'Rejected from NexPilot chat'),
      });
      props.onStatusChange(props.proposalId, 'rejected');
      props.notify('info', tx('تم رفض المقترح وتوثيق القرار', 'Proposal rejected'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-inline-proposal-id={props.proposalId}
      className="mt-2.5 rounded-[var(--radius-card)] border border-[var(--outline-strong)] bg-[var(--surface-base)] p-3 text-xs space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-bold text-[var(--ink-primary)]">{props.summaryAr}</div>
        <Badge
          tone={
            props.status === 'executed'
              ? 'success'
              : props.status === 'rejected' || props.status === 'failed'
                ? 'danger'
                : 'warning'
          }
        >
          {props.status === 'executed'
            ? tx('تم التنفيذ', 'Executed')
            : props.status === 'rejected'
              ? tx('مرفوض', 'Rejected')
              : props.status === 'failed'
                ? tx('فشل', 'Failed')
                : tx('بانتظار الاعتماد', 'Pending PIN')}
        </Badge>
      </div>

      <div className="text-[11px] text-[var(--ink-muted)]">
        {tx('العملية المقترحة:', 'Suggested action:')} <span className="font-semibold">{props.actionName}</span>
      </div>

      {props.status === 'pending_approval' ? (
        <form onSubmit={(e) => void handleApproveInline(e)} className="flex flex-wrap items-center gap-2 pt-1">
          <input
            type="password"
            inputMode="numeric"
            value={ownerPin}
            onChange={(e) => setOwnerPin(e.target.value)}
            placeholder={tx('PIN المالك', 'Owner PIN')}
            disabled={busy}
            className="h-8 w-32 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2.5 text-center text-xs font-bold tracking-widest text-[var(--ink-primary)] tabular-nums"
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={busy}
            disabled={busy || !ownerPin.trim()}
          >
            {tx('اعتماد وتنفيذ', 'Approve')}
          </Button>
          <Button
            type="button"
            variant="danger"
            size="sm"
            disabled={busy}
            onClick={() => void handleRejectInline()}
          >
            {tx('رفض', 'Reject')}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

export function PilotPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  activeTab?: string;
  onTabChange?: (tab: PilotTabId) => void;
  onNavigate: (target: NavRoute | { route: 'plugin'; recordId: string }) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();
  const [tab, setTab] = useState<PilotTabId>(
    isValidPilotTab(props.activeTab) ? props.activeTab : 'copilot',
  );

  // Agents & Config tab state
  const [agents, setAgents] = useState<PilotScannedAgentDto[]>([]);
  const [connections, setConnections] = useState<PilotConnectionDto[]>([]);
  const [tempCacheReport, setTempCacheReport] = useState<AntigravityTempCacheReportDto | null>(null);
  const [loadingAgents, setLoadingAgents] = useState<boolean>(false);
  const [connectBusyId, setConnectBusyId] = useState<string | null>(null);
  const [scopeAllBranches, setScopeAllBranches] = useState<boolean>(false);
  const [deploymentMode, setDeploymentMode] = useState<'local_hub' | 'terminal'>('local_hub');

  // Hybrid NexPilot Per-User Policy, Direct API (AES-256-GCM) & Memory
  const [currentUserPolicy, setCurrentUserPolicy] = useState<UserNexPilotPolicyDto | null>(null);
  const [policyUsers, setPolicyUsers] = useState<UserNexPilotPolicyDto[]>([]);
  const [policyBusyUserId, setPolicyBusyUserId] = useState<string | null>(null);
  const [directApiCfg, setDirectApiCfg] = useState<DirectApiMaskedConfigDto | null>(null);
  const [apiProviderLabel, setApiProviderLabel] = useState<string>('openai-compatible');
  const [apiBaseUrl, setApiBaseUrl] = useState<string>('https://api.openai.com/v1');
  const [apiModel, setApiModel] = useState<string>('gpt-4o-mini');
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [directApiBusy, setDirectApiBusy] = useState<boolean>(false);
  const [memoryContent, setMemoryContent] = useState<string>('');
  const [memoryBusy, setMemoryBusy] = useState<boolean>(false);

  // Embedded Chat state
  const [sessions, setSessions] = useState<PilotChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatUiMessage[]>([]);
  const [loadingSessions, setLoadingSessions] = useState<boolean>(false);
  const [engineId, setEngineId] = useState<PilotChatEngineId>('opencode');
  const [models, setModels] = useState<PilotChatModelDto[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [loadingModels, setLoadingModels] = useState<boolean>(false);
  const [promptInput, setPromptInput] = useState<string>('');
  const [streaming, setStreaming] = useState<boolean>(false);
  const [streamingElapsedSec, setStreamingElapsedSec] = useState<number>(0);
  const [offlineBannerReason, setOfflineBannerReason] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!streaming) {
      setStreamingElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    setStreamingElapsedSec(0);
    const id = window.setInterval(() => {
      setStreamingElapsedSec(Math.max(1, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [streaming]);

  // Quick Prompts state
  const [quickPrompts, setQuickPrompts] = useState<PilotQuickPrompt[]>([]);
  const [allQuickPrompts, setAllQuickPrompts] = useState<PilotQuickPrompt[]>([]);
  const [quickModalOpen, setQuickModalOpen] = useState<boolean>(false);
  const [editingPromptId, setEditingPromptId] = useState<string | null>(null);
  const [qpTitleAr, setQpTitleAr] = useState<string>('');
  const [qpTitleEn, setQpTitleEn] = useState<string>('');
  const [qpText, setQpText] = useState<string>('');
  const [qpCategory, setQpCategory] = useState<QuickPromptCategory>('custom');
  const [qpBusy, setQpBusy] = useState<boolean>(false);

  // Proposal decision modals (Proposals tab)
  const [approvingProposal, setApprovingProposal] = useState<ProposalRecord | null>(null);
  const [rejectingProposal, setRejectingProposal] = useState<ProposalRecord | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('مرفوض بعد المراجعة');
  const [proposalBusy, setProposalBusy] = useState<boolean>(false);

  // Developer Studio (Creator Action Card — Developer PIN gated)
  const [slug, setSlug] = useState<string>('workshop_custom');
  const [brandName, setBrandName] = useState<string>('NexWorkshop');
  const [titleAr, setTitleAr] = useState<string>('إدارة ورش التصنيع');
  const [descAr, setDescAr] = useState<string>('متابعة أوامر التشغيل والربط المحاسبي التلقائي');
  const [vertical, setVertical] = useState<PluginVertical>('manufacturing');
  const [glEnabled, setGlEnabled] = useState<boolean>(true);
  const [debitCode, setDebitCode] = useState<string>('5010');
  const [creditCode, setCreditCode] = useState<string>('1020');
  const [preview, setPreview] = useState<PilotCreatorPreviewDto | null>(null);
  const [devPin, setDevPin] = useState<string>('');
  const [creatorBusy, setCreatorBusy] = useState<boolean>(false);

  const branchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === branchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  useEffect(() => {
    if (isValidPilotTab(props.activeTab)) {
      setTab(props.activeTab);
    }
  }, [props.activeTab]);

  const selectTab = (next: PilotTabId): void => {
    setTab(next);
    props.onTabChange?.(next);
  };

  const mapSessionTurns = useCallback(
    (turns: readonly PilotChatTurn[]): ChatUiMessage[] =>
      turns.map((turn) => ({
        id: turn.turn_id,
        role: turn.role,
        content: turn.content,
        createdAt: turn.created_at,
        engine: turn.engine,
        model: turn.model,
        proposalRef: turn.proposal,
      })),
    [],
  );

  const loadAgents = useCallback(
    async (probe = false): Promise<void> => {
      setLoadingAgents(true);
      try {
        const res = await fetchPilotAgentsApi(probe);
        setAgents(res.agents);
        setConnections(res.connections);
        setTempCacheReport(res.antigravity_temp_cache ?? null);
      } catch (err: unknown) {
        props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
      } finally {
        setLoadingAgents(false);
      }
    },
    [lang, props],
  );

  const loadSessions = useCallback(async (): Promise<void> => {
    setLoadingSessions(true);
    try {
      const list = await listPilotChatSessionsApi(branchId, activeDeviceId);
      setSessions(list);
      setActiveSessionId(null);
      setMessages([]);
    } catch {
      setSessions([]);
    } finally {
      setLoadingSessions(false);
    }
  }, [branchId, activeDeviceId]);

  const loadQuickPrompts = useCallback(async (): Promise<void> => {
    try {
      const [visible, all] = await Promise.all([
        listQuickPromptsApi(activeDeviceId, false),
        listQuickPromptsApi(activeDeviceId, true),
      ]);
      setQuickPrompts(visible);
      setAllQuickPrompts(all);
    } catch {
      // Non-fatal in case plugin disabled or offline
    }
  }, [activeDeviceId]);

  const loadModels = useCallback(async (eng: PilotChatEngineId): Promise<void> => {
    setLoadingModels(true);
    try {
      const res = await fetchPilotChatModelsApi(eng);
      setModels(res.models);
      if (res.antigravityTempCache) {
        setTempCacheReport(res.antigravityTempCache);
      }
      const def = res.models.find((m) => m.isDefault) ?? res.models[0];
      setSelectedModel(def?.id ?? '');
    } catch {
      setModels([]);
      setSelectedModel('');
    } finally {
      setLoadingModels(false);
    }
  }, []);

  useEffect(() => {
    void loadAgents(false);
  }, [loadAgents]);

  useEffect(() => {
    void loadSessions();
    void loadQuickPrompts();
    void fetchPilotPolicyApi()
      .then((res) => {
        setCurrentUserPolicy(res.caller_policy);
        setPolicyUsers(res.users);
      })
      .catch(() => {});
    void fetchPilotDirectApiConfigApi()
      .then((cfg) => {
        setDirectApiCfg(cfg);
        if (cfg.provider_label) setApiProviderLabel(cfg.provider_label);
        if (cfg.base_url) setApiBaseUrl(cfg.base_url);
        if (cfg.model) setApiModel(cfg.model);
      })
      .catch(() => {});
    void fetchPilotMemoryApi(branchId)
      .then((mem) => {
        setMemoryContent(mem.notes ?? '');
      })
      .catch(() => {});
  }, [branchId, loadSessions, loadQuickPrompts]);

  useEffect(() => {
    void loadModels(engineId);
    setOfflineBannerReason(null);
  }, [engineId, loadModels]);

  const selectedAgentInfo = useMemo(
    () => agents.find((a) => a.id === engineId) ?? null,
    [agents, engineId],
  );

  const isSelectedEngineOffline = useMemo(() => {
    if (offlineBannerReason) return true;
    if (!selectedAgentInfo) return false;
    return selectedAgentInfo.status === 'not_installed' || selectedAgentInfo.status === 'needs_login';
  }, [offlineBannerReason, selectedAgentInfo]);

  const handleSelectSession = async (session: PilotChatSession): Promise<void> => {
    setActiveSessionId(session.session_id);
    setMessages(mapSessionTurns(session.turns));
    try {
      const full = await getPilotChatSessionApi(branchId, session.session_id, activeDeviceId);
      if (full) {
        setMessages(mapSessionTurns(full.turns));
      }
    } catch {
      // Keep cached session turns
    }
  };

  const handleNewChat = (): void => {
    if (streaming) {
      abortRef.current?.abort();
      setStreaming(false);
    }
    setActiveSessionId(null);
    setMessages([]);
    setOfflineBannerReason(null);
  };

  const handleDeleteSession = async (sessionId: string): Promise<void> => {
    try {
      await deletePilotChatSessionApi(branchId, sessionId, activeDeviceId);
      setSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setMessages([]);
      }
      props.notify('info', tx('تم حذف المحادثة', 'Conversation deleted'));
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    }
  };

  const sendChatMessage = async (textOverride?: string): Promise<void> => {
    const content = (textOverride ?? promptInput).trim();
    if (!content || streaming) return;

    if (!textOverride) {
      setPromptInput('');
    }
    setOfflineBannerReason(null);

    const userMsgId = `msg_u_${Date.now()}`;
    const assistantMsgId = `msg_a_${Date.now() + 1}`;
    const nowIso = new Date().toISOString();

    const historySnapshot = messages
      .filter((m): m is ChatUiMessage & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant')
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: 'user', content, createdAt: nowIso },
      { id: assistantMsgId, role: 'assistant', content: '', createdAt: nowIso, engine: engineId, model: selectedModel },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);

    let resolvedSessionId = activeSessionId ?? undefined;
    let receivedAnyDelta = false;
    let receivedError = false;
    let receivedProposal = false;

    try {
      await streamPilotChatTurnApi({
        branchId,
        sessionId: resolvedSessionId,
        engineId,
        model: selectedModel || undefined,
        prompt: content,
        history: historySnapshot,
        signal: controller.signal,
        onEvent: (ev) => {
          if (ev.session_id && !resolvedSessionId) {
            resolvedSessionId = ev.session_id;
            setActiveSessionId(ev.session_id);
          }
          if (ev.type === 'delta' && ev.text) {
            receivedAnyDelta = true;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, content: `${m.content}${ev.text}` } : m,
              ),
            );
            chatBottomRef.current?.scrollIntoView({ behavior: 'auto' });
          } else if (ev.type === 'proposal' && ev.proposal) {
            receivedProposal = true;
            const prop = ev.proposal;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, proposal: prop } : m,
              ),
            );
            void props.onRefresh();
          } else if (ev.type === 'error') {
            receivedError = true;
            if (ev.offline_engine) {
              setOfflineBannerReason(ev.error ?? 'ENGINE_OFFLINE');
            }
            const readableErr = ev.text
              ? ev.text
              : ev.error
                ? translateError(ev.error, lang)
                : tx('تعذّر إكمال الرد من المحرك.', 'Failed to complete response.');
            if (!ev.text && ev.error) {
              props.notify('error', readableErr);
            }
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: ev.text && !m.content ? ev.text : m.content,
                      errorMessage: readableErr,
                      retryPrompt: content,
                    }
                  : m,
              ),
            );
          } else if (ev.type === 'done') {
            if (ev.offline_engine) {
              setOfflineBannerReason(ev.error ?? 'ENGINE_OFFLINE');
            }
            if (!receivedAnyDelta && !receivedError && !receivedProposal) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId && !m.content && !m.errorMessage
                    ? {
                        ...m,
                        errorMessage: tx(
                          'لم يرجع المحرك أي نص. يمكنك إعادة المحاولة أو تجربة محرك آخر.',
                          'The engine returned no text. Retry or switch engines.',
                        ),
                        retryPrompt: content,
                      }
                    : m,
                ),
              );
            }
            void listPilotChatSessionsApi(branchId, activeDeviceId).then((list) => {
              setSessions(list);
            });
          }
        },
      });
    } catch (err: unknown) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        const msg = translateError(err instanceof Error ? err.message : String(err), lang);
        props.notify('error', msg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  errorMessage: msg || tx('تعذّر إكمال الرد.', 'Could not complete response.'),
                  retryPrompt: content,
                }
              : m,
          ),
        );
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId && !m.content && !m.errorMessage
              ? {
                  ...m,
                  errorMessage: tx('تم إيقاف الرد.', 'Response stopped.'),
                  retryPrompt: content,
                }
              : m,
          ),
        );
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
      window.setTimeout(() => chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
    }
  };

  const handleSaveQuickPrompt = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!qpTitleAr.trim() || !qpText.trim()) return;
    setQpBusy(true);
    try {
      await upsertQuickPromptApi(
        {
          id: editingPromptId ?? undefined,
          title_ar: qpTitleAr.trim(),
          title_en: qpTitleEn.trim() || qpTitleAr.trim(),
          prompt_text: qpText.trim(),
          category: qpCategory,
        },
        activeDeviceId,
      );
      setEditingPromptId(null);
      setQpTitleAr('');
      setQpTitleEn('');
      setQpText('');
      setQpCategory('custom');
      await loadQuickPrompts();
      props.notify('success', tx('تم حفظ الاختصار', 'Prompt saved'));
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setQpBusy(false);
    }
  };

  const handleTogglePromptVisibility = async (qp: PilotQuickPrompt): Promise<void> => {
    try {
      await upsertQuickPromptApi(
        {
          id: qp.id,
          title_ar: qp.title_ar,
          title_en: qp.title_en,
          prompt_text: qp.prompt_text,
          category: qp.category,
          is_hidden: !qp.is_hidden,
          order: qp.order,
        },
        activeDeviceId,
      );
      await loadQuickPrompts();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    }
  };

  const handleDeletePrompt = async (id: string): Promise<void> => {
    try {
      await deleteQuickPromptApi(id, activeDeviceId);
      await loadQuickPrompts();
      props.notify('info', tx('تم حذف الاختصار', 'Prompt deleted'));
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    }
  };

  const handleConnect = async (agentId: string): Promise<void> => {
    setConnectBusyId(agentId);
    try {
      const res = await connectPilotAgentApi({
        agentId,
        branchId,
        allBranches: scopeAllBranches,
        deploymentMode,
      });
      setConnections(res.connections);
      props.notify(
        'success',
        tx(
          `تم ربط ${agentId} بنجاح (${res.connection.all_branches ? 'كل الفروع' : res.connection.branch_id}).`,
          `Connected ${agentId} (${res.connection.all_branches ? 'all branches' : res.connection.branch_id}).`,
        ),
      );
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setConnectBusyId(null);
    }
  };

  const handleDisconnect = async (agentId: string): Promise<void> => {
    setConnectBusyId(agentId);
    try {
      const res = await disconnectPilotAgentApi({ agentId });
      setConnections(res.connections);
      props.notify('success', tx(`تم فصل ${agentId} بنجاح.`, `Disconnected ${agentId}.`));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setConnectBusyId(null);
    }
  };

  const handleApproveProposal = async (approval: ManagerPinApproval): Promise<void> => {
    if (!approvingProposal) return;
    setProposalBusy(true);
    try {
      await apiPost('/api/proposals/approve', {
        proposal_id: approvingProposal.proposal_id,
        approver_user_id: approval.approverUserId,
        approver_pin: approval.pin,
        device_id: activeDeviceId,
        reason: approval.reason || 'موافق عليه عبر NexPilot',
      });
      setApprovingProposal(null);
      props.notify('success', tx('تم تنفيذ المقترح بعد اعتماد المالك.', 'Proposal executed after Owner PIN approval.'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setProposalBusy(false);
    }
  };

  const handleRejectProposal = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!rejectingProposal || !rejectReason.trim()) return;
    setProposalBusy(true);
    try {
      await apiPost('/api/proposals/reject', {
        proposal_id: rejectingProposal.proposal_id,
        reason: rejectReason.trim(),
      });
      setRejectingProposal(null);
      setRejectReason('مرفوض بعد المراجعة');
      props.notify('info', tx('تم رفض المقترح وتوثيق السبب.', 'Proposal rejected and logged.'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setProposalBusy(false);
    }
  };

  const handlePreviewCreator = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setCreatorBusy(true);
    try {
      const res = await previewCreatorPluginApi({
        branchId,
        request: {
          slug,
          brand_name: brandName,
          title_ar: titleAr,
          description_ar: descAr,
          vertical,
          gl_binding: {
            enabled: glEnabled,
            debit_account_code: debitCode,
            credit_account_code: creditCode,
          },
        },
      });
      setPreview(res);
      props.notify('info', res.recommendation.recommendation_ar);
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setCreatorBusy(false);
    }
  };

  const handleBuildCreator = async (): Promise<void> => {
    if (!devPin.trim()) {
      props.notify('error', tx('أدخل رقم PIN المطور أولاً', 'Developer PIN is required'));
      return;
    }
    setCreatorBusy(true);
    try {
      const res = await buildCreatorPluginApi({
        branchId,
        developerPin: devPin.trim(),
        request: {
          slug,
          brand_name: brandName,
          title_ar: titleAr,
          description_ar: descAr,
          vertical,
          gl_binding: {
            enabled: glEnabled,
            debit_account_code: debitCode,
            credit_account_code: creditCode,
          },
        },
        overwrite: true,
      });
      setDevPin('');
      props.notify(
        'success',
        tx(
          `تم إنشاء وتركيب إضافة "${res.created.manifest.title_ar}" بنجاح.`,
          `Created and installed "${res.created.manifest.brand_name}".`,
        ),
      );
      await props.onRefresh();
      props.onNavigate({ route: 'plugin', recordId: res.created.id });
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setCreatorBusy(false);
    }
  };

  const pendingCount = props.bootstrap.proposals.filter(
    (p) => p.status === 'pending_approval',
  ).length;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        title={t('pilotTitle')}
        subtitle={t('pilotSubtitle')}
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void loadAgents(true);
              }}
              disabled={loadingAgents}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loadingAgents ? 'animate-spin' : ''}`} strokeWidth={1.5} />}
            >
              {tx('فحص الأدوات', 'Scan Tools')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => props.onNavigate('launcher')}>
              {t('routeLauncher')}
            </Button>
          </div>
        }
      />

      {/* 4 Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--outline-subtle)] pb-2">
        <button
          type="button"
          onClick={() => selectTab('copilot')}
          className={`flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] px-3 text-xs font-semibold transition-colors ${
            tab === 'copilot'
              ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <Bot className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>{t('pilotTabCopilot')}</span>
        </button>

        <button
          type="button"
          onClick={() => selectTab('proposals')}
          className={`flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] px-3 text-xs font-semibold transition-colors ${
            tab === 'proposals'
              ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>{t('pilotTabProposals')}</span>
          {pendingCount > 0 ? (
            <Badge tone="warning" className="tabular-nums">
              {pendingCount}
            </Badge>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() => selectTab('config')}
          className={`flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] px-3 text-xs font-semibold transition-colors ${
            tab === 'config'
              ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <Settings2 className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>{t('pilotTabConfig')}</span>
        </button>

        <button
          type="button"
          onClick={() => selectTab('studio')}
          className={`flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] px-3 text-xs font-semibold transition-colors ${
            tab === 'studio'
              ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <Hammer className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>{t('pilotTabStudio')}</span>
          <Lock className="h-3 w-3 opacity-80" strokeWidth={1.5} />
        </button>
      </div>

      {/* Tab 1: Embedded Streaming Chat */}
      {tab === 'copilot' ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Branch-Isolated Saved Sessions Sidebar */}
          <Card className="flex flex-col gap-3 p-3.5 lg:col-span-4 lg:h-[calc(100vh-220px)] lg:min-h-[460px] lg:overflow-hidden xl:col-span-3">
            <div className="flex shrink-0 items-center justify-between gap-2">
              <span className="text-xs font-bold text-[var(--ink-primary)]">
                {tx('المحادثات المحفوظة', 'Saved Chats')}
              </span>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleNewChat}
                icon={<MessageSquarePlus className="h-3.5 w-3.5" strokeWidth={1.5} />}
              >
                {tx('محادثة جديدة', 'New Chat')}
              </Button>
            </div>

            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
              {loadingSessions ? (
                <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
                  {t('loading')}
                </div>
              ) : sessions.length === 0 ? (
                <div className="rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-4 text-center text-xs text-[var(--ink-muted)]">
                  {tx('لا توجد محادثات محفوظة لهذا الفرع بعد.', 'No saved chats for this branch yet.')}
                </div>
              ) : (
                sessions.map((s) => {
                  const isActive = activeSessionId === s.session_id;
                  return (
                    <div
                      key={s.session_id}
                      className={`flex items-center justify-between gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-2 text-xs transition-colors ${
                        isActive
                          ? 'border-[var(--ink-primary)] bg-[var(--surface-subtle)]'
                          : 'border-[var(--outline-subtle)] bg-[var(--surface-base)] hover:bg-[var(--surface-subtle)]/50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void handleSelectSession(s)}
                        className="min-w-0 flex-1 text-start"
                      >
                        <div className="truncate font-semibold text-[var(--ink-primary)]">
                          {s.title}
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-[var(--ink-muted)] tabular-nums">
                          {s.engine} · {formatDateTime(s.updated_at)}
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={t('delete')}
                        onClick={() => void handleDeleteSession(s.session_id)}
                        className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </Card>

          {/* Main Streaming Chat Column */}
          <Card
            data-testid="pilot-chat-card"
            className="flex h-[calc(100vh-220px)] min-h-[460px] flex-col justify-between overflow-hidden p-4 lg:col-span-8 xl:col-span-9"
          >
            {/* Engine & Model Controls */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--outline-subtle)] pb-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="font-semibold text-[var(--ink-secondary)]">
                  {tx('المحرك:', 'Engine:')}
                </label>
                <select
                  value={engineId}
                  onChange={(e) => setEngineId(e.target.value as PilotChatEngineId)}
                  aria-label={tx('اختيار المحرك', 'Select engine')}
                  className="h-8 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)]"
                >
                  <option value="auto">{tx('تلقائي هجين', 'Hybrid Auto')}</option>
                  <option value="opencode">OpenCode (ACP)</option>
                  <option value="agy">Antigravity (ACP)</option>
                  <option value="direct-api">{tx('API مباشر', 'Direct API')}</option>
                  <option value="ollama">Ollama</option>
                </select>

                <label className="font-semibold text-[var(--ink-secondary)]">
                  {tx('النموذج:', 'Model:')}
                </label>
                <select
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  disabled={loadingModels || models.length === 0}
                  aria-label={tx('اختيار النموذج', 'Select model')}
                  className="h-8 min-w-[160px] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)]"
                >
                  {models.length === 0 ? (
                    <option value="">{tx('افتراضي', 'Default')}</option>
                  ) : (
                    models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <Badge tone="neutral">
                {tx('قراءة فقط · اعتماد PIN', 'Read-only · Owner PIN')}
              </Badge>
            </div>

            {/* Calm Inline Offline Banner (History stays readable) */}
            {currentUserPolicy &&
            props.user.role_code !== 'owner' &&
            !currentUserPolicy.allow_cli_agent &&
            !currentUserPolicy.allow_direct_api ? (
              <div className="mt-3 flex items-center gap-2 rounded-[var(--radius-card)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs font-medium text-[var(--tone-danger-ink)]">
                <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {tx(
                    'NexPilot مقيّد للمالك افتراضياً — اطلب من المالك تفعيل صلاحية CLI أو Direct API لحسابك.',
                    'NexPilot is owner-only by default — ask the Owner to enable CLI Agent or Direct API for your account.',
                  )}
                </span>
              </div>
            ) : null}
            {isSelectedEngineOffline ? (
              <div
                data-offline-engine-banner={engineId}
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-warning-ink)]"
              >
                <div className="flex items-center gap-2 font-medium">
                  <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                  <span>
                    {selectedAgentInfo?.status === 'needs_login'
                      ? tx(
                          'المحرك المختار يحتاج تسجيل دخول أولاً. يمكنك مراجعة محادثاتك السابقة أو فتح الإعدادات.',
                          'Selected engine needs sign-in. Previous chats stay readable.',
                        )
                      : tx(
                          'المحرك المختار غير متصل حالياً على هذا الجهاز. يمكنك تبديل المحرك أو فتح الإعدادات.',
                          'Selected engine is currently offline. Switch engine or open Config.',
                        )}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => selectTab('config')}
                >
                  {tx('فتح الإعدادات', 'Open Config')}
                </Button>
              </div>
            ) : null}

            {/* Message Thread */}
            <div className="my-3 min-h-0 flex-1 space-y-3 overflow-y-auto px-1">
              {messages.length === 0 ? (
                <div className="flex h-full min-h-[240px] flex-col items-center justify-center rounded-[var(--radius-card)] bg-[var(--surface-subtle)] p-6 text-center">
                  <Bot className="mb-2 h-7 w-7 text-[var(--ink-muted)]" strokeWidth={1.5} />
                  <div className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('اسأل مساعد الأعمال الذكي', 'Ask your business assistant')}
                  </div>
                  <p className="mt-1 max-w-md text-xs text-[var(--ink-secondary)]">
                    {tx(
                      'اختر أحد الاختصارات الجاهزة بالأسفل أو اكتب سؤالك حول مبيعات الفرع والمخزون والعملاء.',
                      'Pick a quick prompt below or ask about branch sales, stock, and customers.',
                    )}
                  </p>
                </div>
              ) : (
                messages.map((msg) => {
                  const propRefId = msg.proposal?.proposal_id ?? msg.proposalRef?.proposal_id;
                  const liveBootstrapProposal = propRefId
                    ? props.bootstrap.proposals.find((p) => p.proposal_id === propRefId)
                    : undefined;
                  const effectiveStatus =
                    liveBootstrapProposal?.status ??
                    msg.proposal?.status ??
                    msg.proposalRef?.status ??
                    'pending_approval';
                  const propSummary =
                    liveBootstrapProposal?.summary_ar ??
                    msg.proposal?.summary_ar ??
                    msg.proposalRef?.summary_ar ??
                    '';
                  const propActionName =
                    liveBootstrapProposal?.action_name ??
                    msg.proposal?.action_name ??
                    msg.proposalRef?.action_name ??
                    '';

                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${
                        msg.role === 'user' ? 'items-end' : 'items-start'
                      }`}
                    >
                      <div
                        className={`max-w-[88%] rounded-[var(--radius-card)] px-3.5 py-2.5 text-xs leading-relaxed ${
                          msg.role === 'user'
                            ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                            : 'border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]'
                        }`}
                      >
                        {msg.content ? (
                          msg.role === 'assistant' ? (
                            <PilotMarkdown content={msg.content} />
                          ) : (
                            <div className="whitespace-pre-wrap">{msg.content}</div>
                          )
                        ) : streaming && msg.role === 'assistant' && !msg.errorMessage ? (
                          <div
                            data-testid="pilot-thinking-indicator"
                            className="flex items-center gap-2 py-0.5 text-[var(--ink-secondary)]"
                          >
                            <span className="inline-flex items-center gap-1" aria-hidden="true">
                              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--ink-primary)]" />
                              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--ink-primary)] [animation-delay:150ms]" />
                              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--ink-primary)] [animation-delay:300ms]" />
                            </span>
                            <span className="font-semibold">
                              {tx('جاري التفكير...', 'Thinking...')}
                            </span>
                            <span className="rounded bg-[var(--surface-base)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                              {lang === 'ar' ? `${streamingElapsedSec} ث` : `${streamingElapsedSec}s`}
                            </span>
                          </div>
                        ) : null}

                        {msg.errorMessage && msg.role === 'assistant' ? (
                          <div
                            data-testid="pilot-message-error"
                            className={`${msg.content ? 'mt-2.5 border-t border-[var(--outline-subtle)] pt-2' : ''} flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--tone-danger-ink)]`}
                          >
                            <div className="flex items-start gap-1.5 font-medium">
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                              <span>{msg.errorMessage}</span>
                            </div>
                            {msg.retryPrompt ? (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={streaming}
                                onClick={() => void sendChatMessage(msg.retryPrompt)}
                                icon={<RefreshCw className="h-3 w-3" strokeWidth={1.5} />}
                              >
                                {tx('إعادة المحاولة', 'Retry')}
                              </Button>
                            ) : null}
                          </div>
                        ) : null}

                        {propRefId ? (
                          <InlineChatProposalCard
                            proposalId={propRefId}
                            summaryAr={propSummary}
                            actionName={propActionName}
                            status={effectiveStatus}
                            activeDeviceId={activeDeviceId}
                            onRefresh={props.onRefresh}
                            notify={props.notify}
                            onStatusChange={(pid, nextSt) => {
                              setMessages((prev) =>
                                prev.map((item) => {
                                  if (item.proposal?.proposal_id === pid) {
                                    return {
                                      ...item,
                                      proposal: { ...item.proposal, status: nextSt },
                                    };
                                  }
                                  if (item.proposalRef?.proposal_id === pid) {
                                    return {
                                      ...item,
                                      proposalRef: { ...item.proposalRef, status: nextSt },
                                    };
                                  }
                                  return item;
                                }),
                              );
                            }}
                          />
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={chatBottomRef} />
            </div>

            {/* Extensible Quick Prompts Bar + Customize Button */}
            <div className="shrink-0 space-y-2.5 border-t border-[var(--outline-subtle)] pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {quickPrompts.map((qp) => (
                  <button
                    key={qp.id}
                    type="button"
                    disabled={streaming}
                    onClick={() => void sendChatMessage(qp.prompt_text)}
                    className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2.5 text-[11px] font-semibold text-[var(--ink-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
                  >
                    <Sparkles className="h-3 w-3 text-[var(--ink-muted)]" strokeWidth={1.5} />
                    <span>{lang === 'en' ? qp.title_en : qp.title_ar}</span>
                  </button>
                ))}

                <button
                  type="button"
                  onClick={() => setQuickModalOpen(true)}
                  className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-pill)] border border-dashed border-[var(--outline-strong)] px-2.5 text-[11px] font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                >
                  <SlidersHorizontal className="h-3 w-3" strokeWidth={1.5} />
                  <span>{tx('تخصيص', 'Customize')}</span>
                </button>
              </div>

              {/* Prompt Composer */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendChatMessage();
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value)}
                  disabled={streaming}
                  placeholder={tx('اكتب رسالتك هنا...', 'Type a message...')}
                  className="h-10 flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 text-xs text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                />
                {streaming ? (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      abortRef.current?.abort();
                      setStreaming(false);
                    }}
                    icon={<Square className="h-3.5 w-3.5" strokeWidth={1.5} />}
                  >
                    {tx('إيقاف', 'Stop')}
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={!promptInput.trim()}
                    icon={<Send className="h-3.5 w-3.5" strokeWidth={1.5} />}
                  >
                    {tx('إرسال', 'Send')}
                  </Button>
                )}
              </form>
            </div>
          </Card>
        </div>
      ) : null}

      {/* Tab 2: Pending & Decided Proposals Queue */}
      {tab === 'proposals' ? (
        <Card className="space-y-4 p-4">
          <div>
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              {tx('مقترحات بانتظار موافقة المالك', 'Owner Proposals Queue')} ({formatNumber(props.bootstrap.proposals.length)})
            </h3>
            <p className="text-xs text-[var(--ink-muted)]">
              {tx(
                'تم التحقق المسبق من كل مقترح ولن يُنفّذ إلا بعد تأكيدك برمز المالك.',
                'Each proposal is pre-validated and executes only after Owner PIN approval.',
              )}
            </p>
          </div>

          {props.bootstrap.proposals.length === 0 ? (
            <div className="rounded-xl bg-[var(--surface-subtle)] p-6 text-center text-xs text-[var(--ink-muted)]">
              {tx('لا توجد مقترحات معلّقة حالياً.', 'No pending proposals.')}
            </div>
          ) : (
            <div className="space-y-3">
              {props.bootstrap.proposals.map((p) => (
                <div
                  key={p.proposal_id}
                  className="space-y-2 rounded-xl border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-4 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-[var(--ink-primary)]">
                        {p.summary_ar}
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                        {tx('الأداة:', 'Action:')} {p.action_name} · {formatDateTime(p.created_at)}
                      </div>
                    </div>
                    <Badge
                      tone={
                        p.status === 'executed'
                          ? 'success'
                          : p.status === 'rejected'
                            ? 'danger'
                            : 'warning'
                      }
                    >
                      {p.status === 'executed'
                        ? tx('تم التنفيذ', 'Executed')
                        : p.status === 'rejected'
                          ? tx('مرفوض', 'Rejected')
                          : p.status === 'failed'
                            ? tx('فشل', 'Failed')
                            : tx('بانتظار الاعتماد', 'Pending PIN')}
                    </Badge>
                  </div>

                  {p.status === 'pending_approval' ? (
                    <div className="flex flex-wrap gap-2 pt-2">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => setApprovingProposal(p)}
                        icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                      >
                        {t('pilotApprove')}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => setRejectingProposal(p)}
                      >
                        {t('pilotReject')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {/* Tab 3: Config (CLI Scanner, Connect/Disconnect, Antigravity Windows Temp Cache Notice) */}
      {tab === 'config' ? (
        <div className="space-y-5">
          {/* Branch Scope Toggle */}
          <Card className="flex flex-wrap items-center justify-between gap-3 p-3.5">
            <div className="flex items-center gap-2.5 text-xs">
              <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--tone-success-ink)]" strokeWidth={1.5} />
              <div>
                <div className="font-semibold text-[var(--ink-primary)]">
                  {tx(
                    'صلاحيات المساعد: قراءة فقط مع مسودات بانتظار اعتماد المالك',
                    'Assistant access: read-only with owner-approved draft proposals',
                  )}
                </div>
                <div className="text-[var(--ink-muted)]">
                  {tx(
                    'لا يمكن تعديل الفواتير أو الأرصدة مباشرة، وتُعزل الصلاحية بنطاق الفرع المختار.',
                    'Invoices and balances cannot be modified directly; access is scoped per branch.',
                  )}
                </div>
              </div>
            </div>
            {props.user.role_code === 'owner' ? (
              <div className="flex flex-wrap items-center gap-4">
                <select
                  value={deploymentMode}
                  onChange={(e) => setDeploymentMode(e.target.value as 'local_hub' | 'terminal')}
                  aria-label={tx('وضع الربط', 'Deployment mode')}
                  className="h-8 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs font-semibold text-[var(--ink-primary)]"
                >
                  <option value="local_hub">{tx('جهاز رئيسي (Hub)', 'Primary Hub')}</option>
                  <option value="terminal">{tx('نقطة طرفية (Terminal)', 'LAN Terminal')}</option>
                </select>
                <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-[var(--ink-primary)]">
                  <input
                    type="checkbox"
                    checked={scopeAllBranches}
                    onChange={(e) => setScopeAllBranches(e.target.checked)}
                    className="rounded border-[var(--outline-strong)]"
                  />
                  <span>{tx('قراءة كل الفروع', 'All Branches')}</span>
                </label>
              </div>
            ) : null}
          </Card>

          {/* Antigravity Windows Temp Cache Diagnostic Notice */}
          {tempCacheReport && tempCacheReport.needs_cleanup_hint ? (
            <Card className="border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3.5 text-xs text-[var(--tone-warning-ink)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold">
                  {tx(
                    'فحص ذاكرة التشغيل المؤقتة لـ Antigravity (Windows Temp)',
                    'Antigravity Windows Temp Cache Notice',
                  )}
                </div>
                <Badge tone="warning" className="tabular-nums">
                  {formatNumber(tempCacheReport.file_count)} {tx('ملف', 'files')} · {formatBytesCompact(tempCacheReport.total_bytes)}
                </Badge>
              </div>
              <p className="mt-1 text-[11px]">
                {tx(
                  'تم رصد مجلدات مؤقتة قديمة داخل مجلد النظام المؤقت. عند بطء الاستجابة يُنصح بتنظيفها يدوياً بعد إغلاق الأداة.',
                  'Temporary unpack folders detected in Windows temp directory. Manual cleanup after closing the tool is recommended if startup slows down.',
                )}
              </p>
            </Card>
          ) : null}

          {/* Local CLI Agents & V2 Config Cards */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {agents.map((agent) => {
              const conn = connections.find((c) => c.agent_id === agent.id);
              const isBusy = connectBusyId === agent.id;

              return (
                <Card key={agent.id} className="flex flex-col justify-between space-y-4 p-4">
                  <div>
                    <div className="mb-2 flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)]">
                          <Terminal className="h-4 w-4 text-[var(--ink-primary)]" strokeWidth={1.5} />
                        </div>
                        <div>
                          <div className="text-sm font-bold text-[var(--ink-primary)]">
                            {lang === 'en' ? agent.displayName : agent.displayNameAr}
                          </div>
                          <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                            {agent.displayName}
                            {agent.version ? ` · v${agent.version}` : ''}
                          </div>
                        </div>
                      </div>
                      <Badge
                        tone={
                          conn
                            ? 'success'
                            : agent.status === 'ready'
                              ? 'info'
                              : agent.status === 'needs_login'
                                ? 'warning'
                                : 'neutral'
                        }
                      >
                        {conn
                          ? tx('متصل', 'Connected')
                          : agent.status === 'ready'
                            ? tx('جاهز', 'Ready')
                            : agent.status === 'needs_login'
                              ? tx('يتطلب دخول', 'Sign In')
                              : tx('غير مثبّت', 'Not Installed')}
                      </Badge>
                    </div>
                    <p className="text-xs text-[var(--ink-secondary)]">{agent.authDetailsAr}</p>
                    {conn ? (
                      <div className="mt-2 rounded-[var(--radius-control)] bg-[var(--tone-success-bg)] px-2.5 py-1.5 text-[11px] text-[var(--tone-success-ink)]">
                        {tx('النطاق', 'Scope')}: {conn.all_branches ? tx('كل الفروع', 'All Branches') : conn.branch_id}
                      </div>
                    ) : null}
                  </div>

                  {agent.supportsAutoConnect ? (
                    <div className="flex items-center justify-between gap-2 border-t border-[var(--outline-subtle)] pt-3">
                      {conn ? (
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => {
                            void handleDisconnect(agent.id);
                          }}
                          icon={<Unlink className="h-3.5 w-3.5" strokeWidth={1.5} />}
                        >
                          {isBusy ? tx('جاري الفصل...', 'Disconnecting...') : t('pilotDisconnect')}
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => {
                            void handleConnect(agent.id);
                          }}
                          icon={<Link2 className="h-3.5 w-3.5" strokeWidth={1.5} />}
                        >
                          {isBusy ? tx('جاري الربط...', 'Connecting...') : t('pilotConnect')}
                        </Button>
                      )}
                    </div>
                  ) : null}
                </Card>
              );
            })}

            {/* Reserved Local Trained Model Slot */}
            <Card className="flex flex-col justify-between border-dashed p-4">
              <div>
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)]">
                      <Cpu className="h-4 w-4 text-[var(--ink-muted)]" strokeWidth={1.5} />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-[var(--ink-primary)]">
                        {tx('نموذج محلي للشركة', 'Local Company Model')}
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)]">
                        {tx('عمل أوفلاين بالكامل', '100% offline')}
                      </div>
                    </div>
                  </div>
                  <Badge tone="neutral">{tx('قريباً', 'Upcoming')}</Badge>
                </div>
                <p className="text-xs text-[var(--ink-secondary)]">
                  {tx(
                    'مساحة جاهزة لتشغيل نموذج محلي خاص بشركتك بدون إنترنت في التحديثات القادمة.',
                    'Reserved slot for a dedicated offline company AI model in upcoming releases.',
                  )}
                </p>
              </div>
            </Card>
          </div>

          {props.user.role_code === 'owner' ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Card className="p-4">
                <div className="mb-3">
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {t('pilotAccessLabel')}
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {tx(
                      'المالك مفعّل افتراضياً — فعّل CLI أو Direct API لكل موظف بشكل مستقل.',
                      'Owner enabled by default — toggle CLI Agent or Direct API independently per user.',
                    )}
                  </p>
                </div>
                <div className="space-y-2 text-xs">
                  {policyUsers
                    .filter((u) => u.role_code !== 'owner')
                    .map((u) => (
                      <div
                        key={u.user_id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3 py-2"
                      >
                        <div>
                          <div className="font-bold text-[var(--ink-primary)]">
                            {u.user_name ?? u.user_id}
                          </div>
                          <div className="text-[11px] text-[var(--ink-muted)]">{u.role_code}</div>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                            <input
                              type="checkbox"
                              checked={u.allow_cli_agent}
                              disabled={policyBusyUserId === u.user_id}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setPolicyBusyUserId(u.user_id);
                                void setPilotUserAccessApi({
                                  user_id: u.user_id,
                                  allow_cli_agent: checked,
                                })
                                  .then((updated) => {
                                    setPolicyUsers((prev) =>
                                      prev.map((row) =>
                                        row.user_id === u.user_id ? updated : row,
                                      ),
                                    );
                                    props.notify('success', tx('تم تحديث الصلاحية', 'Updated'));
                                  })
                                  .catch((err: unknown) => {
                                    props.notify(
                                      'error',
                                      translateError(
                                        err instanceof Error ? err.message : String(err),
                                        lang,
                                      ),
                                    );
                                  })
                                  .finally(() => setPolicyBusyUserId(null));
                              }}
                            />
                            <span>{tx('مساعد CLI', 'CLI Agent')}</span>
                          </label>
                          <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                            <input
                              type="checkbox"
                              checked={u.allow_direct_api}
                              disabled={policyBusyUserId === u.user_id}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setPolicyBusyUserId(u.user_id);
                                void setPilotUserAccessApi({
                                  user_id: u.user_id,
                                  allow_direct_api: checked,
                                })
                                  .then((updated) => {
                                    setPolicyUsers((prev) =>
                                      prev.map((row) =>
                                        row.user_id === u.user_id ? updated : row,
                                      ),
                                    );
                                    props.notify('success', tx('تم تحديث الصلاحية', 'Updated'));
                                  })
                                  .catch((err: unknown) => {
                                    props.notify(
                                      'error',
                                      translateError(
                                        err instanceof Error ? err.message : String(err),
                                        lang,
                                      ),
                                    );
                                  })
                                  .finally(() => setPolicyBusyUserId(null));
                              }}
                            />
                            <span>{tx('مفتاح API مباشر', 'Direct API')}</span>
                          </label>
                          <select
                            aria-label={tx('مستوى الصلاحية', 'Access Level')}
                            value={u.access_level}
                            disabled={policyBusyUserId === u.user_id}
                            onChange={(e) => {
                              const nextLevel = e.target.value as 'read_only' | 'read_and_propose';
                              setPolicyBusyUserId(u.user_id);
                              void setPilotUserAccessApi({
                                user_id: u.user_id,
                                access_level: nextLevel,
                              })
                                .then((updated) => {
                                  setPolicyUsers((prev) =>
                                    prev.map((row) => (row.user_id === u.user_id ? updated : row)),
                                  );
                                  props.notify('success', tx('تم تحديث الصلاحية', 'Updated'));
                                })
                                .catch((err: unknown) => {
                                  props.notify(
                                    'error',
                                    translateError(
                                      err instanceof Error ? err.message : String(err),
                                      lang,
                                    ),
                                  );
                                })
                                .finally(() => setPolicyBusyUserId(null));
                            }}
                            className="h-7 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-[11px] font-semibold"
                          >
                            <option value="read_only">{tx('قراءة فقط', 'Read Only')}</option>
                            <option value="read_and_propose">
                              {tx('قراءة واقتراح', 'Read & Propose')}
                            </option>
                          </select>
                        </div>
                      </div>
                    ))}
                </div>
              </Card>

              <Card className="p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                      {t('pilotDirectApiLabel')}
                    </h3>
                    <p className="text-xs text-[var(--ink-muted)]">
                      {tx(
                        'يُحفظ المفتاح مشفراً محلياً بـ AES-256-GCM ولا يُعرض كاملاً للمتصفح.',
                        'Key is AES-256-GCM encrypted at rest and never exposed unmasked.',
                      )}
                    </p>
                  </div>
                  {directApiCfg?.api_key_masked ? (
                    <Badge tone="success">{directApiCfg.api_key_masked}</Badge>
                  ) : (
                    <Badge tone="neutral">{tx('غير مضبوط', 'Not Set')}</Badge>
                  )}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setDirectApiBusy(true);
                    void savePilotDirectApiConfigApi({
                      provider_label: apiProviderLabel.trim(),
                      base_url: apiBaseUrl.trim(),
                      model: apiModel.trim(),
                      ...(apiKeyInput.trim() ? { api_key: apiKeyInput.trim() } : {}),
                    })
                      .then((saved) => {
                        setDirectApiCfg(saved);
                        setApiKeyInput('');
                        props.notify('success', tx('تم حفظ مفتاح API المشفر', 'API config saved'));
                      })
                      .catch((err: unknown) => {
                        props.notify(
                          'error',
                          translateError(err instanceof Error ? err.message : String(err), lang),
                        );
                      })
                      .finally(() => setDirectApiBusy(false));
                  }}
                  className="space-y-2.5 text-xs"
                >
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={apiProviderLabel}
                      onChange={(e) => setApiProviderLabel(e.target.value)}
                      dir="ltr"
                      placeholder="openai-compatible"
                      className="h-9 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5"
                    />
                    <input
                      type="text"
                      value={apiModel}
                      onChange={(e) => setApiModel(e.target.value)}
                      dir="ltr"
                      placeholder="gpt-4o-mini"
                      className="h-9 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5"
                    />
                  </div>
                  <input
                    type="url"
                    value={apiBaseUrl}
                    onChange={(e) => setApiBaseUrl(e.target.value)}
                    dir="ltr"
                    placeholder="https://api.openai.com/v1"
                    className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5"
                  />
                  <input
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    dir="ltr"
                    placeholder={
                      directApiCfg?.configured
                        ? tx('اتركه فارغاً للإبقاء على المفتاح الحالي', 'Leave blank to keep existing key')
                        : 'sk-...'
                    }
                    className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5"
                  />
                  <div className="flex justify-end">
                    <Button type="submit" variant="primary" size="sm" loading={directApiBusy}>
                      {t('saveChangesBtn')}
                    </Button>
                  </div>
                </form>
              </Card>
            </div>
          ) : null}

          <Card className="p-4">
            <div className="mb-2 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {t('pilotMemoryLabel')}
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  {tx(
                    'تفضيلات أسلوب الرد الخاصة بك فقط (بحد أقصى 4 كيلوبايت مع عزل الصلاحيات).',
                    'Your personal response style notes (<= 4 KB max, RBAC-isolated).',
                  )}
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={memoryBusy}
                onClick={() => {
                  setMemoryBusy(true);
                  void savePilotMemoryApi({ notes: memoryContent, branch_id: branchId })
                    .then((mem) => {
                      setMemoryContent(mem.notes);
                      props.notify('success', tx('تم حفظ الذاكرة الشخصية', 'Memory saved'));
                    })
                    .catch((err: unknown) => {
                      props.notify(
                        'error',
                        translateError(err instanceof Error ? err.message : String(err), lang),
                      );
                    })
                    .finally(() => setMemoryBusy(false));
                }}
              >
                {t('saveChangesBtn')}
              </Button>
            </div>
            <textarea
              rows={3}
              value={memoryContent}
              onChange={(e) => setMemoryContent(e.target.value)}
              placeholder={tx('مثال: اختصر التقارير في 3 نقاط بالأرقام فقط...', 'Example: Keep summaries concise with bullet numbers...')}
              className="w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] p-2.5 text-xs text-[var(--ink-primary)]"
            />
          </Card>
        </div>
      ) : null}

      {/* Tab 4: Developer Studio */}
      {tab === 'studio' ? (
        <div className="space-y-6">
          <Card className="flex items-center gap-3 border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-4 text-xs text-[var(--tone-warning-ink)]">
            <Lock className="h-5 w-5 shrink-0" />
            <span>
              <strong>{tx('استوديو المطور:', 'Developer Studio:')}</strong>{' '}
              {tx(
                'يقوم بفحص التكرار ← بناء بطاقة المعاينة ← فحص حدود الأمان ← تثبيت الإضافة في شاشة التطبيقات.',
                'Checks duplicates, previews card, verifies safety boundaries, and installs extension.',
              )}
            </span>
          </Card>

          <Card className="space-y-4 p-6">
            <form
              onSubmit={(e) => {
                void handlePreviewCreator(e);
              }}
              className="grid grid-cols-1 gap-4 text-xs md:grid-cols-2"
            >
              <div>
                <label className="mb-1 block font-semibold">{tx('اسم العلامة', 'Brand Name')}</label>
                <input
                  type="text"
                  value={brandName}
                  onChange={(e) => setBrandName(e.target.value)}
                  required
                  className="w-full rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold">{tx('المعرّف المختصر', 'Short Key')}</label>
                <input
                  type="text"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  required
                  dir="ltr"
                  className="w-full rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold">{tx('العنوان بالعربية', 'Title (Arabic)')}</label>
                <input
                  type="text"
                  value={titleAr}
                  onChange={(e) => setTitleAr(e.target.value)}
                  required
                  className="w-full rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold">{tx('القطاع', 'Sector')}</label>
                <select
                  value={vertical}
                  onChange={(e) => setVertical(e.target.value as PluginVertical)}
                  className="w-full rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
                >
                  <option value="manufacturing">{tx('تصنيع وورش', 'Manufacturing')}</option>
                  <option value="custody">{tx('عهد وخزائن', 'Custody')}</option>
                  <option value="contracting">{tx('مقاولات ومشاريع', 'Contracting')}</option>
                  <option value="custom">{tx('إضافة مخصصة', 'Custom')}</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="mb-1 block font-semibold">{tx('الوصف', 'Description')}</label>
                <input
                  type="text"
                  value={descAr}
                  onChange={(e) => setDescAr(e.target.value)}
                  required
                  className="w-full rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2"
                />
              </div>

              <div className="flex flex-wrap items-center gap-4 border-t border-[var(--outline-subtle)] pt-2 md:col-span-2">
                <label className="flex items-center gap-2 font-semibold">
                  <input
                    type="checkbox"
                    checked={glEnabled}
                    onChange={(e) => setGlEnabled(e.target.checked)}
                  />
                  <span>{tx('ربط تلقائي بدفتر الأستاذ (NexBooks)', 'Auto-link with NexBooks Ledger')}</span>
                </label>
                {glEnabled ? (
                  <div className="flex items-center gap-2">
                    <span>{tx('حساب مدين:', 'Debit:')}</span>
                    <input
                      type="text"
                      value={debitCode}
                      onChange={(e) => setDebitCode(e.target.value)}
                      className="w-20 rounded border border-[var(--outline-strong)] px-2 py-1 text-center tabular-nums"
                    />
                    <span>{tx('حساب دائن:', 'Credit:')}</span>
                    <input
                      type="text"
                      value={creditCode}
                      onChange={(e) => setCreditCode(e.target.value)}
                      className="w-20 rounded border border-[var(--outline-strong)] px-2 py-1 text-center tabular-nums"
                    />
                  </div>
                ) : null}
              </div>

              <div className="flex justify-end md:col-span-2">
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  disabled={creatorBusy}
                  icon={<Sparkles className="h-4 w-4" />}
                >
                  {tx('فحص ومعاينة', 'Preview')}
                </Button>
              </div>
            </form>

            {preview ? (
              <div className="mt-4 space-y-3 rounded-xl border border-[var(--outline-strong)] bg-[var(--surface-subtle)] p-4 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-[var(--ink-primary)]">
                    <Wrench className="h-4 w-4 text-[var(--ink-primary)]" strokeWidth={1.5} />
                    <span>{tx('بطاقة التوليد:', 'Build Card:')} {preview.card.id}</span>
                  </div>
                  <Badge tone={preview.recommendation.has_exact_conflict ? 'warning' : 'success'}>
                    {preview.recommendation.has_exact_conflict
                      ? tx('موجودة مسبقاً', 'Existing')
                      : tx('فريدة وجاهزة', 'Ready')}
                  </Badge>
                </div>
                <p className="text-[var(--ink-secondary)]">
                  {preview.recommendation.recommendation_ar}
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    value={devPin}
                    onChange={(e) => setDevPin(e.target.value)}
                    placeholder={tx('PIN المطور', 'Developer PIN')}
                    className="rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm tabular-nums"
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={creatorBusy || !devPin.trim()}
                    onClick={() => {
                      void handleBuildCreator();
                    }}
                  >
                    {creatorBusy ? tx('جاري التركيب...', 'Installing...') : tx('توليد وتركيب', 'Build & Install')}
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>
        </div>
      ) : null}

      {/* Quick Prompts Customization Modal */}
      <Modal
        open={quickModalOpen}
        onClose={() => setQuickModalOpen(false)}
        title={tx('تخصيص الاختصارات السريعة', 'Customize Quick Prompts')}
      >
        <div className="space-y-4 text-xs">
          <form onSubmit={(e) => void handleSaveQuickPrompt(e)} className="grid gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('العنوان بالعربية', 'Arabic Title')}
              </label>
              <input
                type="text"
                value={qpTitleAr}
                onChange={(e) => setQpTitleAr(e.target.value)}
                required
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('العنوان بالإنجليزية', 'English Title')}
              </label>
              <input
                type="text"
                value={qpTitleEn}
                onChange={(e) => setQpTitleEn(e.target.value)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('التصنيف', 'Category')}
              </label>
              <select
                value={qpCategory}
                onChange={(e) => setQpCategory(e.target.value as QuickPromptCategory)}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5"
              >
                <option value="sales">{tx('المبيعات', 'Sales')}</option>
                <option value="inventory">{tx('المخزون', 'Inventory')}</option>
                <option value="waste">{tx('الهالك', 'Waste')}</option>
                <option value="crm">{tx('العملاء', 'CRM')}</option>
                <option value="custom">{tx('مخصص', 'Custom')}</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('نص السؤال', 'Prompt Text')}
              </label>
              <input
                type="text"
                value={qpText}
                onChange={(e) => setQpText(e.target.value)}
                required
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5"
              />
            </div>
            <div className="flex justify-end gap-2 sm:col-span-2">
              {editingPromptId ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setEditingPromptId(null);
                    setQpTitleAr('');
                    setQpTitleEn('');
                    setQpText('');
                    setQpCategory('custom');
                  }}
                >
                  {t('cancel')}
                </Button>
              ) : null}
              <Button type="submit" variant="primary" size="sm" loading={qpBusy}>
                {editingPromptId ? t('save') : t('add')}
              </Button>
            </div>
          </form>

          <div className="max-h-64 space-y-2 overflow-y-auto border-t border-[var(--outline-subtle)] pt-3">
            {allQuickPrompts.map((qp) => (
              <div
                key={qp.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 font-bold text-[var(--ink-primary)]">
                    <span>{lang === 'en' ? qp.title_en : qp.title_ar}</span>
                    {qp.is_hidden ? <Badge tone="neutral">{tx('مخفي', 'Hidden')}</Badge> : null}
                  </div>
                  <div className="truncate text-[11px] text-[var(--ink-muted)]">{qp.prompt_text}</div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={t('edit')}
                    onClick={() => {
                      setEditingPromptId(qp.id);
                      setQpTitleAr(qp.title_ar);
                      setQpTitleEn(qp.title_en);
                      setQpText(qp.prompt_text);
                      setQpCategory(qp.category);
                    }}
                    className="rounded p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-base)]"
                  >
                    <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    aria-label={qp.is_hidden ? tx('إظهار', 'Show') : tx('إخفاء', 'Hide')}
                    onClick={() => void handleTogglePromptVisibility(qp)}
                    className="rounded p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-base)]"
                  >
                    {qp.is_hidden ? (
                      <Eye className="h-3.5 w-3.5" strokeWidth={1.5} />
                    ) : (
                      <EyeOff className="h-3.5 w-3.5" strokeWidth={1.5} />
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={t('delete')}
                    onClick={() => void handleDeletePrompt(qp.id)}
                    className="rounded p-1.5 text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </Modal>

      <ManagerPinModal
        open={approvingProposal !== null}
        title={tx('اعتماد تنفيذ المقترح', 'Approve Proposal Execution')}
        description={approvingProposal?.summary_ar ?? tx('أدخل رمز PIN للمتابعة', 'Enter Owner PIN to continue')}
        users={props.bootstrap.users}
        extraAllowedUserIds={props.bootstrap.proposal_approver_user_ids}
        requireReason={false}
        busy={proposalBusy}
        onCancel={() => setApprovingProposal(null)}
        onConfirm={(approval) => handleApproveProposal(approval)}
      />

      <Modal
        open={rejectingProposal !== null}
        title={tx('رفض المقترح', 'Reject Proposal')}
        onClose={() => setRejectingProposal(null)}
      >
        <form
          onSubmit={(e) => {
            void handleRejectProposal(e);
          }}
          className="space-y-4 text-xs"
        >
          <input
            type="text"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            required
            className="w-full rounded-lg border border-[var(--outline-strong)] px-3 py-2"
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setRejectingProposal(null)}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="danger" size="sm" disabled={proposalBusy}>
              {tx('تأكيد الرفض', 'Confirm Reject')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
