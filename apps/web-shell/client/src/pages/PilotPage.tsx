import { useEffect, useState, type FormEvent } from 'react';
import {
  Bot,
  CheckCircle2,
  Cpu,
  Hammer,
  Link2,
  Lock,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Terminal,
  Unlink,
  Wrench,
} from 'lucide-react';
import type { PluginVertical } from '@nexcore/plugin-harness';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import { Badge, Button, Card, Modal, PageHeader } from '../components/UiPrimitives';
import {
  apiPost,
  buildCreatorPluginApi,
  connectPilotAgentApi,
  disconnectPilotAgentApi,
  fetchPilotAgentsApi,
  previewCreatorPluginApi,
  type PilotConnectionDto,
  type PilotCreatorPreviewDto,
  type PilotScannedAgentDto,
} from '../lib/api';
import { PROPOSAL_STATUS_AR, formatDateTime, translateErrorAr } from '../lib/format';
import type { AuthUser, BootstrapData, NavRoute, ProposalRecord } from '../lib/types';

export type PilotTabId = 'copilot' | 'studio';

export function PilotPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  activeTab?: string;
  onTabChange?: (tab: PilotTabId) => void;
  onNavigate: (target: NavRoute | { route: 'plugin'; recordId: string }) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [tab, setTab] = useState<PilotTabId>(
    props.activeTab === 'studio' ? 'studio' : 'copilot',
  );
  const [agents, setAgents] = useState<PilotScannedAgentDto[]>([]);
  const [connections, setConnections] = useState<PilotConnectionDto[]>([]);
  const [loadingAgents, setLoadingAgents] = useState<boolean>(false);
  const [connectBusyId, setConnectBusyId] = useState<string | null>(null);
  const [scopeAllBranches, setScopeAllBranches] = useState<boolean>(false);

  // Proposal decision modals (Owner PIN)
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

  useEffect(() => {
    if (props.activeTab === 'studio' || props.activeTab === 'copilot') {
      setTab(props.activeTab);
    }
  }, [props.activeTab]);

  const selectTab = (next: PilotTabId): void => {
    setTab(next);
    props.onTabChange?.(next);
  };

  const loadAgents = async (probe = false): Promise<void> => {
    setLoadingAgents(true);
    try {
      const res = await fetchPilotAgentsApi(probe);
      setAgents(res.agents);
      setConnections(res.connections);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLoadingAgents(false);
    }
  };

  useEffect(() => {
    void loadAgents(false);
  }, []);

  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === props.bootstrap.active_branch_id)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const handleConnect = async (agentId: string): Promise<void> => {
    setConnectBusyId(agentId);
    try {
      const res = await connectPilotAgentApi({
        agentId,
        branchId: props.bootstrap.active_branch_id,
        allBranches: scopeAllBranches,
      });
      setConnections(res.connections);
      props.notify(
        'success',
        `تم ربط ${agentId} بضغطة زر مع أخذ نسخة احتياطية وإصدار توكن معزول (${res.connection.all_branches ? 'كل الفروع' : res.connection.branch_id}).`,
      );
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setConnectBusyId(null);
    }
  };

  const handleDisconnect = async (agentId: string): Promise<void> => {
    setConnectBusyId(agentId);
    try {
      const res = await disconnectPilotAgentApi({ agentId });
      setConnections(res.connections);
      props.notify('success', `تم فصل ${agentId} وإلغاء التوكن فوراً وتنظيف ملفات الربط.`);
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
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
      props.notify('success', 'تم تنفيذ المقترح بعد موافقة المالك برقم الـ PIN وتسجيله في المراجعة.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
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
      props.notify('info', 'تم رفض المقترح وتوثيق السبب في سجل الرقابة.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setProposalBusy(false);
    }
  };

  const handlePreviewCreator = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setCreatorBusy(true);
    try {
      const res = await previewCreatorPluginApi({
        branchId: props.bootstrap.active_branch_id,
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
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCreatorBusy(false);
    }
  };

  const handleBuildCreator = async (): Promise<void> => {
    if (!devPin.trim()) {
      props.notify('error', 'توليد وتثبيت إضافة جديدة يتطلب رقم Developer PIN');
      return;
    }
    setCreatorBusy(true);
    try {
      const res = await buildCreatorPluginApi({
        branchId: props.bootstrap.active_branch_id,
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
        `تم توليد وفحص حدود الإضافة "${res.created.manifest.title_ar}" وتركيبها بنجاح!`,
      );
      await props.onRefresh();
      props.onNavigate({ route: 'plugin', recordId: res.created.id });
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCreatorBusy(false);
    }
  };

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <PageHeader
        title="NexPilot — مساعد المالك الذكي واستوديو المطور"
        subtitle="اربط أدوات الذكاء الاصطناعي المثبتة على جهازك بضغطة زر للتحليل والاستعلام الآمن، أو أنشئ إضافات جديدة مقفولة برقم PIN المطور."
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void loadAgents(true);
              }}
              disabled={loadingAgents}
              icon={<RefreshCw className={`h-4 w-4 ${loadingAgents ? 'animate-spin' : ''}`} />}
            >
              فحص الأدوات المحلية
            </Button>
            <Button variant="secondary" size="sm" onClick={() => props.onNavigate('launcher')}>
              العودة للـ Launcher
            </Button>
          </div>
        }
      />

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--outline-subtle)] pb-2">
        <button
          type="button"
          onClick={() => selectTab('copilot')}
          className={`flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition ${
            tab === 'copilot'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
          }`}
        >
          <Bot className="h-4 w-4" />
          <span>مساعد المالك والربط السريع (Copilot)</span>
        </button>
        <button
          type="button"
          onClick={() => selectTab('studio')}
          className={`flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition ${
            tab === 'studio'
              ? 'bg-purple-700 text-white shadow-sm'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
          }`}
        >
          <Hammer className="h-4 w-4" />
          <span>استوديو المطور لتوليد الإضافات</span>
          <Lock className="h-3 w-3 opacity-80" />
        </button>
      </div>

      {tab === 'copilot' ? (
        <div className="space-y-6">
          {/* Branch Scope Toggle */}
          <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs">
              <ShieldAlert className="h-5 w-5 text-emerald-600 shrink-0" />
              <div>
                <div className="font-bold text-[var(--ink-primary)]">
                  صلاحيات المساعد: قراءة فقط + مسودات Dry-Run بانتظار PIN المالك
                </div>
                <div className="text-[var(--ink-muted)]">
                  لا يمكن لأي وكيل ذكاء اصطناعي تغيير الفواتير أو الرصيد مباشرة، ويُعزل التوكن بالفرع المختار.
                </div>
              </div>
            </div>
            {props.user.role_code === 'owner' ? (
              <label className="flex items-center gap-2 text-xs font-semibold text-[var(--ink-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={scopeAllBranches}
                  onChange={(e) => setScopeAllBranches(e.target.checked)}
                  className="rounded border-[var(--outline-strong)]"
                />
                <span>سماح بقراءة كل الفروع (All Branches)</span>
              </label>
            ) : null}
          </Card>

          {/* Local CLI Agents Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {agents.map((agent) => {
              const conn = connections.find((c) => c.agent_id === agent.id);
              const isBusy = connectBusyId === agent.id;

              return (
                <Card key={agent.id} className="p-5 flex flex-col justify-between space-y-4">
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="flex items-center gap-2.5">
                        <div className="p-2 rounded-lg bg-[var(--surface-subtle)]">
                          <Terminal className="h-5 w-5 text-indigo-600" />
                        </div>
                        <div>
                          <div className="text-sm font-bold text-[var(--ink-primary)]">
                            {agent.displayNameAr}
                          </div>
                          <div className="text-[11px] text-[var(--ink-muted)]">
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
                          ? 'متصل الآن'
                          : agent.status === 'ready'
                            ? 'جاهز'
                            : agent.status === 'needs_login'
                              ? 'يحتاج تسجيل دخول'
                              : 'غير مثبّت'}
                      </Badge>
                    </div>
                    <p className="text-xs text-[var(--ink-secondary)]">{agent.authDetailsAr}</p>
                    {conn ? (
                      <div className="mt-2 text-[11px] text-[var(--tone-success-ink)] bg-[var(--tone-success-bg)] rounded-lg px-2.5 py-1.5">
                        النطاق: {conn.all_branches ? 'كل الفروع' : conn.branch_id}
                      </div>
                    ) : null}
                  </div>

                  {agent.supportsAutoConnect ? (
                    <div className="pt-3 border-t border-[var(--outline-subtle)] flex items-center justify-between gap-2">
                      {conn ? (
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => {
                            void handleDisconnect(agent.id);
                          }}
                          icon={<Unlink className="h-3.5 w-3.5" />}
                        >
                          {isBusy ? 'جاري الفصل...' : 'فصل وإلغاء التوكن'}
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => {
                            void handleConnect(agent.id);
                          }}
                          icon={<Link2 className="h-3.5 w-3.5" />}
                        >
                          {isBusy ? 'جاري الربط...' : 'ربط تلقائي بضغطة زر'}
                        </Button>
                      )}
                    </div>
                  ) : null}
                </Card>
              );
            })}

            {/* Reserved Phase 12 Local Trained Model Slot */}
            <Card className="p-5 flex flex-col justify-between border-dashed">
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-lg bg-[var(--surface-subtle)]">
                      <Cpu className="h-5 w-5 text-slate-500" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-[var(--ink-primary)]">
                        نموذج محلي مدرّب للشركة
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)]">
                        local-trained-model
                      </div>
                    </div>
                  </div>
                  <Badge tone="neutral">المرحلة 12</Badge>
                </div>
                <p className="text-xs text-[var(--ink-secondary)]">
                  فتحة جاهزة لتوصيل نموذج ذكاء اصطناعي محلي مدرّب خصيصاً على بيانات شركتك بدون إنترنت في التحديثات القادمة.
                </p>
              </div>
            </Card>
          </div>

          {/* Pending Dry-Run AI Proposals */}
          <Card className="p-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                مقترحات التعديل بانتظار موافقة المالك ({props.bootstrap.proposals.length})
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                كل مقترح تم فحصه بتجربة Dry-Run مع التراجع الكامل، ولن يلمس قاعدة البيانات إلا بعد تأكيدك برقم Owner PIN.
              </p>
            </div>

            {props.bootstrap.proposals.length === 0 ? (
              <div className="rounded-xl bg-[var(--surface-subtle)] p-6 text-center text-xs text-[var(--ink-muted)]">
                لا توجد مقترحات ذكاء اصطناعي معلّقة حالياً.
              </div>
            ) : (
              <div className="space-y-3">
                {props.bootstrap.proposals.map((p) => (
                  <div
                    key={p.proposal_id}
                    className="rounded-xl border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-4 text-xs space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-sm text-[var(--ink-primary)]">
                          {p.summary_ar}
                        </div>
                        <div className="text-[11px] text-[var(--ink-muted)]">
                          الأداة: <code>{p.action_name}</code> · {formatDateTime(p.created_at)}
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
                        {PROPOSAL_STATUS_AR[p.status] ?? p.status}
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
                          موافقة وتنفيذ (Owner PIN)
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => setRejectingProposal(p)}
                        >
                          رفض وتوثيق
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {tab === 'studio' ? (
        <div className="space-y-6">
          <Card className="p-4 border-amber-300 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20 flex items-center gap-3 text-xs text-amber-900 dark:text-amber-300">
            <Lock className="h-5 w-5 shrink-0 text-amber-600" />
            <span>
              <strong>استوديو المطور (Developer PIN):</strong> يقوم بفحص الكتالوج لمنع التكرار ← بناء بطاقة المعاينة ← فحص حدود الأمان (`boundary-guard`) ← تثبيت الإضافة في شاشة التطبيقات.
            </span>
          </Card>

          <Card className="p-6 space-y-4">
            <form
              onSubmit={(e) => {
                void handlePreviewCreator(e);
              }}
              className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs"
            >
              <div>
                <label className="block font-semibold mb-1">اسم العلامة (Brand Name)</label>
                <input
                  type="text"
                  value={brandName}
                  onChange={(e) => setBrandName(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">المعرّف المختصر (Slug)</label>
                <input
                  type="text"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  required
                  dir="ltr"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">العنوان بالعربية</label>
                <input
                  type="text"
                  value={titleAr}
                  onChange={(e) => setTitleAr(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">القطاع (Vertical)</label>
                <select
                  value={vertical}
                  onChange={(e) => setVertical(e.target.value as PluginVertical)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)]"
                >
                  <option value="manufacturing">تصنيع وورش (Manufacturing)</option>
                  <option value="custody">عهد وخزائن (Custody)</option>
                  <option value="contracting">مقاولات ومشاريع (Contracting)</option>
                  <option value="custom">إضافة مخصصة (Custom)</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block font-semibold mb-1">الوصف</label>
                <input
                  type="text"
                  value={descAr}
                  onChange={(e) => setDescAr(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)]"
                />
              </div>

              <div className="md:col-span-2 flex flex-wrap items-center gap-4 pt-2 border-t border-[var(--outline-subtle)]">
                <label className="flex items-center gap-2 font-semibold">
                  <input
                    type="checkbox"
                    checked={glEnabled}
                    onChange={(e) => setGlEnabled(e.target.checked)}
                  />
                  <span>ربط تلقائي بدفتر الأستاذ (NexBooks)</span>
                </label>
                {glEnabled ? (
                  <div className="flex items-center gap-2">
                    <span>حساب مدين:</span>
                    <input
                      type="text"
                      value={debitCode}
                      onChange={(e) => setDebitCode(e.target.value)}
                      className="w-20 px-2 py-1 rounded border border-[var(--outline-strong)] text-center"
                    />
                    <span>حساب دائن:</span>
                    <input
                      type="text"
                      value={creditCode}
                      onChange={(e) => setCreditCode(e.target.value)}
                      className="w-20 px-2 py-1 rounded border border-[var(--outline-strong)] text-center"
                    />
                  </div>
                ) : null}
              </div>

              <div className="md:col-span-2 flex justify-end">
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  disabled={creatorBusy}
                  icon={<Sparkles className="h-4 w-4" />}
                >
                  فحص التكرار وبناء بطاقة المعاينة
                </Button>
              </div>
            </form>

            {preview ? (
              <div className="mt-4 p-4 rounded-xl bg-[var(--surface-subtle)] border border-[var(--outline-strong)] space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-bold text-[var(--ink-primary)] flex items-center gap-1.5">
                    <Wrench className="h-4 w-4 text-purple-600" />
                    <span>بطاقة التوليد: {preview.card.id}</span>
                  </div>
                  <Badge tone={preview.recommendation.has_exact_conflict ? 'warning' : 'success'}>
                    {preview.recommendation.has_exact_conflict ? 'موجودة مسبقاً' : 'فريدة وجاهزة'}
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
                    placeholder="أدخل Developer PIN"
                    className="px-3 py-2 rounded-lg border border-[var(--outline-strong)] bg-[var(--surface-base)] text-sm"
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={creatorBusy || !devPin.trim()}
                    onClick={() => {
                      void handleBuildCreator();
                    }}
                  >
                    {creatorBusy ? 'جاري التوليد والفحص...' : 'توليد وفحص الحدود والتركيب'}
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>
        </div>
      ) : null}

      <ManagerPinModal
        open={approvingProposal !== null}
        title="تأكيد تنفيذ مقترح NexPilot برقم Owner PIN"
        description={approvingProposal?.summary_ar ?? 'يرجى إدخال رقم المدير/المالك لتنفيذ المقترح'}
        users={props.bootstrap.users}
        requireReason={false}
        busy={proposalBusy}
        onCancel={() => setApprovingProposal(null)}
        onConfirm={(approval) => handleApproveProposal(approval)}
      />

      <Modal
        open={rejectingProposal !== null}
        title="تأكيد رفض مقترح NexPilot"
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
            className="w-full px-3 py-2 rounded-lg border border-[var(--outline-strong)]"
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setRejectingProposal(null)}>
              إلغاء
            </Button>
            <Button type="submit" variant="danger" size="sm" disabled={proposalBusy}>
              تأكيد الرفض
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
