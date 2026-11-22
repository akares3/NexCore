import { useEffect, useState, type FormEvent } from 'react';
import {
  Building2,
  Database,
  HardDriveDownload,
  Plus,
  Puzzle,
  RefreshCw,
  Shield,
  Sparkles,
  Users,
  Warehouse,
} from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import { Badge, Card, Drawer, Modal, PageHeader } from '../components/UiPrimitives';
import { apiGet, apiPost, callKernelAction, resetSystemDatabase } from '../lib/api';
import {
  BACKUP_TYPE_AR,
  PROPOSAL_STATUS_AR,
  ROLE_AR,
  formatDateTime,
  translateErrorAr,
} from '../lib/format';
import type {
  AuthUser,
  BackupLogRecord,
  BootstrapData,
  ProposalRecord,
  VerticalPreset,
} from '../lib/types';

export function SettingsPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  onResetComplete: (nextBootstrap: BootstrapData | null, message: string) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [tab, setTab] = useState<'branches' | 'staff' | 'plugins' | 'pilot' | 'backups'>('branches');

  // Add Branch Drawer
  const [branchDrawerOpen, setBranchDrawerOpen] = useState<boolean>(false);
  const [branchName, setBranchName] = useState<string>('');
  const [branchCode, setBranchCode] = useState<string>('');
  const [branchAddress, setBranchAddress] = useState<string>('');
  const [branchPhone, setBranchPhone] = useState<string>('');
  const [branchWarehouseName, setBranchWarehouseName] = useState<string>('');
  const [branchBusy, setBranchBusy] = useState<boolean>(false);

  // Add Warehouse Drawer
  const [whDrawerOpen, setWhDrawerOpen] = useState<boolean>(false);
  const [whBranchId, setWhBranchId] = useState<string>(props.bootstrap.active_branch_id);
  const [whName, setWhName] = useState<string>('');
  const [whBusy, setWhBusy] = useState<boolean>(false);

  // Add Staff Drawer
  const [staffDrawerOpen, setStaffDrawerOpen] = useState<boolean>(false);
  const [staffName, setStaffName] = useState<string>('');
  const [staffRoleId, setStaffRoleId] = useState<string>('role_cashier');
  const [staffBranchId, setStaffBranchId] = useState<string>(props.bootstrap.active_branch_id);
  const [staffPin, setStaffPin] = useState<string>('');
  const [staffBusy, setStaffBusy] = useState<boolean>(false);

  // Plugins
  const [pluginBusy, setPluginBusy] = useState<boolean>(false);

  // Proposals
  const [pendingProposal, setPendingProposal] = useState<ProposalRecord | null>(null);
  const [rejectingProposal, setRejectingProposal] = useState<ProposalRecord | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('مرفوض من المالك');
  const [proposalBusy, setProposalBusy] = useState<boolean>(false);

  // Backups & Owner-PIN Reset
  const [backups, setBackups] = useState<BackupLogRecord[]>([]);
  const [backupBusy, setBackupBusy] = useState<boolean>(false);
  const [resetModalMode, setResetModalMode] = useState<'empty' | 'demo' | null>(null);
  const [resetOwnerPin, setResetOwnerPin] = useState<string>('');
  const [resetBusy, setResetBusy] = useState<boolean>(false);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const loadBackups = async (): Promise<void> => {
    try {
      const res = await apiGet<{ ok: boolean; error?: string; backups: BackupLogRecord[] }>(
        `/api/backups?branch_id=${encodeURIComponent(activeBranchId)}`,
      );
      setBackups(res.backups);
    } catch {
      // ignore initial
    }
  };

  useEffect(() => {
    void loadBackups();
  }, [activeBranchId]);

  const handleCreateBranch = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!branchName.trim()) return;
    setBranchBusy(true);
    try {
      await apiPost('/api/branches/setup', {
        name: branchName.trim(),
        code: branchCode.trim(),
        address: branchAddress.trim(),
        phone: branchPhone.trim(),
        warehouse_name: branchWarehouseName.trim() || undefined,
        preset: props.bootstrap.active_preset,
        actor_id: props.user.id,
        device_id: activeDeviceId,
      });
      setBranchDrawerOpen(false);
      setBranchName('');
      setBranchCode('');
      setBranchAddress('');
      setBranchPhone('');
      setBranchWarehouseName('');
      props.notify('success', 'تم إنشاء الفرع وتجهيز مخزنه وجهاز الكاشير وسياسة الضريبة بنجاح.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setBranchBusy(false);
    }
  };

  const handleCreateWarehouse = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!whName.trim()) return;
    setWhBusy(true);
    try {
      await apiPost('/api/warehouses', {
        branch_id: whBranchId,
        name: whName.trim(),
      });
      setWhDrawerOpen(false);
      setWhName('');
      props.notify('success', 'تم إضافة المخزن الجديد بنجاح.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setWhBusy(false);
    }
  };

  const handleCreateStaff = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!staffName.trim() || !staffPin.trim()) return;
    setStaffBusy(true);
    try {
      await callKernelAction({
        action: 'core.user.create',
        payload: {
          organization_id: props.bootstrap.organization.id,
          branch_id: staffBranchId || undefined,
          name: staffName.trim(),
          role_id: staffRoleId,
          pin_code: staffPin.trim(),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setStaffDrawerOpen(false);
      setStaffName('');
      setStaffPin('');
      props.notify('success', 'تم إنشاء حساب الموظف وتشفير الرقم السري (Argon2id) بنجاح.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setStaffBusy(false);
    }
  };

  const handleSwitchPreset = async (preset: VerticalPreset): Promise<void> => {
    setPluginBusy(true);
    try {
      await apiPost('/api/plugins/preset', {
        branch_id: activeBranchId,
        preset,
        actor_id: props.user.id,
        device_id: activeDeviceId,
      });
      props.notify('success', 'تم تبديل وضع النشاط والـ Plugins حياً في هذا الفرع.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setPluginBusy(false);
    }
  };

  const handleTogglePlugin = async (pluginId: string, nextEnabled: boolean): Promise<void> => {
    setPluginBusy(true);
    try {
      await apiPost('/api/plugins/toggle', {
        branch_id: activeBranchId,
        plugin_id: pluginId,
        enabled: nextEnabled,
        actor_id: props.user.id,
        device_id: activeDeviceId,
      });
      props.notify('success', nextEnabled ? 'تم تفعيل الإضافة بنجاح.' : 'تم إيقاف الإضافة.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setPluginBusy(false);
    }
  };

  const handleRunBackup = async (): Promise<void> => {
    setBackupBusy(true);
    try {
      await apiPost('/api/backups/run', {
        branch_id: activeBranchId,
        backup_type: 'daily_encrypted',
        actor_id: props.user.id,
        device_id: activeDeviceId,
      });
      props.notify('success', 'تم أخذ نسخة احتياطية مشفّرة (AES-256-GCM) بنجاح.');
      await loadBackups();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setBackupBusy(false);
    }
  };

  const handleReset = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!resetModalMode || !resetOwnerPin.trim()) return;
    setResetBusy(true);
    try {
      await resetSystemDatabase({
        mode: resetModalMode,
        ownerPin: resetOwnerPin.trim(),
      });
      const doneMode = resetModalMode;
      setResetModalMode(null);
      setResetOwnerPin('');
      props.onResetComplete(
        null,
        doneMode === 'empty'
          ? 'تم إعادة ضبط النظام إلى شركة جديدة فاضية من الصفر. سجّل الدخول مجدداً.'
          : 'تم إعادة تحميل بيانات كايرو ستوديو التجريبية. سجّل الدخول مجدداً.',
      );
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setResetBusy(false);
    }
  };

  const handleApproveProposal = async (approval: ManagerPinApproval): Promise<void> => {
    if (!pendingProposal) return;
    setProposalBusy(true);
    try {
      await apiPost('/api/proposals/approve', {
        proposal_id: pendingProposal.proposal_id,
        approver_user_id: approval.approverUserId,
        approver_pin: approval.pin,
        device_id: activeDeviceId,
        reason: approval.reason,
      });
      setPendingProposal(null);
      props.notify('success', 'تم اعتماد المقترح وتنفيذ الأمر.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setProposalBusy(false);
    }
  };

  const handleRejectProposal = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!rejectingProposal) return;
    setProposalBusy(true);
    try {
      await apiPost('/api/proposals/reject', {
        proposal_id: rejectingProposal.proposal_id,
        reason: rejectReason.trim() || 'تم الرفض من المالك',
      });
      setRejectingProposal(null);
      setRejectReason('مرفوض من المالك');
      props.notify('info', 'تم رفض المقترح وتسجيل القرار في سجل التدقيق.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setProposalBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="إعدادات الفروع، الفريق، الإضافات والنسخ الاحتياطي"
        subtitle="إدارة البنية التشغيلية لشركتك: إنشاء الفروع والمخازن والموظفين وتبديل الوحدات وأخذ النسخ المشفّرة"
      />

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {(
          [
            { id: 'branches', label: 'الفروع والمخازن', icon: <Building2 className="h-3.5 w-3.5" /> },
            { id: 'staff', label: 'الفريق والصلاحيات', icon: <Users className="h-3.5 w-3.5" /> },
            { id: 'plugins', label: 'نوع النشاط والـ Plugins', icon: <Puzzle className="h-3.5 w-3.5" /> },
            { id: 'pilot', label: 'مساعد الذكاء (NexPilot)', icon: <Sparkles className="h-3.5 w-3.5" /> },
            { id: 'backups', label: 'النسخ الاحتياطي ووضع البيانات', icon: <Database className="h-3.5 w-3.5" /> },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold ${
              tab === t.id
                ? 'bg-slate-900 text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {tab === 'branches' ? (
        <div className="space-y-6">
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-900">الفروع المسجّلة</h3>
              </div>
              <button
                type="button"
                onClick={() => setBranchDrawerOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>فرع جديد</span>
              </button>
            </div>
            <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {props.bootstrap.branches.map((b) => (
                <div
                  key={b.id}
                  className={`rounded-xl border p-4 text-xs ${
                    b.id === activeBranchId
                      ? 'border-indigo-300 bg-indigo-50/40'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-900">{b.name}</span>
                    <Badge tone={b.id === activeBranchId ? 'info' : 'neutral'}>{b.code}</Badge>
                  </div>
                  <p className="mt-1.5 text-slate-500">{b.address ?? 'بدون عنوان مسجل'}</p>
                  <p className="mt-0.5 text-slate-500 tabular-nums">{b.phone ?? 'بدون هاتف'}</p>
                </div>
              ))}
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Warehouse className="h-4 w-4 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-900">المخازن المرتبطة بالفروع</h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setWhBranchId(activeBranchId);
                  setWhDrawerOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>مخزن جديد</span>
              </button>
            </div>
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">اسم المخزن</th>
                  <th className="px-4 py-3 font-semibold">الفرع التابع</th>
                  <th className="px-4 py-3 font-semibold">النوع</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {props.bootstrap.warehouses.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-3 font-bold text-slate-900">{w.name}</td>
                    <td className="px-4 py-3 text-slate-600">{w.branch_name}</td>
                    <td className="px-4 py-3">
                      <Badge tone={w.is_default_prep_warehouse === 1 ? 'success' : 'neutral'}>
                        {w.is_default_prep_warehouse === 1 ? 'مخزن صرف الكاشير الرئيسي' : 'مخزن إضافي / مركزي'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      ) : null}

      {tab === 'staff' ? (
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <h3 className="text-sm font-bold text-slate-900">فريق العمل وأدوار الصلاحيات</h3>
            <button
              type="button"
              onClick={() => {
                setStaffBranchId(activeBranchId);
                setStaffDrawerOpen(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>إضافة موظف</span>
            </button>
          </div>
          <table className="w-full text-right text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-3 font-semibold">الاسم</th>
                <th className="px-4 py-3 font-semibold">الدور الوظيفي</th>
                <th className="px-4 py-3 font-semibold">أقصى خصم بدون مدير</th>
                <th className="px-4 py-3 font-semibold">التشفير</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {props.bootstrap.users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-bold text-slate-900">{u.name}</td>
                  <td className="px-4 py-3">
                    <Badge tone={u.role_code === 'owner' || u.role_code === 'manager' ? 'info' : 'neutral'}>
                      {ROLE_AR[u.role_code] ?? u.role_name}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 tabular-nums">
                    {(u.max_order_discount_bps / 100).toFixed(0)}%
                  </td>
                  <td className="px-4 py-3 text-emerald-700 font-semibold">Argon2id PIN</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      {tab === 'plugins' ? (
        <div className="space-y-5">
          <Card className="p-5">
            <h3 className="mb-1 text-sm font-bold text-slate-900">اختيار نوع النشاط (Presets)</h3>
            <p className="mb-4 text-xs text-slate-500">
              يمكنك تحويل نفس المنصة لحظياً لتناسب متجر ملابس/تجزئة أو مطعم وكافيه أو نشاط مختلط.
            </p>
            <div className="grid gap-3 md:grid-cols-3">
              {(
                [
                  {
                    id: 'retail',
                    title: 'تجزئة ومحلات ملابس (Retail)',
                    desc: 'باركود سريع + قفل أسعار + عملاء VIP بدون مطبخ.',
                  },
                  {
                    id: 'fnb',
                    title: 'مطعم وكافيه (F&B)',
                    desc: 'تفعيل شاشة المطبخ والبار والطاولات ورسوم الخدمة.',
                  },
                  {
                    id: 'hybrid',
                    title: 'الوضع المختلط (Hybrid)',
                    desc: 'بيع تجزئة + بار/مطبخ معاً في نفس الكاشير.',
                  },
                ] as const
              ).map((preset) => {
                const active = props.bootstrap.active_preset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={pluginBusy}
                    onClick={() => void handleSwitchPreset(preset.id)}
                    className={`rounded-xl border p-4 text-right transition-all ${
                      active
                        ? 'border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold text-slate-900">{preset.title}</span>
                      {active ? <Badge tone="info">نشط</Badge> : null}
                    </div>
                    <p className="mt-1.5 text-[11px] text-slate-500">{preset.desc}</p>
                  </button>
                );
              })}
            </div>
          </Card>

          <Card className="p-5">
            <h3 className="mb-3 text-sm font-bold text-slate-900">الوحدات البرمجية المفعّلة</h3>
            <div className="grid gap-3 md:grid-cols-2">
              {props.bootstrap.plugins.map((p) => (
                <div
                  key={p.manifest.id}
                  className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 p-3.5 text-xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-extrabold text-slate-900">{p.manifest.brand_name}</span>
                      <span className="text-slate-600">— {p.manifest.title_ar}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">{p.manifest.description_ar}</p>
                  </div>
                  <button
                    type="button"
                    disabled={pluginBusy}
                    onClick={() => void handleTogglePlugin(p.manifest.id, !p.is_enabled)}
                    className={`shrink-0 rounded-lg px-3 py-1.5 text-[11px] font-bold ${
                      p.is_enabled
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                        : 'bg-slate-100 text-slate-600 border border-slate-200 hover:bg-slate-200'
                    }`}
                  >
                    {p.is_enabled ? 'مفعّل' : 'متوقف'}
                  </button>
                </div>
              ))}
            </div>
          </Card>
        </div>
      ) : null}

      {tab === 'pilot' ? (
        <Card className="p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">سجل مقترحات المساعد الذكي (NexPilot)</h3>
            <p className="text-xs text-slate-500">
              بوابة الأمان تمنع أي وكيل ذكاء اصطناعي من التعديل المباشر — ينفذ فقط مسودة Dry-Run بانتظار موافقة + PIN المالك.
            </p>
          </div>
          {props.bootstrap.proposals.length === 0 ? (
            <div className="rounded-xl bg-slate-50 p-6 text-center text-xs text-slate-400">
              لا توجد مقترحات مسجلة حالياً.
            </div>
          ) : (
            <div className="space-y-3">
              {props.bootstrap.proposals.map((p) => (
                <div key={p.proposal_id} className="rounded-xl border border-slate-200 p-4 text-xs">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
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
                    <span className="text-slate-400">{formatDateTime(p.created_at)}</span>
                  </div>
                  <p className="font-semibold text-slate-800">{p.summary_ar}</p>
                  {p.status === 'pending_approval' ? (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setPendingProposal(p)}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 font-bold text-white hover:bg-indigo-700"
                      >
                        اعتماد بـ PIN وتنفيذ
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRejectReason('مرفوض من المالك');
                          setRejectingProposal(p);
                        }}
                        className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 font-bold text-rose-700 hover:bg-rose-100"
                      >
                        رفض المقترح
                      </button>
                    </div>
                  ) : (
                    <div className="mt-2.5 space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                      <div>
                        <span className="font-semibold">تاريخ القرار: </span>
                        <span>{formatDateTime(p.decided_at)}</span>
                      </div>
                      {p.decided_by_user_id ? (
                        <div>
                          <span className="font-semibold">المعتمد/المراجع: </span>
                          <span className="tabular-nums">{p.decided_by_user_id}</span>
                        </div>
                      ) : null}
                      {p.decision_reason ? (
                        <div>
                          <span className="font-semibold">السبب: </span>
                          <span>{p.decision_reason}</span>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {tab === 'backups' ? (
        <div className="space-y-5">
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                  <Shield className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    النسخ الاحتياطي المشفّر (AES-256-GCM)
                  </h3>
                  <p className="text-xs text-slate-500">
                    تُحفظ النسخة محلياً بصيغة مشفّرة بالكامل مع التحقق من البصمة SHA-256.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => void handleRunBackup()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <HardDriveDownload className="h-4 w-4" />
                <span>{backupBusy ? 'جاري التشفير...' : 'أخذ نسخة احتياطية مشفّرة الآن'}</span>
              </button>
            </div>

            {backups.length > 0 ? (
              <div className="mt-4 overflow-x-auto border-t border-slate-200 pt-3">
                <table className="w-full text-right text-xs">
                  <thead className="text-slate-500">
                    <tr>
                      <th className="pb-2 font-semibold">التاريخ</th>
                      <th className="pb-2 font-semibold">النوع</th>
                      <th className="pb-2 font-semibold">المسار</th>
                      <th className="pb-2 font-semibold">التشفير</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {backups.map((b) => (
                      <tr key={b.id}>
                        <td className="py-2 text-slate-600">{formatDateTime(b.created_at)}</td>
                        <td className="py-2 font-semibold text-slate-800">
                          {BACKUP_TYPE_AR[b.backup_type] ?? b.backup_type}
                        </td>
                        <td className="py-2 text-[11px] text-slate-500 tabular-nums" dir="ltr">
                          {b.file_path}
                        </td>
                        <td className="py-2">
                          <Badge tone={b.encryption_verified === 1 ? 'success' : 'warning'}>
                            {b.encryption_verified === 1 ? 'AES-256 محقق' : 'غير متحقق'}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-4 text-xs text-slate-400">لم يتم أخذ أي نسخة احتياطية بعد.</p>
            )}
          </Card>

          <Card className="border-amber-200 bg-amber-50/40 p-5">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div>
                <h3 className="text-sm font-bold text-slate-900">تبديل أو إعادة ضبط بيانات النظام</h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  اختر البدء بقاعدة بيانات فارغة لإدخال بيانات شركتك الحقيقية، أو إعادة تحميل بيانات كايرو ستوديو التجريبية.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={resetBusy}
                  onClick={() => {
                    setResetOwnerPin('');
                    setResetModalMode('empty');
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50"
                >
                  بدء شركة فاضية من الصفر
                </button>
                <button
                  type="button"
                  disabled={resetBusy}
                  onClick={() => {
                    setResetOwnerPin('');
                    setResetModalMode('demo');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${resetBusy ? 'animate-spin' : ''}`} />
                  <span>تحميل بيانات العرض (Demo)</span>
                </button>
              </div>
            </div>
          </Card>
        </div>
      ) : null}

      {/* Add Branch Drawer */}
      <Drawer
        open={branchDrawerOpen}
        title="إنشاء فرع جديد"
        subtitle="ينشئ الفرع + مخزن تلقائي + جهاز كاشير + سياسة ضريبة 14%"
        onClose={() => setBranchDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateBranch(e);
          }}
          className="space-y-3.5 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-slate-700">اسم الفرع</label>
            <input
              type="text"
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              placeholder="مثال: فرع الزمالك / فرع الإسكندرية"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">كود الفرع (اختياري)</label>
            <input
              type="text"
              value={branchCode}
              onChange={(e) => setBranchCode(e.target.value)}
              placeholder="مثال: BR-ZMLK"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">اسم المخزن الافتراضي</label>
            <input
              type="text"
              value={branchWarehouseName}
              onChange={(e) => setBranchWarehouseName(e.target.value)}
              placeholder="سيُسمّى مخزن [اسم الفرع] إذا تركته فارغاً"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">العنوان</label>
            <input
              type="text"
              value={branchAddress}
              onChange={(e) => setBranchAddress(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">الهاتف</label>
            <input
              type="tel"
              value={branchPhone}
              onChange={(e) => setBranchPhone(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 tabular-nums"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setBranchDrawerOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={branchBusy}
              className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white"
            >
              {branchBusy ? 'جاري الإنشاء...' : 'إنشاء الفرع'}
            </button>
          </div>
        </form>
      </Drawer>

      {/* Add Warehouse Drawer */}
      <Drawer
        open={whDrawerOpen}
        title="إضافة مخزن جديد"
        onClose={() => setWhDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateWarehouse(e);
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-slate-700">تابع لفرع</label>
            <select
              value={whBranchId}
              onChange={(e) => setWhBranchId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
            >
              {props.bootstrap.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">اسم المخزن</label>
            <input
              type="text"
              value={whName}
              onChange={(e) => setWhName(e.target.value)}
              placeholder="مثال: مخزن التوزيع المركزي"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setWhDrawerOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={whBusy}
              className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white"
            >
              {whBusy ? 'جاري الحفظ...' : 'إضافة المخزن'}
            </button>
          </div>
        </form>
      </Drawer>

      {/* Add Staff Drawer */}
      <Drawer
        open={staffDrawerOpen}
        title="إضافة موظف جديد للنظام"
        subtitle="يتم تشفير الرقم السري (PIN) تلقائياً بخوارزمية Argon2id"
        onClose={() => setStaffDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateStaff(e);
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-slate-700">اسم الموظف</label>
            <input
              type="text"
              value={staffName}
              onChange={(e) => setStaffName(e.target.value)}
              placeholder="مثال: محمد — كاشير مسائي"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">الدور والصلاحية</label>
            <select
              value={staffRoleId}
              onChange={(e) => setStaffRoleId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
            >
              {props.bootstrap.roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {ROLE_AR[r.code] ?? r.name} (خصم حتى {(r.max_order_discount_bps / 100).toFixed(0)}%)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">الفرع</label>
            <select
              value={staffBranchId}
              onChange={(e) => setStaffBranchId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
            >
              {props.bootstrap.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">رقم الدخول (PIN)</label>
            <input
              type="password"
              inputMode="numeric"
              minLength={4}
              value={staffPin}
              onChange={(e) => setStaffPin(e.target.value)}
              placeholder="مثال: 5566"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-center text-base font-bold tracking-widest tabular-nums"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setStaffDrawerOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={staffBusy}
              className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white"
            >
              {staffBusy ? 'جاري الحفظ...' : 'حفظ الموظف'}
            </button>
          </div>
        </form>
      </Drawer>

      <ManagerPinModal
        open={pendingProposal !== null}
        title="اعتماد وتنفيذ مقترح NexPilot"
        description={pendingProposal?.summary_ar ?? ''}
        users={props.bootstrap.users}
        defaultReason="موافقة المالك على مقترح الذكاء الاصطناعي"
        busy={proposalBusy}
        onCancel={() => setPendingProposal(null)}
        onConfirm={handleApproveProposal}
      />

      <Modal
        open={rejectingProposal !== null}
        title="رفض مقترح NexPilot"
        onClose={() => setRejectingProposal(null)}
      >
        <form
          onSubmit={(e) => {
            void handleRejectProposal(e);
          }}
          className="space-y-4 text-xs"
        >
          <p className="rounded-lg bg-slate-50 p-3 font-medium text-slate-700">
            {rejectingProposal?.summary_ar}
          </p>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">سبب الرفض</label>
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="اكتب سبب رفض المقترح..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRejectingProposal(null)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={proposalBusy}
              className="rounded-lg bg-rose-600 px-4 py-2 font-bold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {proposalBusy ? 'جاري الحفظ...' : 'تأكيد الرفض'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={resetModalMode !== null}
        title={
          resetModalMode === 'empty'
            ? 'تأكيد بدء شركة جديدة من الصفر'
            : 'تأكيد تحميل بيانات العرض التجريبية'
        }
        onClose={() => {
          setResetModalMode(null);
          setResetOwnerPin('');
        }}
      >
        <form
          onSubmit={(e) => {
            void handleReset(e);
          }}
          className="space-y-4 text-xs"
        >
          <p className="leading-relaxed text-slate-600">
            هذا الإجراء يعيد تهيئة قاعدة البيانات بالكامل وينهي كل الجلسات النشطة. أدخل رقم الـ PIN الخاص بالمالك للتأكيد.
          </p>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              الرقم السري للمالك (Owner PIN)
            </label>
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              value={resetOwnerPin}
              onChange={(e) => setResetOwnerPin(e.target.value)}
              placeholder="••••"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-center text-lg font-bold tracking-[0.35em] tabular-nums"
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setResetModalMode(null);
                setResetOwnerPin('');
              }}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={resetBusy || !resetOwnerPin.trim()}
              className="rounded-lg bg-rose-600 px-4 py-2 font-bold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {resetBusy ? 'جاري التنفيذ...' : 'تأكيد إعادة الضبط'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
