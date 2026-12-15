import { useEffect, useState, type FormEvent } from 'react';
import {
  Building2,
  CheckCircle2,
  Database,
  Download,
  Edit3,
  FileSearch,
  HardDriveDownload,
  Lock,
  Plus,
  Printer,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldCheck,
  Sparkles,
  Users,
  Warehouse,
} from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import { DataImportPanel } from '../components/DataImportPanel';
import { PrintSettingsPanel } from '../components/PrintSettingsPanel';
import {
  Badge,
  Button,
  Card,
  Drawer,
  Modal,
  PageHeader,
} from '../components/UiPrimitives';
import {
  apiGet,
  apiPost,
  callKernelAction,
  fetchAuditLogsApi,
  fetchAutoLockConfigApi,
  fetchBackupScheduleApi,
  fetchShiftControlsApi,
  resetSystemDatabase,
  restoreBackupSafeApi,
  saveAutoLockConfigApi,
  saveBackupScheduleApi,
  saveShiftControlsApi,
  verifyBackupDeepApi,
} from '../lib/api';
import {
  BACKUP_TYPE_AR,
  PROPOSAL_STATUS_AR,
  ROLE_AR,
  formatDateTime,
  translateError,
} from '../lib/format';
import { PHASE13_CAPABILITY_ITEMS, useI18n } from '../lib/i18n';
import { getActivePluginDependents, getTransitiveActivePluginDependents } from '../lib/uxHelpers';
import { PluginSlotHost } from '../plugins/slot-registry';
import type {
  AuthUser,
  BackupLogRecord,
  BackupScheduleConfigDto,
  BackupSchedulerStatusDto,
  BootstrapData,
  BranchRecord,
  DelegatedPermissionRecordDto,
  NavRoute,
  ProposalRecord,
  VerticalPreset,
  WarehouseRecord,
} from '../lib/types';

export { getActivePluginDependents };

export type SettingsTabId =
  | 'branches'
  | 'staff'
  | 'printing'
  | 'plugins'
  | 'pilot'
  | 'backups'
  | 'import'
  | 'audit';

function normalizeSettingsTab(raw?: string): SettingsTabId {
  if (
    raw === 'branches' ||
    raw === 'staff' ||
    raw === 'printing' ||
    raw === 'plugins' ||
    raw === 'pilot' ||
    raw === 'backups' ||
    raw === 'import' ||
    raw === 'audit'
  ) {
    return raw;
  }
  return 'branches';
}

export function SettingsPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  activeTab?: string;
  onTabChange?: (tab: SettingsTabId) => void;
  onNavigate?: (route: NavRoute) => void;
  onRefresh: () => Promise<void>;
  onResetComplete: (nextBootstrap: BootstrapData | null, message: string) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();
  const [tab, setTab] = useState<SettingsTabId>(() => normalizeSettingsTab(props.activeTab));

  useEffect(() => {
    if (props.activeTab) {
      setTab(normalizeSettingsTab(props.activeTab));
    }
  }, [props.activeTab]);

  const selectTab = (next: SettingsTabId): void => {
    setTab(next);
    props.onTabChange?.(next);
  };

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

  // Audited Edit Drawers (Branches / Warehouses / Staff)
  const [editingBranch, setEditingBranch] = useState<BranchRecord | null>(null);
  const [editBranchName, setEditBranchName] = useState<string>('');
  const [editBranchAddress, setEditBranchAddress] = useState<string>('');
  const [editBranchPhone, setEditBranchPhone] = useState<string>('');
  const [editBranchActive, setEditBranchActive] = useState<boolean>(true);
  const [editBranchBusy, setEditBranchBusy] = useState<boolean>(false);

  const [editingWh, setEditingWh] = useState<WarehouseRecord | null>(null);
  const [editWhName, setEditWhName] = useState<string>('');
  const [editWhDefault, setEditWhDefault] = useState<boolean>(false);
  const [editWhActive, setEditWhActive] = useState<boolean>(true);
  const [editWhBusy, setEditWhBusy] = useState<boolean>(false);

  const [editingUser, setEditingUser] = useState<AuthUser | null>(null);
  const [editUserName, setEditUserName] = useState<string>('');
  const [editUserRoleId, setEditUserRoleId] = useState<string>('role_cashier');
  const [editUserBranchId, setEditUserBranchId] = useState<string>('');
  const [editUserPin, setEditUserPin] = useState<string>('');
  const [editUserActive, setEditUserActive] = useState<boolean>(true);
  const [editUserBusy, setEditUserBusy] = useState<boolean>(false);

  // Plugins (gated by Developer PIN)
  const [pluginBusy, setPluginBusy] = useState<boolean>(false);
  const [pendingPluginOp, setPendingPluginOp] = useState<
    | { kind: 'preset'; preset: VerticalPreset }
    | { kind: 'toggle'; pluginId: string; nextEnabled: boolean; cascadeDependents?: boolean; dependentNames?: string[] }
    | null
  >(null);
  const [devPinInput, setDevPinInput] = useState<string>('');

  // Proposals
  const [pendingProposal, setPendingProposal] = useState<ProposalRecord | null>(null);
  const [rejectingProposal, setRejectingProposal] = useState<ProposalRecord | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('مرفوض من المالك');
  const [proposalBusy, setProposalBusy] = useState<boolean>(false);

  // Backups & Owner-PIN Reset / Verify / Safe Restore
  const [backups, setBackups] = useState<BackupLogRecord[]>([]);
  const [backupBusy, setBackupBusy] = useState<boolean>(false);
  const [verifyingBackupId, setVerifyingBackupId] = useState<string | null>(null);
  const [backupVerifications, setBackupVerifications] = useState<
    Record<string, Awaited<ReturnType<typeof verifyBackupDeepApi>>>
  >({});
  const [restoreTargetBackup, setRestoreTargetBackup] = useState<BackupLogRecord | null>(null);
  const [restoreOwnerPin, setRestoreOwnerPin] = useState<string>('');
  const [restoreBusy, setRestoreBusy] = useState<boolean>(false);
  const [resetModalMode, setResetModalMode] = useState<'empty' | 'demo' | null>(null);
  const [resetOwnerPin, setResetOwnerPin] = useState<string>('');
  const [resetBusy, setResetBusy] = useState<boolean>(false);

  // Phase 12: Backup Schedule, Auto-Lock & Branch Shift Controls
  const [backupSchedule, setBackupSchedule] = useState<BackupScheduleConfigDto>({
    enabled: true,
    hour: 3,
    minute: 0,
    catch_up_after_hours: 24,
    retain_daily: 7,
    retain_weekly: 4,
    retain_monthly: 12,
    secondary_dir: null,
  });
  const [backupStatus, setBackupStatus] = useState<BackupSchedulerStatusDto | null>(null);
  const [scheduleBusy, setScheduleBusy] = useState<boolean>(false);
  const [autoLockEnabled, setAutoLockEnabled] = useState<boolean>(
    props.bootstrap.security_auto_lock?.enabled ?? true,
  );
  const [autoLockMinutes, setAutoLockMinutes] = useState<string>(
    String(props.bootstrap.security_auto_lock?.idle_minutes ?? 5),
  );
  const [writeOffCapEgp, setWriteOffCapEgp] = useState<string>(
    String((props.bootstrap.shift_controls?.write_off_approval_cap_piasters ?? 50000) / 100),
  );
  const [drawerAlertEgp, setDrawerAlertEgp] = useState<string>(
    String((props.bootstrap.shift_controls?.drawer_cash_alert_piasters ?? 500000) / 100),
  );
  const [kdsAutoFire, setKdsAutoFire] = useState<boolean>(
    props.bootstrap.shift_controls?.kds_auto_fire_on_pay ?? true,
  );
  const [controlsBusy, setControlsBusy] = useState<boolean>(false);

  // Phase 10: Read-Only Audit Log tab
  const canViewAudit =
    props.user.role_code === 'owner' ||
    props.user.role_code === 'accountant' ||
    props.user.role_code === 'manager';
  const isOwnerUser = props.user.role_code === 'owner';
  const [auditEntries, setAuditEntries] = useState<
    Awaited<ReturnType<typeof fetchAuditLogsApi>>['entries']
  >([]);
  const [auditTotal, setAuditTotal] = useState<number>(0);
  const [auditLoading, setAuditLoading] = useState<boolean>(false);
  const [auditActionFilter, setAuditActionFilter] = useState<string>('');
  const [auditActorFilter, setAuditActorFilter] = useState<string>('');

  // Phase 13: Owner-Only Delegated Access Management
  const delegatableStaff = props.bootstrap.users.filter(
    (u) => u.role_code !== 'owner' && u.role_code !== 'ai_agent',
  );
  const [delegations, setDelegations] = useState<DelegatedPermissionRecordDto[]>([]);
  const [delegationsLoading, setDelegationsLoading] = useState<boolean>(false);
  const [delegationBusyKey, setDelegationBusyKey] = useState<string | null>(null);
  const [selectedDelegateUserId, setSelectedDelegateUserId] = useState<string>(
    delegatableStaff[0]?.id ?? '',
  );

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
    void fetchBackupScheduleApi()
      .then((res) => {
        setBackupSchedule(res.schedule);
        setBackupStatus(res.status);
      })
      .catch(() => {});
    void fetchAutoLockConfigApi()
      .then((cfg) => {
        setAutoLockEnabled(cfg.enabled);
        setAutoLockMinutes(String(cfg.idle_minutes));
      })
      .catch(() => {});
    void fetchShiftControlsApi(activeBranchId)
      .then((ctrl) => {
        setWriteOffCapEgp(String(Math.round(ctrl.write_off_approval_cap_piasters / 100)));
        setDrawerAlertEgp(String(Math.round(ctrl.drawer_cash_alert_piasters / 100)));
        setKdsAutoFire(ctrl.kds_auto_fire_on_pay);
      })
      .catch(() => {});
  }, [activeBranchId]);

  const handleSaveBranchControls = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setControlsBusy(true);
    try {
      const capNum = Math.max(0, Math.round(Number.parseFloat(writeOffCapEgp || '0') * 100));
      const alertNum = Math.max(0, Math.round(Number.parseFloat(drawerAlertEgp || '0') * 100));
      await saveShiftControlsApi({
        branch_id: activeBranchId,
        write_off_approval_cap_piasters: Number.isFinite(capNum) ? capNum : 50000,
        drawer_cash_alert_piasters: Number.isFinite(alertNum) ? alertNum : 500000,
        kds_auto_fire_on_pay: kdsAutoFire,
      });
      if (props.user.role_code === 'owner') {
        const mins = Number.parseInt(autoLockMinutes || '5', 10);
        await saveAutoLockConfigApi({
          enabled: autoLockEnabled,
          idle_minutes: Number.isFinite(mins) && mins >= 1 ? Math.min(240, mins) : 5,
        });
      }
      props.notify('success', tx('تم حفظ ضوابط الفرع والأمان', 'Branch controls saved'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setControlsBusy(false);
    }
  };

  const handleSaveBackupSchedule = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setScheduleBusy(true);
    try {
      const res = await saveBackupScheduleApi({
        ...backupSchedule,
        secondary_dir: backupSchedule.secondary_dir?.trim() || null,
      });
      setBackupSchedule(res.schedule);
      setBackupStatus(res.status);
      props.notify('success', tx('تم حفظ جدولة النسخ الاحتياطي', 'Backup schedule saved'));
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setScheduleBusy(false);
    }
  };

  const loadAuditLogs = async (): Promise<void> => {
    if (!canViewAudit) return;
    setAuditLoading(true);
    try {
      const res = await fetchAuditLogsApi({
        branchId: activeBranchId,
        actionName: auditActionFilter.trim() || undefined,
        actorType: auditActorFilter || undefined,
        limit: 100,
      });
      setAuditEntries(res.entries);
      setAuditTotal(res.total_count);
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setAuditLoading(false);
    }
  };

  const loadDelegatedPermissions = async (): Promise<void> => {
    if (!isOwnerUser) return;
    setDelegationsLoading(true);
    try {
      const res = await callKernelAction<{
        capabilities: readonly string[];
        delegations: DelegatedPermissionRecordDto[];
      }>({
        action: 'core.permission.listDelegated',
        payload: {},
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setDelegations(res.delegations ?? []);
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setDelegationsLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'staff' && isOwnerUser) {
      void loadDelegatedPermissions();
    }
  }, [tab, isOwnerUser, props.bootstrap.users.length]);

  useEffect(() => {
    if (!selectedDelegateUserId && delegatableStaff[0]) {
      setSelectedDelegateUserId(delegatableStaff[0].id);
    }
  }, [delegatableStaff.length, selectedDelegateUserId]);

  const handleToggleDelegatedCapability = async (
    userId: string,
    permissionCode: string,
    currentlyActive: boolean,
  ): Promise<void> => {
    const busyKey = `${userId}:${permissionCode}`;
    setDelegationBusyKey(busyKey);
    try {
      await callKernelAction({
        action: currentlyActive ? 'core.permission.revoke' : 'core.permission.grant',
        payload: {
          user_id: userId,
          permission_code: permissionCode,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify(
        'success',
        currentlyActive
          ? tx('تم سحب الصلاحية بنجاح.', 'Access revoked.')
          : tx('تم تفويض الصلاحية بنجاح.', 'Access granted.'),
      );
      await loadDelegatedPermissions();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setDelegationBusyKey(null);
    }
  };

  useEffect(() => {
    if (tab === 'audit' && canViewAudit) {
      void loadAuditLogs();
    }
  }, [tab, activeBranchId, auditActorFilter]);

  const handleVerifyBackupDeep = async (backupId: string): Promise<void> => {
    setVerifyingBackupId(backupId);
    try {
      const v = await verifyBackupDeepApi(backupId);
      setBackupVerifications((prev) => ({ ...prev, [backupId]: v }));
      props.notify(
        'success',
        tx(
          `النسخة سليمة ومشفرة (${v.tableCount} جدول — فحص ${v.integrityCheck}).`,
          `Backup verified (${v.tableCount} tables — ${v.integrityCheck}).`,
        ),
      );
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setVerifyingBackupId(null);
    }
  };

  const handleSafeRestore = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!restoreTargetBackup || !restoreOwnerPin.trim()) return;
    setRestoreBusy(true);
    try {
      const res = await restoreBackupSafeApi({
        backupId: restoreTargetBackup.id,
        ownerPin: restoreOwnerPin.trim(),
      });
      setRestoreTargetBackup(null);
      setRestoreOwnerPin('');
      props.onResetComplete(
        null,
        tx(
          `تم استرجاع النسخة بنجاح بعد أخذ نسخة أمان (${res.safety_backup_id}). سجّل الدخول مجدداً.`,
          `Backup restored safely after safety snapshot (${res.safety_backup_id}). Please sign in again.`,
        ),
      );
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setRestoreBusy(false);
    }
  };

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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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
      props.notify('success', tx('تم إضافة الموظف وحفظ رمز الدخول بنجاح', 'Staff member created'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setStaffBusy(false);
    }
  };

  const handleSwitchPreset = (preset: VerticalPreset): void => {
    setDevPinInput('');
    setPendingPluginOp({ kind: 'preset', preset });
  };

  const handleTogglePlugin = (pluginId: string, nextEnabled: boolean): void => {
    if (!nextEnabled) {
      const activeDependents = getTransitiveActivePluginDependents(pluginId, props.bootstrap.plugins);
      if (activeDependents.length > 0) {
        setDevPinInput('');
        setPendingPluginOp({
          kind: 'toggle',
          pluginId,
          nextEnabled: false,
          cascadeDependents: true,
          dependentNames: activeDependents.map((d) => d.manifest.brand_name),
        });
        return;
      }
    }
    setDevPinInput('');
    setPendingPluginOp({ kind: 'toggle', pluginId, nextEnabled, cascadeDependents: false });
  };

  const handleConfirmPluginOp = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!pendingPluginOp || !devPinInput.trim()) return;
    setPluginBusy(true);
    try {
      if (pendingPluginOp.kind === 'preset') {
        await apiPost('/api/plugins/preset', {
          branch_id: activeBranchId,
          preset: pendingPluginOp.preset,
          developer_pin: devPinInput.trim(),
          actor_id: props.user.id,
          device_id: activeDeviceId,
        });
        props.notify('success', 'تم تبديل وضع النشاط بنجاح.');
      } else {
        await apiPost('/api/plugins/toggle', {
          branch_id: activeBranchId,
          plugin_id: pendingPluginOp.pluginId,
          enabled: pendingPluginOp.nextEnabled,
          cascade_dependents: pendingPluginOp.cascadeDependents === true,
          developer_pin: devPinInput.trim(),
          actor_id: props.user.id,
          device_id: activeDeviceId,
        });
        props.notify(
          'success',
          pendingPluginOp.nextEnabled
            ? 'تم تفعيل الإضافة.'
            : pendingPluginOp.cascadeDependents
              ? 'تم تعطيل الإضافة والتابعين لها.'
              : 'تم إيقاف الإضافة.',
        );
      }
      setPendingPluginOp(null);
      setDevPinInput('');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setProposalBusy(false);
    }
  };

  const handleUpdateBranch = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!editingBranch) return;
    setEditBranchBusy(true);
    try {
      await callKernelAction({
        action: 'core.branch.update',
        payload: {
          branch_id: editingBranch.id,
          name: editBranchName.trim(),
          address: editBranchAddress.trim() || null,
          phone: editBranchPhone.trim() || null,
          is_active: editBranchActive ? 1 : 0,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setEditingBranch(null);
      props.notify('success', tx('تم تحديث بيانات الفرع', 'Branch updated'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setEditBranchBusy(false);
    }
  };

  const handleUpdateWarehouse = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!editingWh) return;
    setEditWhBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.warehouse.update',
        payload: {
          warehouse_id: editingWh.id,
          name: editWhName.trim(),
          is_default_prep_warehouse: editWhDefault ? 1 : 0,
          is_active: editWhActive ? 1 : 0,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setEditingWh(null);
      props.notify('success', tx('تم تحديث بيانات المخزن', 'Warehouse updated'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setEditWhBusy(false);
    }
  };

  const handleUpdateUser = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!editingUser) return;
    setEditUserBusy(true);
    try {
      await callKernelAction({
        action: 'core.user.update',
        payload: {
          user_id: editingUser.id,
          name: editUserName.trim(),
          role_id: editUserRoleId,
          branch_id: editUserBranchId || null,
          pin_code: editUserPin.trim() || undefined,
          is_active: editUserActive ? 1 : 0,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setEditingUser(null);
      setEditUserPin('');
      props.notify('success', tx('تم تحديث بيانات الموظف', 'Staff member updated'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setEditUserBusy(false);
    }
  };

  const visibleBranches = props.bootstrap.all_branches ?? props.bootstrap.branches;
  const visibleWarehouses = props.bootstrap.all_warehouses ?? props.bootstrap.warehouses;

  const pluginBrandMap = new Map(
    props.bootstrap.plugins.map((pl) => [pl.manifest.id, pl.manifest.brand_name]),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('settingsTitle')}
        subtitle={tx('الفروع والمخازن والفريق وقوالب الطباعة والنسخ الاحتياطي', 'Branches, team, print templates, and backups')}
      />

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[var(--outline-subtle)] pb-3">
        {(
          [
            { id: 'branches', label: t('settingsTabBranches'), icon: <Building2 className="h-3.5 w-3.5" /> },
            { id: 'staff', label: t('settingsTabStaff'), icon: <Users className="h-3.5 w-3.5" /> },
            { id: 'printing', label: t('settingsTabPrinting'), icon: <Printer className="h-3.5 w-3.5" /> },
            { id: 'plugins', label: t('settingsTabPlugins'), icon: <Puzzle className="h-3.5 w-3.5" /> },
            { id: 'pilot', label: t('routePilot'), icon: <Sparkles className="h-3.5 w-3.5" /> },
            { id: 'backups', label: t('settingsTabBackups'), icon: <Database className="h-3.5 w-3.5" /> },
            ...(props.user.role_code === 'owner'
              ? [
                  {
                    id: 'import' as const,
                    label: tx('استيراد البيانات', 'Data Import'),
                    icon: <Download className="h-3.5 w-3.5" />,
                  },
                ]
              : []),
            ...(canViewAudit
              ? [
                  {
                    id: 'audit' as const,
                    label: tx('سجل الرقابة', 'Audit Log'),
                    icon: <FileSearch className="h-3.5 w-3.5" />,
                  },
                ]
              : []),
          ] as const
        ).map((tabItem) => (
          <Button
            key={tabItem.id}
            type="button"
            variant={tab === tabItem.id ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => selectTab(tabItem.id)}
            icon={tabItem.icon}
          >
            {tabItem.label}
          </Button>
        ))}
      </div>

      {/* Plugin Settings Panels Slot Host */}
      <PluginSlotHost
        slotKind="settings_panel"
        context={{
          bootstrap: props.bootstrap,
          user: props.user,
          onNavigate: (target) => props.onNavigate?.(typeof target === 'string' ? target : target.route),
          onRefresh: props.onRefresh,
          notify: props.notify,
        }}
      />

      {tab === 'branches' ? (
        <div className="space-y-6">
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-[var(--ink-secondary)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('الفروع المسجّلة', 'Registered Branches')}
                </h3>
              </div>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setBranchDrawerOpen(true)}
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {tx('فرع جديد', 'Add Branch')}
              </Button>
            </div>
            <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {visibleBranches.map((b) => (
                <div
                  key={b.id}
                  className={`rounded-[var(--radius-card)] border p-4 text-xs ${
                    b.is_active === 0
                      ? 'border-dashed border-[var(--outline-strong)] bg-[var(--surface-subtle)] opacity-75'
                      : b.id === activeBranchId
                        ? 'border-[var(--tone-info-border)] bg-[var(--tone-info-bg)]'
                        : 'border-[var(--outline-subtle)] bg-[var(--surface-base)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[var(--ink-primary)]">{b.name}</span>
                    <div className="flex items-center gap-1.5">
                      <Badge tone={b.is_active === 0 ? 'neutral' : b.id === activeBranchId ? 'info' : 'success'}>
                        {b.is_active === 0 ? t('inactive') : b.code}
                      </Badge>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingBranch(b);
                          setEditBranchName(b.name);
                          setEditBranchAddress(b.address ?? '');
                          setEditBranchPhone(b.phone ?? '');
                          setEditBranchActive(b.is_active !== 0);
                        }}
                        aria-label={t('edit')}
                        className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-1 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="mt-1.5 text-[var(--ink-secondary)]">
                    {b.address ?? tx('بدون عنوان', 'No address')}
                  </p>
                  <p className="mt-0.5 text-[var(--ink-muted)] tabular-nums">
                    {b.phone ?? tx('بدون هاتف', 'No phone')}
                  </p>
                </div>
              ))}
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--outline-subtle)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Warehouse className="h-4 w-4 text-[var(--ink-secondary)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('المخازن المرتبطة بالفروع', 'Branch Warehouses')}
                </h3>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setWhBranchId(activeBranchId);
                  setWhDrawerOpen(true);
                }}
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {tx('مخزن جديد', 'Add Warehouse')}
              </Button>
            </div>
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-semibold">{tx('اسم المخزن', 'Warehouse')}</th>
                  <th className="px-4 py-3 font-semibold">{tx('الفرع', 'Branch')}</th>
                  <th className="px-4 py-3 font-semibold">{t('status')}</th>
                  <th className="px-4 py-3 font-semibold">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--outline-subtle)]">
                {visibleWarehouses.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-3 font-bold text-[var(--ink-primary)]">{w.name}</td>
                    <td className="px-4 py-3 text-[var(--ink-secondary)]">{w.branch_name}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <Badge tone={w.is_default_prep_warehouse === 1 ? 'success' : 'neutral'}>
                          {w.is_default_prep_warehouse === 1
                            ? tx('صرف رئيسي', 'Default Prep')
                            : tx('مخزن إضافي', 'Secondary')}
                        </Badge>
                        {w.is_active === 0 ? <Badge tone="danger">{t('inactive')}</Badge> : null}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setEditingWh(w);
                          setEditWhName(w.name);
                          setEditWhDefault(w.is_default_prep_warehouse === 1);
                          setEditWhActive(w.is_active !== 0);
                        }}
                        icon={<Edit3 className="h-3.5 w-3.5" />}
                      >
                        {t('edit')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          {(props.user.role_code === 'owner' || props.user.role_code === 'manager') ? (
            <Card className="p-5">
              <div className="mb-4 flex items-center gap-2">
                <Lock className="h-4 w-4 text-[var(--ink-secondary)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('ضوابط الدرج والمطبخ والقفل التلقائي', 'Shift, KDS & Auto-Lock Controls')}
                </h3>
              </div>
              <form
                onSubmit={(e) => void handleSaveBranchControls(e)}
                className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4"
              >
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('سقف اعتماد العجز (ج.م)', 'Write-Off Cap (EGP)')}
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={writeOffCapEgp}
                    onChange={(e) => setWriteOffCapEgp(e.target.value)}
                    className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('تنبيه امتلاء الدرج (ج.م)', 'Drawer Cash Alert (EGP)')}
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={drawerAlertEgp}
                    onChange={(e) => setDrawerAlertEgp(e.target.value)}
                    className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs tabular-nums"
                  />
                </div>
                {props.user.role_code === 'owner' ? (
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('مهلة القفل التلقائي (دقيقة)', 'Auto-Lock Idle (min)')}
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="240"
                      value={autoLockMinutes}
                      onChange={(e) => setAutoLockMinutes(e.target.value)}
                      className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs tabular-nums"
                    />
                  </div>
                ) : null}
                <div className="flex flex-col justify-end gap-2">
                  <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
                    <input
                      type="checkbox"
                      checked={kdsAutoFire}
                      onChange={(e) => setKdsAutoFire(e.target.checked)}
                    />
                    <span>{tx('إرسال تلقائي للمطبخ عند الدفع', 'Auto-Fire KDS on Pay')}</span>
                  </label>
                  {props.user.role_code === 'owner' ? (
                    <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
                      <input
                        type="checkbox"
                        checked={autoLockEnabled}
                        onChange={(e) => setAutoLockEnabled(e.target.checked)}
                      />
                      <span>{t('autoLockLabel')}</span>
                    </label>
                  ) : null}
                </div>
                <div className="flex justify-end sm:col-span-2 lg:col-span-4">
                  <Button type="submit" variant="primary" size="sm" loading={controlsBusy}>
                    {t('saveChangesBtn')}
                  </Button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === 'staff' ? (
        <div className="space-y-6">
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--outline-subtle)] px-5 py-3.5">
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                {tx('فريق العمل والصلاحيات', 'Team & Permissions')}
              </h3>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => {
                  setStaffBranchId(activeBranchId);
                  setStaffDrawerOpen(true);
                }}
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {tx('إضافة موظف', 'Add Staff')}
              </Button>
            </div>
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-semibold">{tx('الاسم', 'Name')}</th>
                  <th className="px-4 py-3 font-semibold">{tx('الدور', 'Role')}</th>
                  <th className="px-4 py-3 font-semibold">{tx('حد الخصم', 'Discount Limit')}</th>
                  <th className="px-4 py-3 font-semibold">{tx('الأمان', 'Security')}</th>
                  <th className="px-4 py-3 font-semibold">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--outline-subtle)]">
                {props.bootstrap.users.map((u) => (
                  <tr key={u.id} className="hover:bg-[var(--surface-subtle)]">
                    <td className="px-4 py-3 font-bold text-[var(--ink-primary)]">{u.name}</td>
                    <td className="px-4 py-3">
                      <Badge
                        tone={u.role_code === 'owner' || u.role_code === 'manager' ? 'info' : 'neutral'}
                      >
                        {ROLE_AR[u.role_code] ?? u.role_name}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      {(u.max_order_discount_bps / 100).toFixed(0)}%
                    </td>
                    <td className="px-4 py-3 font-semibold text-[var(--tone-success-ink)]">
                      {tx('رمز PIN محمي', 'Protected PIN')}
                    </td>
                    <td className="px-4 py-3">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setEditingUser(u);
                          setEditUserName(u.name);
                          setEditUserRoleId(u.role_id ?? `role_${u.role_code}`);
                          setEditUserBranchId(u.branch_id ?? activeBranchId);
                          setEditUserPin('');
                          setEditUserActive(true);
                        }}
                        icon={<Edit3 className="h-3.5 w-3.5" />}
                      >
                        {t('edit')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          {isOwnerUser ? (
            <Card className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                  <div>
                    <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                      {tx('تفويض الصلاحيات', 'Delegated Access')}
                    </h3>
                    <p className="text-xs text-[var(--ink-muted)]">
                      {tx(
                        'منح أو سحب صلاحيات العمليات المحاسبية والمخزنية الحساسة لأي موظف نشط بضغطة واحدة',
                        'Grant or revoke sensitive ERP capabilities to any active employee with 1 click',
                      )}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={tx('اختر الموظف للتفويض', 'Select Employee')}
                    value={selectedDelegateUserId}
                    onChange={(e) => setSelectedDelegateUserId(e.target.value)}
                    className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)]"
                  >
                    {delegatableStaff.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.name} ({ROLE_AR[emp.role_code] ?? emp.role_name})
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void loadDelegatedPermissions()}
                    icon={<RefreshCw className={`h-3.5 w-3.5 ${delegationsLoading ? 'animate-spin' : ''}`} />}
                  >
                    {t('refresh')}
                  </Button>
                </div>
              </div>

              {delegatableStaff.length === 0 ? (
                <div className="rounded-[var(--radius-card)] bg-[var(--surface-subtle)] p-4 text-center text-xs text-[var(--ink-muted)]">
                  {tx('لا يوجد موظفون متاحون للتفويض حالياً.', 'No eligible staff members available.')}
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {PHASE13_CAPABILITY_ITEMS.map((cap) => {
                    const activeGrant = delegations.find(
                      (d) =>
                        d.active &&
                        d.user_id === selectedDelegateUserId &&
                        d.permission_code === cap.code,
                    );
                    const isGranted = Boolean(activeGrant);
                    const busy = delegationBusyKey === `${selectedDelegateUserId}:${cap.code}`;
                    return (
                      <div
                        key={cap.code}
                        className={`flex flex-col justify-between gap-3 rounded-[var(--radius-card)] border p-3.5 text-xs ${
                          isGranted
                            ? 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)]'
                            : 'border-[var(--outline-subtle)] bg-[var(--surface-base)]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-bold text-[var(--ink-primary)]">
                            {tx(cap.ar, cap.en)}
                          </span>
                          <Badge tone={isGranted ? 'success' : 'neutral'}>
                            {isGranted ? tx('مفوض', 'Active') : tx('للمالك', 'Owner')}
                          </Badge>
                        </div>
                        <Button
                          type="button"
                          variant={isGranted ? 'danger' : 'primary'}
                          size="sm"
                          disabled={busy || !selectedDelegateUserId}
                          loading={busy}
                          onClick={() =>
                            void handleToggleDelegatedCapability(
                              selectedDelegateUserId,
                              cap.code,
                              isGranted,
                            )
                          }
                        >
                          {isGranted
                            ? tx('سحب الصلاحية', 'Revoke')
                            : tx('تفويض صلاحية', 'Grant Access')}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}

              {delegations.filter((d) => d.active).length > 0 ? (
                <div className="mt-4 border-t border-[var(--outline-subtle)] pt-3.5 text-xs">
                  <div className="mb-2 font-bold text-[var(--ink-secondary)]">
                    {tx('التفويضات النشطة حالياً', 'Active Delegations')}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {delegations
                      .filter((d) => d.active)
                      .map((d) => {
                        const meta = PHASE13_CAPABILITY_ITEMS.find(
                          (c) => c.code === d.permission_code,
                        );
                        return (
                          <Badge key={d.id} tone="info">
                            {d.user_name}: {meta ? tx(meta.ar, meta.en) : d.permission_code}
                          </Badge>
                        );
                      })}
                  </div>
                </div>
              ) : null}
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === 'printing' ? (
        <PrintSettingsPanel
          bootstrap={props.bootstrap}
          user={props.user}
          activeDeviceId={activeDeviceId}
          onRefresh={props.onRefresh}
          notify={props.notify}
        />
      ) : null}

      {tab === 'plugins' ? (
        <div className="space-y-5">
          <Card className="p-5">
            <h3 className="mb-1 text-sm font-bold text-[var(--ink-primary)]">
              {tx('اختيار نوع النشاط (Presets)', 'Business Vertical Presets')}
            </h3>
            <p className="mb-4 text-xs text-[var(--ink-muted)]">
              {tx(
                'يمكنك تحويل المنصة لحظياً لتناسب التجزئة أو المطاعم والكافيهات أو الخدمات أو المقاولات أو الموبيليا أو النشاط المختلط.',
                'Switch active modules instantaneously across Retail, F&B, Services, Contracting, Furniture, or Hybrid presets.',
              )}
            </p>
            <div className="grid gap-3 md:grid-cols-3">
              {(
                [
                  {
                    id: 'retail',
                    title: tx('التجزئة والمحلات', 'Retail & Shops'),
                    desc: tx(
                      'كاشير باركود ومخازن ومحاسبة وعملاء بدون مطبخ.',
                      'Barcode POS, stock, accounting, and CRM without kitchen.',
                    ),
                  },
                  {
                    id: 'fnb',
                    title: tx('المطاعم والكافيهات', 'Restaurants & Cafes'),
                    desc: tx(
                      'كاشير ومطبخ وبار وطاولات ومخازن ومحاسبة.',
                      'POS, Kitchen/Bar KDS, dining tables, stock, and accounting.',
                    ),
                  },
                  {
                    id: 'services',
                    title: tx('شركات الخدمات', 'Service Businesses'),
                    desc: tx(
                      'محاسبة موحدة وعملاء ولوحة مالك بدون كاشير.',
                      'Unified accounting, CRM, and Owner Dashboard without POS.',
                    ),
                  },
                  {
                    id: 'contracting',
                    title: tx('المقاولات والمشاريع', 'Contracting & Projects'),
                    desc: tx(
                      'محاسبة ومخازن خامات وعملاء بدون كاشير.',
                      'Project accounting, material warehouses, and CRM without POS.',
                    ),
                  },
                  {
                    id: 'furniture',
                    title: tx('الموبيليا والتصنيع', 'Furniture & Manufacturing'),
                    desc: tx(
                      'محاسبة ومخازن ومعارض وعملاء بدون كاشير.',
                      'Manufacturing accounting, showrooms stock, and CRM without POS.',
                    ),
                  },
                  {
                    id: 'hybrid',
                    title: tx('نشاط مختلط', 'Hybrid Operations'),
                    desc: tx(
                      'تجزئة مع بار ومطبخ على دفتر مالي واحد.',
                      'Retail store with bar/kitchen on a single general ledger.',
                    ),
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
                    className={`rounded-[var(--radius-card)] border p-4 text-right transition-all ${
                      active
                        ? 'border-[var(--ink-primary)] bg-[var(--surface-subtle)] ring-1 ring-[var(--ink-primary)]'
                        : 'border-[var(--outline-subtle)] bg-[var(--surface-base)] hover:border-[var(--outline-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold text-[var(--ink-primary)]">
                        {preset.title}
                      </span>
                      {active ? <Badge tone="info">{tx('نشط', 'Active')}</Badge> : null}
                    </div>
                    <p className="mt-1.5 text-[11px] text-[var(--ink-secondary)]">{preset.desc}</p>
                  </button>
                );
              })}
            </div>
          </Card>

          <Card className="p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('مدير الإضافات والاعتماديات', 'Plugins & Dependencies')}
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  {tx(
                    'تحكم في الوحدات المفعّلة واعتمادياتها مع عزل كامل لكل شاشة.',
                    'Manage active modules and dependencies with isolated screens.',
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="neutral">{props.bootstrap.ui_slots.length} فتحة واجهة نشطة</Badge>
                {props.onNavigate ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => props.onNavigate?.('plugins')}
                  >
                    فتح متجر وكتالوج NexCore
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {props.bootstrap.plugins.map((p) => {
                const dependents = getActivePluginDependents(p.manifest.id, props.bootstrap.plugins);
                const isLocked = p.is_enabled && dependents.length > 0;
                const assignedSlots = props.bootstrap.ui_slots.filter(
                  (slot) => slot.plugin_id === p.manifest.id,
                );

                return (
                  <div
                    key={p.manifest.id}
                    className="flex flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-4 text-xs"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-extrabold text-[var(--ink-primary)]">
                              {p.manifest.brand_name}
                            </span>
                            <span className="text-[var(--ink-secondary)]">
                              — {p.manifest.title_ar}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <Badge tone="neutral">v{p.manifest.version}</Badge>
                            <Badge tone="info">{p.manifest.vertical}</Badge>
                            {assignedSlots.length > 0 ? (
                              <Badge tone="success">
                                {assignedSlots.length} UI Slot
                              </Badge>
                            ) : null}
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={pluginBusy}
                          onClick={() => void handleTogglePlugin(p.manifest.id, !p.is_enabled)}
                          title={
                            isLocked
                              ? `مطلوبة من: ${dependents.map((d) => d.manifest.brand_name).join('، ')} — اضغط للتعطيل مع التابعين`
                              : p.is_enabled
                                ? 'تعطيل'
                                : 'تفعيل'
                          }
                          className={`inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-[var(--radius-control)] border px-3 py-1 text-[11px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-65 ${
                            p.is_enabled
                              ? 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)] hover:opacity-90'
                              : 'border-[var(--outline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          {isLocked ? <Lock className="h-3 w-3" aria-hidden="true" /> : null}
                          <span>{p.is_enabled ? 'مفعّل' : 'متوقف'}</span>
                        </button>
                      </div>

                      <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                        {p.manifest.description_ar}
                      </p>

                      {p.manifest.requires.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="text-[10px] font-semibold text-[var(--ink-muted)]">
                            تعتمد على:
                          </span>
                          {p.manifest.requires.map((reqId) => (
                            <Badge key={reqId} tone="neutral">
                              {pluginBrandMap.get(reqId) ?? reqId}
                            </Badge>
                          ))}
                        </div>
                      ) : null}

                      {assignedSlots.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-semibold text-[var(--ink-muted)]">
                            الشاشات المرتبطة:
                          </span>
                          {assignedSlots.map((slot) => (
                            <Badge key={slot.slot_id} tone="info">
                              {slot.label_ar} ({slot.route ?? slot.slot_id})
                            </Badge>
                          ))}
                        </div>
                      ) : null}

                      {isLocked ? (
                        <div className="flex items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--tone-warning-ink)]">
                          <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            مقفولة ضد الإيقاف ({dependents.length}) — مطلوبة من:{' '}
                            {dependents.map((d) => d.manifest.brand_name).join('، ')}
                          </span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      ) : null}

      {tab === 'pilot' ? (
        <Card className="space-y-4 p-5">
          <div>
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              سجل مقترحات المساعد الذكي (NexPilot)
            </h3>
            <p className="text-xs text-[var(--ink-muted)]">
              {tx(
                'بوابة الأمان تمنع أي تعديل مباشر — كل مقترح ينتظر اعتماد المالك برمز PIN.',
                'Security gate blocks direct edits — every proposal requires Owner PIN approval.',
              )}
            </p>
          </div>
          {props.bootstrap.proposals.length === 0 ? (
            <div className="rounded-[var(--radius-card)] bg-[var(--surface-subtle)] p-6 text-center text-xs text-[var(--ink-muted)]">
              لا توجد مقترحات مسجلة حالياً.
            </div>
          ) : (
            <div className="space-y-3">
              {props.bootstrap.proposals.map((p) => (
                <div
                  key={p.proposal_id}
                  className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] p-4 text-xs"
                >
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
                    <span className="text-[var(--ink-muted)]">{formatDateTime(p.created_at)}</span>
                  </div>
                  <p className="font-semibold text-[var(--ink-primary)]">{p.summary_ar}</p>
                  {p.status === 'pending_approval' ? (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={() => setPendingProposal(p)}
                      >
                        اعتماد بـ PIN وتنفيذ
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          setRejectReason('مرفوض من المالك');
                          setRejectingProposal(p);
                        }}
                      >
                        رفض المقترح
                      </Button>
                    </div>
                  ) : (
                    <div className="mt-2.5 space-y-1 rounded-[var(--radius-control)] bg-[var(--surface-subtle)] px-3 py-2 text-[11px] text-[var(--ink-secondary)]">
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

      {tab === 'import' ? (
        <DataImportPanel
          bootstrap={props.bootstrap}
          user={props.user}
          activeDeviceId={activeDeviceId}
          onRefresh={props.onRefresh}
          notify={props.notify}
        />
      ) : null}

      {tab === 'backups' ? (
        <div className="space-y-5">
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-card)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]">
                  <Shield className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    النسخ الاحتياطي المشفّر (AES-256-GCM)
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)]">
                    تُحفظ النسخة محلياً بصيغة مشفّرة بالكامل مع التحقق من البصمة SHA-256.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={backupBusy}
                loading={backupBusy}
                onClick={() => void handleRunBackup()}
                icon={<HardDriveDownload className="h-4 w-4" aria-hidden="true" />}
              >
                {backupBusy ? 'جاري التشفير...' : 'أخذ نسخة احتياطية مشفّرة الآن'}
              </Button>
            </div>

            {backups.length > 0 ? (
              <div className="mt-4 overflow-x-auto border-t border-[var(--outline-subtle)] pt-3">
                <table className="w-full text-right text-xs">
                  <thead className="text-[var(--ink-secondary)]">
                    <tr>
                      <th className="pb-2 font-semibold">{tx('التاريخ', 'Date')}</th>
                      <th className="pb-2 font-semibold">{tx('النوع', 'Type')}</th>
                      <th className="pb-2 font-semibold">{tx('المسار', 'Path')}</th>
                      <th className="pb-2 font-semibold">{tx('التشفير والفحص', 'Encryption & Verify')}</th>
                      <th className="pb-2 font-semibold">{tx('الإجراء', 'Action')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--outline-subtle)]">
                    {backups.map((b) => {
                      const ver = backupVerifications[b.id];
                      return (
                        <tr key={b.id}>
                          <td className="py-2 text-[var(--ink-secondary)]">
                            {formatDateTime(b.created_at)}
                          </td>
                          <td className="py-2 font-semibold text-[var(--ink-primary)]">
                            {BACKUP_TYPE_AR[b.backup_type] ?? b.backup_type}
                          </td>
                          <td className="py-2 text-[11px] text-[var(--ink-muted)] tabular-nums" dir="ltr">
                            {b.file_path}
                          </td>
                          <td className="py-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge tone={b.encryption_verified === 1 ? 'success' : 'warning'}>
                                {b.encryption_verified === 1 ? 'AES-256 محقق' : 'غير متحقق'}
                              </Badge>
                              {ver ? (
                                <Badge
                                  tone={
                                    ver.checksumValid && ver.integrityCheck === 'ok'
                                      ? 'success'
                                      : 'danger'
                                  }
                                >
                                  <CheckCircle2 className="mr-1 inline h-3 w-3" aria-hidden="true" />
                                  {ver.integrityCheck === 'ok'
                                    ? tx(`سليم (${ver.tableCount})`, `OK (${ver.tableCount})`)
                                    : tx('تالف', 'Corrupt')}
                                </Badge>
                              ) : null}
                            </div>
                          </td>
                          <td className="py-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                loading={verifyingBackupId === b.id}
                                onClick={() => void handleVerifyBackupDeep(b.id)}
                                icon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                              >
                                {tx('فحص النسخة', 'Verify')}
                              </Button>
                              {props.user.role_code === 'owner' ? (
                                <Button
                                  type="button"
                                  variant="primary"
                                  size="sm"
                                  onClick={() => {
                                    setRestoreOwnerPin('');
                                    setRestoreTargetBackup(b);
                                  }}
                                  icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                                >
                                  {tx('استرجاع النسخة', 'Restore')}
                                </Button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-4 text-xs text-[var(--ink-muted)]">لم يتم أخذ أي نسخة احتياطية بعد.</p>
            )}
          </Card>

          <Card className="p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {t('backupScheduleLabel')}
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  {tx(
                    'النسخ التلقائي اليومي والاحتفاظ بالنسخ ومسار الفلاشة الاختياري.',
                    'Daily automatic encrypted backups, retention policy, and optional USB path.',
                  )}
                </p>
              </div>
              {backupStatus ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={backupStatus.is_stale_over_24h ? 'warning' : 'success'}>
                    {backupStatus.is_stale_over_24h
                      ? tx('متأخر > 24 ساعة', 'Over 24h Stale')
                      : tx('محدّث', 'Up to Date')}
                  </Badge>
                  {backupStatus.secondary_warning ? (
                    <Badge tone="warning">{backupStatus.secondary_warning}</Badge>
                  ) : null}
                </div>
              ) : null}
            </div>

            <form
              onSubmit={(e) => void handleSaveBackupSchedule(e)}
              className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4"
            >
              <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)] sm:col-span-2 lg:col-span-4">
                <input
                  type="checkbox"
                  checked={backupSchedule.enabled}
                  disabled={props.user.role_code !== 'owner'}
                  onChange={(e) =>
                    setBackupSchedule((prev) => ({ ...prev, enabled: e.target.checked }))
                  }
                />
                <span>{tx('تفعيل الجدولة اليومية', 'Enable Daily Scheduler')}</span>
              </label>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('الساعة (0–23)', 'Hour (0–23)')}
                </label>
                <input
                  type="number"
                  min="0"
                  max="23"
                  disabled={props.user.role_code !== 'owner'}
                  value={backupSchedule.hour}
                  onChange={(e) =>
                    setBackupSchedule((prev) => ({
                      ...prev,
                      hour: Number.parseInt(e.target.value || '3', 10),
                    }))
                  }
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('الدقيقة (0–59)', 'Minute (0–59)')}
                </label>
                <input
                  type="number"
                  min="0"
                  max="59"
                  disabled={props.user.role_code !== 'owner'}
                  value={backupSchedule.minute}
                  onChange={(e) =>
                    setBackupSchedule((prev) => ({
                      ...prev,
                      minute: Number.parseInt(e.target.value || '0', 10),
                    }))
                  }
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('الاحتفاظ اليومي', 'Retain Daily')}
                </label>
                <input
                  type="number"
                  min="1"
                  max="365"
                  disabled={props.user.role_code !== 'owner'}
                  value={backupSchedule.retain_daily}
                  onChange={(e) =>
                    setBackupSchedule((prev) => ({
                      ...prev,
                      retain_daily: Number.parseInt(e.target.value || '7', 10),
                    }))
                  }
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('الاحتفاظ الأسبوعي', 'Retain Weekly')}
                </label>
                <input
                  type="number"
                  min="0"
                  max="104"
                  disabled={props.user.role_code !== 'owner'}
                  value={backupSchedule.retain_weekly}
                  onChange={(e) =>
                    setBackupSchedule((prev) => ({
                      ...prev,
                      retain_weekly: Number.parseInt(e.target.value || '4', 10),
                    }))
                  }
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('الاحتفاظ الشهري', 'Retain Monthly')}
                </label>
                <input
                  type="number"
                  min="0"
                  max="120"
                  disabled={props.user.role_code !== 'owner'}
                  value={backupSchedule.retain_monthly}
                  onChange={(e) =>
                    setBackupSchedule((prev) => ({
                      ...prev,
                      retain_monthly: Number.parseInt(e.target.value || '6', 10),
                    }))
                  }
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('مهلة التعويض (ساعة)', 'Catch-up Hours')}
                </label>
                <input
                  type="number"
                  min="1"
                  max="168"
                  disabled={props.user.role_code !== 'owner'}
                  value={backupSchedule.catch_up_after_hours}
                  onChange={(e) =>
                    setBackupSchedule((prev) => ({
                      ...prev,
                      catch_up_after_hours: Number.parseInt(e.target.value || '24', 10),
                    }))
                  }
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  {tx('مسار خارجي اختياري (USB)', 'Secondary USB Path')}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  disabled={props.user.role_code !== 'owner'}
                  value={backupSchedule.secondary_dir ?? ''}
                  onChange={(e) =>
                    setBackupSchedule((prev) => ({
                      ...prev,
                      secondary_dir: e.target.value || null,
                    }))
                  }
                  placeholder="E:\NexCore-Backups"
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs"
                />
              </div>
              {props.user.role_code === 'owner' ? (
                <div className="flex justify-end sm:col-span-2 lg:col-span-4">
                  <Button type="submit" variant="primary" size="sm" loading={scheduleBusy}>
                    {t('saveChangesBtn')}
                  </Button>
                </div>
              ) : null}
            </form>
          </Card>

          <Card className="border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-5">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  تبديل أو إعادة ضبط بيانات النظام
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                  اختر البدء بقاعدة بيانات فارغة لإدخال بيانات شركتك الحقيقية، أو إعادة تحميل بيانات كايرو ستوديو التجريبية.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={resetBusy}
                  onClick={() => {
                    setResetOwnerPin('');
                    setResetModalMode('empty');
                  }}
                >
                  بدء شركة فاضية من الصفر
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={resetBusy}
                  onClick={() => {
                    setResetOwnerPin('');
                    setResetModalMode('demo');
                  }}
                  icon={<RefreshCw className={`h-3.5 w-3.5 ${resetBusy ? 'animate-spin' : ''}`} />}
                >
                  تحميل بيانات العرض (Demo)
                </Button>
              </div>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === 'audit' && canViewAudit ? (
        <div className="space-y-4">
          <Card className="p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('سجل الرقابة والمراجعة (للقراءة فقط)', 'Read-Only Audit Trail')}
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  {tx(
                    `إجمالي السجلات المطابقة: ${auditTotal}`,
                    `Matching audit records: ${auditTotal}`,
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="text"
                  value={auditActionFilter}
                  onChange={(e) => setAuditActionFilter(e.target.value)}
                  placeholder={tx('تصفية باسم الإجراء...', 'Filter action...')}
                  className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                />
                <select
                  value={auditActorFilter}
                  onChange={(e) => setAuditActorFilter(e.target.value)}
                  className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-semibold"
                >
                  <option value="">{tx('كل المنفذين', 'All Actors')}</option>
                  <option value="user">{tx('مستخدم', 'User')}</option>
                  <option value="agent">{tx('الوكيل الذكي', 'Agent')}</option>
                  <option value="system">{tx('النظام', 'System')}</option>
                </select>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={auditLoading}
                  onClick={() => void loadAuditLogs()}
                  icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  {t('refresh')}
                </Button>
              </div>
            </div>

            {auditEntries.length === 0 ? (
              <p className="text-xs text-[var(--ink-muted)]">
                {tx('لا توجد سجلات رقابة مطابقة.', 'No matching audit entries found.')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-[var(--outline-subtle)] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="pb-2 font-semibold">{tx('الوقت', 'Time')}</th>
                      <th className="pb-2 font-semibold">{tx('المنفذ', 'Actor')}</th>
                      <th className="pb-2 font-semibold">{tx('الإجراء', 'Action')}</th>
                      <th className="pb-2 font-semibold">{tx('المستند', 'Entity')}</th>
                      <th className="pb-2 font-semibold">{tx('السبب / الاعتماد', 'Reason')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--outline-subtle)]">
                    {auditEntries.map((entry) => (
                      <tr key={entry.id}>
                        <td className="py-2 text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {formatDateTime(entry.timestamp)}
                        </td>
                        <td className="py-2">
                          <Badge tone={entry.actor_type === 'agent' ? 'info' : 'neutral'}>
                            {entry.actor_type} {entry.actor_id ? `· ${entry.actor_id}` : ''}
                          </Badge>
                        </td>
                        <td className="py-2 font-mono text-[11px] font-bold text-[var(--ink-primary)]">
                          {entry.action_name}
                        </td>
                        <td className="py-2 text-[11px] text-[var(--ink-secondary)] tabular-nums">
                          {entry.entity_type}:{entry.entity_id}
                        </td>
                        <td className="py-2 text-[11px] text-[var(--ink-muted)]">
                          {entry.reason ?? '—'}
                          {entry.override_by_user_id ? ` (PIN: ${entry.override_by_user_id})` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* Add Branch Drawer */}
      <Drawer
        open={branchDrawerOpen}
        title={tx('إنشاء فرع جديد', 'Create Branch')}
        subtitle={tx('ينشئ الفرع مع مخزن وجهاز افتراضي', 'Creates branch with default warehouse and POS')}
        onClose={() => setBranchDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateBranch(e);
          }}
          className="space-y-3.5 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('اسم الفرع', 'Branch Name')}
            </label>
            <input
              type="text"
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              placeholder={tx('فرع الزمالك', 'Zamalek Branch')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('كود الفرع (اختياري)', 'Branch Code (Optional)')}
            </label>
            <input
              type="text"
              value={branchCode}
              onChange={(e) => setBranchCode(e.target.value)}
              placeholder="BR-ZMLK"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)] tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('اسم المخزن الافتراضي', 'Default Warehouse')}
            </label>
            <input
              type="text"
              value={branchWarehouseName}
              onChange={(e) => setBranchWarehouseName(e.target.value)}
              placeholder={tx('المخزن الرئيسي', 'Main Warehouse')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('العنوان', 'Address')}
            </label>
            <input
              type="text"
              value={branchAddress}
              onChange={(e) => setBranchAddress(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الهاتف', 'Phone')}
            </label>
            <input
              type="tel"
              value={branchPhone}
              onChange={(e) => setBranchPhone(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)] tabular-nums"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setBranchDrawerOpen(false)}
            >
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={branchBusy}
              loading={branchBusy}
            >
              {branchBusy ? tx('جاري الإنشاء...', 'Creating...') : tx('إنشاء الفرع', 'Create Branch')}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Add Warehouse Drawer */}
      <Drawer
        open={whDrawerOpen}
        title={tx('إضافة مخزن جديد', 'Add Warehouse')}
        onClose={() => setWhDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateWarehouse(e);
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الفرع', 'Branch')}
            </label>
            <select
              value={whBranchId}
              onChange={(e) => setWhBranchId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {props.bootstrap.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('اسم المخزن', 'Warehouse Name')}
            </label>
            <input
              type="text"
              value={whName}
              onChange={(e) => setWhName(e.target.value)}
              placeholder={tx('مخزن التوزيع', 'Distribution Store')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setWhDrawerOpen(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={whBusy} loading={whBusy}>
              {whBusy ? tx('جاري الحفظ...', 'Saving...') : tx('إضافة المخزن', 'Add Warehouse')}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Add Staff Drawer */}
      <Drawer
        open={staffDrawerOpen}
        title={tx('إضافة موظف جديد', 'Add Staff Member')}
        subtitle={tx('يُحفظ رمز PIN بشكل مشفّر وآمن', 'PIN is stored securely')}
        onClose={() => setStaffDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateStaff(e);
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('اسم الموظف', 'Staff Name')}
            </label>
            <input
              type="text"
              value={staffName}
              onChange={(e) => setStaffName(e.target.value)}
              placeholder={tx('محمد — كاشير', 'Sara — Cashier')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الدور والصلاحية', 'Role')}
            </label>
            <select
              value={staffRoleId}
              onChange={(e) => setStaffRoleId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {props.bootstrap.roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {lang === 'en' ? r.name : (ROLE_AR[r.code] ?? r.name)} ({tx('خصم حتى', 'Max discount')} {(r.max_order_discount_bps / 100).toFixed(0)}%)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الفرع', 'Branch')}
            </label>
            <select
              value={staffBranchId}
              onChange={(e) => setStaffBranchId(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
            >
              {props.bootstrap.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('رقم الدخول (PIN)', 'PIN Code')}
            </label>
            <input
              type="password"
              inputMode="numeric"
              minLength={4}
              value={staffPin}
              onChange={(e) => setStaffPin(e.target.value)}
              placeholder="••••"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-center text-base font-bold tracking-widest text-[var(--ink-primary)] tabular-nums"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setStaffDrawerOpen(false)}
            >
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={staffBusy}
              loading={staffBusy}
            >
              {staffBusy ? tx('جاري الحفظ...', 'Saving...') : tx('حفظ الموظف', 'Save Staff')}
            </Button>
          </div>
        </form>
      </Drawer>

      <ManagerPinModal
        open={pendingProposal !== null}
        title={tx('اعتماد وتنفيذ مقترح NexPilot', 'Approve NexPilot Proposal')}
        description={pendingProposal?.summary_ar ?? ''}
        users={props.bootstrap.users}
        defaultReason={tx('موافقة المالك على المقترح', 'Owner proposal approval')}
        busy={proposalBusy}
        onCancel={() => setPendingProposal(null)}
        onConfirm={handleApproveProposal}
      />

      <Modal
        open={rejectingProposal !== null}
        title={tx('رفض مقترح NexPilot', 'Reject NexPilot Proposal')}
        onClose={() => setRejectingProposal(null)}
      >
        <form
          onSubmit={(e) => {
            void handleRejectProposal(e);
          }}
          className="space-y-4 text-xs"
        >
          <p className="rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-3 font-medium text-[var(--ink-primary)]">
            {rejectingProposal?.summary_ar}
          </p>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('سبب الرفض', 'Rejection Reason')}
            </label>
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder={tx('سبب الرفض', 'Reason')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setRejectingProposal(null)}
            >
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              disabled={proposalBusy}
              loading={proposalBusy}
            >
              {proposalBusy ? tx('جاري الحفظ...', 'Saving...') : tx('تأكيد الرفض', 'Confirm Reject')}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={resetModalMode !== null}
        title={
          resetModalMode === 'empty'
            ? tx('تأكيد بدء شركة جديدة من الصفر', 'Confirm New Company Setup')
            : tx('تأكيد تحميل بيانات العرض التجريبية', 'Confirm Demo Data Reload')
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
          <p className="leading-relaxed text-[var(--ink-secondary)]">
            {tx(
              'هذا الإجراء يعيد تهيئة البيانات بالكامل وينهي الجلسات النشطة. أدخل رقم PIN المالك للتأكيد.',
              'This resets system data and ends active sessions. Enter Owner PIN to confirm.',
            )}
          </p>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الرقم السري للمالك (Owner PIN)', 'Owner PIN')}
            </label>
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              value={resetOwnerPin}
              onChange={(e) => setResetOwnerPin(e.target.value)}
              placeholder="••••"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-center text-lg font-bold tracking-[0.35em] text-[var(--ink-primary)] tabular-nums"
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setResetModalMode(null);
                setResetOwnerPin('');
              }}
            >
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              disabled={resetBusy || !resetOwnerPin.trim()}
              loading={resetBusy}
            >
              {resetBusy ? tx('جاري التنفيذ...', 'Working...') : tx('تأكيد إعادة الضبط', 'Confirm Reset')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Developer PIN Confirmation Modal for Plugin Operations */}
      <Modal
        open={pendingPluginOp !== null}
        title={tx('تأكيد المطور — PIN المطور', 'Developer Confirmation — PIN')}
        onClose={() => {
          if (!pluginBusy) {
            setPendingPluginOp(null);
            setDevPinInput('');
          }
        }}
      >
        <form
          onSubmit={(e) => {
            void handleConfirmPluginOp(e);
          }}
          className="space-y-4 text-xs"
        >
          {pendingPluginOp?.kind === 'toggle' &&
          pendingPluginOp.dependentNames &&
          pendingPluginOp.dependentNames.length > 0 ? (
            <div className="rounded-[var(--radius-control)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-xs text-[var(--tone-warning-ink)]">
              <div className="font-bold">{tx('إضافات تابعة نشطة', 'Active Dependent Plugins')}</div>
              <div className="mt-0.5">
                {tx('سيتم تعطيل الإضافات التابعة معاً:', 'Dependent plugins will be disabled together:')}{' '}
                <strong>{pendingPluginOp.dependentNames.join('، ')}</strong>
              </div>
            </div>
          ) : null}
          <p className="leading-relaxed text-[var(--ink-secondary)]">
            {tx('أدخل رقم PIN المطور للمتابعة.', 'Enter Developer PIN to continue.')}
          </p>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('رقم PIN المطور', 'Developer PIN')}
            </label>
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              value={devPinInput}
              onChange={(e) => setDevPinInput(e.target.value)}
              placeholder="••••"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-center text-lg font-bold tracking-[0.35em] text-[var(--ink-primary)] tabular-nums"
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={pluginBusy}
              onClick={() => {
                setPendingPluginOp(null);
                setDevPinInput('');
              }}
            >
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant={
                pendingPluginOp?.kind === 'toggle' && pendingPluginOp.cascadeDependents
                  ? 'danger'
                  : 'primary'
              }
              size="sm"
              disabled={pluginBusy || !devPinInput.trim()}
              loading={pluginBusy}
            >
              {pluginBusy
                ? tx('جاري التنفيذ...', 'Working...')
                : pendingPluginOp?.kind === 'toggle' && pendingPluginOp.cascadeDependents
                  ? t('storeDisableWithDeps')
                  : t('confirm')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Audited Edit Branch Drawer */}
      <Drawer
        open={editingBranch !== null}
        title={t('settingsEditBranch')}
        subtitle={editingBranch?.code}
        onClose={() => setEditingBranch(null)}
      >
        <form onSubmit={(e) => void handleUpdateBranch(e)} className="space-y-4 text-xs">
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('اسم الفرع', 'Branch Name')}
            </label>
            <input
              type="text"
              value={editBranchName}
              onChange={(e) => setEditBranchName(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('العنوان', 'Address')}
            </label>
            <input
              type="text"
              value={editBranchAddress}
              onChange={(e) => setEditBranchAddress(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 text-xs text-[var(--ink-primary)]"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الهاتف', 'Phone')}
            </label>
            <input
              type="text"
              value={editBranchPhone}
              onChange={(e) => setEditBranchPhone(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 text-xs text-[var(--ink-primary)] tabular-nums"
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={editBranchActive}
              onChange={(e) => setEditBranchActive(e.target.checked)}
              className="rounded border-[var(--outline-strong)]"
            />
            <span>{tx('الفرع نشط', 'Branch Active')}</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setEditingBranch(null)}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={editBranchBusy} loading={editBranchBusy}>
              {t('saveChanges')}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Audited Edit Warehouse Drawer */}
      <Drawer
        open={editingWh !== null}
        title={t('settingsEditWarehouse')}
        subtitle={editingWh?.branch_name}
        onClose={() => setEditingWh(null)}
      >
        <form onSubmit={(e) => void handleUpdateWarehouse(e)} className="space-y-4 text-xs">
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('اسم المخزن', 'Warehouse Name')}
            </label>
            <input
              type="text"
              value={editWhName}
              onChange={(e) => setEditWhName(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={editWhDefault}
              onChange={(e) => setEditWhDefault(e.target.checked)}
              className="rounded border-[var(--outline-strong)]"
            />
            <span>{tx('مخزن صرف الكاشير الرئيسي', 'Default POS Prep Warehouse')}</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={editWhActive}
              onChange={(e) => setEditWhActive(e.target.checked)}
              className="rounded border-[var(--outline-strong)]"
            />
            <span>{tx('المخزن نشط', 'Warehouse Active')}</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setEditingWh(null)}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={editWhBusy} loading={editWhBusy}>
              {t('saveChanges')}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Audited Edit Staff Drawer (with optional PIN reset & last-owner guard) */}
      <Drawer
        open={editingUser !== null}
        title={t('settingsEditUser')}
        subtitle={editingUser?.role_name}
        onClose={() => setEditingUser(null)}
      >
        <form onSubmit={(e) => void handleUpdateUser(e)} className="space-y-4 text-xs">
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الاسم', 'Name')}
            </label>
            <input
              type="text"
              value={editUserName}
              onChange={(e) => setEditUserName(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الدور والصلاحية', 'Role')}
            </label>
            <select
              value={editUserRoleId}
              onChange={(e) => setEditUserRoleId(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)]"
            >
              {props.bootstrap.roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {ROLE_AR[r.code] ?? r.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('الفرع', 'Branch')}
            </label>
            <select
              value={editUserBranchId}
              onChange={(e) => setEditUserBranchId(e.target.value)}
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs font-semibold text-[var(--ink-primary)]"
            >
              {props.bootstrap.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {t('settingsResetPin')} ({tx('اختياري', 'Optional')})
            </label>
            <input
              type="password"
              inputMode="numeric"
              value={editUserPin}
              onChange={(e) => setEditUserPin(e.target.value)}
              placeholder="••••"
              className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 text-center font-bold tracking-widest text-[var(--ink-primary)]"
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={editUserActive}
              onChange={(e) => setEditUserActive(e.target.checked)}
              className="rounded border-[var(--outline-strong)]"
            />
            <span>{tx('الحساب نشط', 'Account Active')}</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setEditingUser(null)}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={editUserBusy} loading={editUserBusy}>
              {t('saveChanges')}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Safe Restore Backup Owner-PIN Confirmation Modal */}
      <Modal
        open={restoreTargetBackup !== null}
        title={tx('استرجاع نسخة احتياطية مشفرة', 'Safe Backup Restore')}
        onClose={() => setRestoreTargetBackup(null)}
      >
        {restoreTargetBackup ? (
          <form onSubmit={(e) => void handleSafeRestore(e)} className="space-y-4 text-xs">
            <div className="rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-[var(--tone-warning-ink)]">
              <div className="font-bold">
                {tx(
                  'تحذير أمني وتشغيلي مهم:',
                  'Critical Security & Operational Notice:',
                )}
              </div>
              <ul className="mt-1 list-disc pr-4 space-y-1">
                <li>
                  {tx(
                    'يُمنع الاسترجاع إذا كانت هناك أي وردية مفتوحة.',
                    'Restore is blocked if any shift is currently open.',
                  )}
                </li>
                <li>
                  {tx(
                    'سيتم أخذ نسخة أمان تلقائية للبيانات الحالية قبل الاستبدال.',
                    'An automatic safety snapshot is taken before database replacement.',
                  )}
                </li>
                <li>
                  {tx(
                    'سيتم تسجيل خروج جميع الجلسات النشطة فوراً بعد الاسترجاع.',
                    'All active user sessions will be logged out immediately after restore.',
                  )}
                </li>
              </ul>
            </div>
            <div className="rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2.5 text-[11px]" dir="ltr">
              {restoreTargetBackup.file_path}
            </div>
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('أدخل PIN المالك للتأكيد', 'Enter Owner PIN to Confirm')}
              </label>
              <input
                type="password"
                inputMode="numeric"
                value={restoreOwnerPin}
                onChange={(e) => setRestoreOwnerPin(e.target.value)}
                placeholder="••••"
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-center text-lg font-bold tracking-[0.35em]"
                required
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setRestoreTargetBackup(null)}
              >
                {t('cancel')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={restoreBusy}
                icon={<Lock className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                {tx('تأكيد الاسترجاع', 'Confirm Restore')}
              </Button>
            </div>
          </form>
        ) : null}
      </Modal>
    </div>
  );
}
