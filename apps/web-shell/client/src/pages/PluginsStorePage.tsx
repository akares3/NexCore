import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Boxes,
  CheckCircle2,
  Copy,
  Hammer,
  KeyRound,
  Lock,
  Power,
  Puzzle,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
  Wallet,
} from 'lucide-react';
import type { CatalogPluginItem } from '@nexcore/plugin-harness';
import { Badge, Button, Card, Modal, PageHeader } from '../components/UiPrimitives';
import {
  activateLicenseApi,
  apiPost,
  fetchLicenseStatusApi,
  fetchPluginCatalog,
  restoreExternalPluginApi,
  uninstallExternalPluginApi,
} from '../lib/api';
import { formatDateShort, translateError } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData, LicenseStatusSnapshot, NavRoute } from '../lib/types';

export function PluginsStorePage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onNavigate: (route: NavRoute | `/${string}`) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();
  const [activeTab, setActiveTab] = useState<'installed' | 'catalog'>('installed');
  const [catalog, setCatalog] = useState<CatalogPluginItem[]>(() => {
    if (props.bootstrap.catalog && props.bootstrap.catalog.length > 0) {
      return props.bootstrap.catalog;
    }
    return props.bootstrap.plugins.map((p) => ({
      id: p.manifest.id,
      brand_name: p.manifest.brand_name,
      title_ar: p.manifest.title_ar,
      description_ar: p.manifest.description_ar,
      version: p.manifest.version,
      vertical: p.manifest.vertical,
      icon: p.manifest.icon,
      logo_url: p.manifest.logo_url,
      availability: p.manifest.availability ?? 'builtin',
      is_installed: p.manifest.availability !== 'coming_soon',
      is_enabled: p.is_enabled,
      is_external: false,
      is_removed: false,
      requires: p.manifest.requires,
      ui_slots: p.manifest.ui_slots ?? [],
      ui_schema: p.manifest.ui_schema,
      client_entry: p.manifest.client_entry,
      updated_at: p.updated_at,
    }));
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatusSnapshot | null>(
    props.bootstrap.license_status ?? null,
  );
  const [licenseKeyInput, setLicenseKeyInput] = useState<string>('');
  const [licenseBusy, setLicenseBusy] = useState<boolean>(false);

  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === props.bootstrap.active_branch_id)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  // Developer PIN Modal State
  const [pinModalOpen, setPinModalOpen] = useState<boolean>(false);
  const [devPin, setDevPin] = useState<string>('');
  const [pinActionTarget, setPinActionTarget] = useState<{
    kind: 'toggle' | 'uninstall' | 'restore';
    plugin: CatalogPluginItem;
    targetEnabled?: boolean;
    activeDependents?: CatalogPluginItem[];
  } | null>(null);
  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const findActiveDependents = (pluginId: string): CatalogPluginItem[] => {
    const active = catalog.filter((c) => c.is_installed && !c.is_removed && c.is_enabled);
    const ordered: CatalogPluginItem[] = [];
    const visited = new Set<string>();
    const visit = (targetId: string): void => {
      if (visited.has(targetId)) return;
      visited.add(targetId);
      for (const item of active) {
        if (item.id !== targetId && item.requires.includes(targetId)) {
          visit(item.id);
          if (!ordered.some((o) => o.id === item.id)) {
            ordered.push(item);
          }
        }
      }
    };
    visit(pluginId);
    return ordered;
  };

  const loadCatalog = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const [items, lic] = await Promise.all([
        fetchPluginCatalog(props.bootstrap.active_branch_id),
        fetchLicenseStatusApi(activeDeviceId).catch(() => null),
      ]);
      setCatalog(items);
      if (lic) {
        setLicenseStatus(lic);
      }
    } catch (err) {
      props.notify(
        'error',
        translateError(err instanceof Error ? err.message : String(err), lang),
      );
    } finally {
      setLoading(false);
    }
  }, [props.bootstrap.active_branch_id, activeDeviceId, lang, props]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const handleCopyMachineId = async (): Promise<void> => {
    const machineId = licenseStatus?.machine_id ?? '';
    if (!machineId || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(machineId);
      props.notify('success', tx('تم نسخ معرف الجهاز', 'Machine ID copied'));
    } catch {
      props.notify('info', machineId);
    }
  };

  const handleActivateLicense = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!licenseKeyInput.trim()) return;
    setLicenseBusy(true);
    try {
      const res = await activateLicenseApi(licenseKeyInput.trim());
      setLicenseStatus(res.status);
      setLicenseKeyInput('');
      props.notify('success', tx('تم تفعيل الترخيص بنجاح', 'License activated'));
      await props.onRefresh();
    } catch (err) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setLicenseBusy(false);
    }
  };

  const installedPlugins = useMemo(
    () => catalog.filter((c) => c.is_installed && !c.is_removed),
    [catalog],
  );

  const handleOpenPinModal = (
    kind: 'toggle' | 'uninstall' | 'restore',
    plugin: CatalogPluginItem,
    targetEnabled?: boolean,
  ): void => {
    const activeDependents =
      kind === 'toggle' && targetEnabled === false ? findActiveDependents(plugin.id) : [];
    setPinActionTarget({ kind, plugin, targetEnabled, activeDependents });
    setDevPin('');
    setActionError(null);
    setPinModalOpen(true);
  };

  const handleExecutePinAction = async (cascadeDependents = false): Promise<void> => {
    if (!pinActionTarget) return;
    if (!devPin.trim()) {
      setActionError(tx('أدخل رقم PIN المطور أولاً', 'Enter Developer PIN first'));
      return;
    }

    setActionBusy(true);
    setActionError(null);

    try {
      if (pinActionTarget.kind === 'toggle') {
        const nextEnabled = pinActionTarget.targetEnabled ?? !pinActionTarget.plugin.is_enabled;
        await apiPost('/api/plugins/toggle', {
          branch_id: props.bootstrap.active_branch_id,
          plugin_id: pinActionTarget.plugin.id,
          enabled: nextEnabled,
          cascade_dependents: cascadeDependents,
          developer_pin: devPin.trim(),
        });
        props.notify(
          'success',
          nextEnabled
            ? tx(`تم تفعيل ${pinActionTarget.plugin.brand_name}`, `Enabled ${pinActionTarget.plugin.brand_name}`)
            : cascadeDependents
              ? tx(`تم تعطيل ${pinActionTarget.plugin.brand_name} والتابعين لها`, `Disabled ${pinActionTarget.plugin.brand_name} and dependents`)
              : tx(`تم تعطيل ${pinActionTarget.plugin.brand_name}`, `Disabled ${pinActionTarget.plugin.brand_name}`),
        );
      } else if (pinActionTarget.kind === 'uninstall') {
        await uninstallExternalPluginApi({
          pluginId: pinActionTarget.plugin.id,
          developerPin: devPin.trim(),
          branchId: props.bootstrap.active_branch_id,
        });
        props.notify(
          'success',
          tx(
            `تم إلغاء تثبيت ${pinActionTarget.plugin.brand_name}`,
            `Uninstalled ${pinActionTarget.plugin.brand_name}`,
          ),
        );
      } else if (pinActionTarget.kind === 'restore') {
        await restoreExternalPluginApi({
          pluginId: pinActionTarget.plugin.id,
          developerPin: devPin.trim(),
          branchId: props.bootstrap.active_branch_id,
        });
        props.notify(
          'success',
          tx(
            `تمت استعادة ${pinActionTarget.plugin.brand_name}`,
            `Restored ${pinActionTarget.plugin.brand_name}`,
          ),
        );
      }

      setPinModalOpen(false);
      await loadCatalog();
      await props.onRefresh();
    } catch (err) {
      setActionError(translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setActionBusy(false);
    }
  };

  const renderPluginIcon = (item: CatalogPluginItem): JSX.Element => {
    if (item.logo_url) {
      return (
        <img
          src={item.logo_url}
          alt={item.brand_name}
          className="h-7 w-7 rounded-[6px] object-cover"
        />
      );
    }
    if (item.vertical === 'custody') {
      return <Wallet className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />;
    }
    if (item.vertical === 'contracting') {
      return <Boxes className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />;
    }
    if (item.vertical === 'manufacturing') {
      return <Hammer className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />;
    }
    if (item.id === 'nexcore.plugin.nexcrm') {
      return <Users className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />;
    }
    return <Puzzle className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />;
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        title={t('storeTitle')}
        subtitle={t('storeSubtitle')}
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void loadCatalog();
              }}
              disabled={loading}
              className="flex items-center gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
              <span>{t('refresh')}</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => props.onNavigate('launcher')}
            >
              {t('routeLauncher')}
            </Button>
          </div>
        }
      />

      {/* Compact Offline License Card */}
      <Card data-license-card="offline" className="space-y-3 p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)]">
              <KeyRound className="h-4 w-4 text-[var(--ink-primary)]" strokeWidth={1.5} aria-hidden="true" />
            </div>
            <div>
              <div className="text-sm font-bold text-[var(--ink-primary)]">
                {tx('ترخيص التشغيل المحلي', 'Offline Commercial License')}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                <span>{tx('معرف الجهاز:', 'Machine ID:')}</span>
                <span className="font-mono font-bold text-[var(--ink-primary)] tabular-nums" dir="ltr">
                  {licenseStatus?.machine_id ?? '—'}
                </span>
                {licenseStatus?.machine_id ? (
                  <button
                    type="button"
                    onClick={() => void handleCopyMachineId()}
                    aria-label={tx('نسخ', 'Copy')}
                    className="inline-flex items-center gap-1 rounded border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  >
                    <Copy className="h-3 w-3" strokeWidth={1.5} />
                    <span>{tx('نسخ', 'Copy')}</span>
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge
              tone={
                licenseStatus?.state === 'valid'
                  ? 'success'
                  : licenseStatus?.state === 'in_grace'
                    ? 'warning'
                    : licenseStatus?.state === 'expired' ||
                        licenseStatus?.state === 'invalid' ||
                        licenseStatus?.state === 'machine_mismatch'
                      ? 'danger'
                      : 'neutral'
              }
            >
              {licenseStatus?.state === 'valid'
                ? tx('مفعّل', 'Active')
                : licenseStatus?.state === 'in_grace'
                  ? tx(
                      `فترة سماح (${licenseStatus.grace_days_remaining ?? 0} يوم)`,
                      `Grace (${licenseStatus.grace_days_remaining ?? 0}d left)`,
                    )
                  : licenseStatus?.state === 'expired'
                    ? tx('منتهي', 'Expired')
                    : licenseStatus?.state === 'machine_mismatch'
                      ? tx('جهاز مختلف', 'Machine Mismatch')
                      : licenseStatus?.state === 'invalid'
                        ? tx('غير صالح', 'Invalid')
                        : tx('غير مفعّل', 'Unconfigured')}
            </Badge>

            {licenseStatus?.configured ? (
              <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                {licenseStatus.expires_at
                  ? `${tx('ينتهي في:', 'Expires:')} ${formatDateShort(licenseStatus.expires_at)}`
                  : tx('مدى الحياة', 'Perpetual')}
              </span>
            ) : null}
          </div>
        </div>

        <form onSubmit={(e) => void handleActivateLicense(e)} className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={licenseKeyInput}
            onChange={(e) => setLicenseKeyInput(e.target.value)}
            placeholder="NEXCORE-LIC-V1...."
            dir="ltr"
            disabled={licenseBusy}
            className="h-9 flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 font-mono text-xs text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={licenseBusy}
            disabled={licenseBusy || !licenseKeyInput.trim()}
          >
            {t('licenseActivate')}
          </Button>
        </form>
      </Card>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-[var(--outline-subtle)] pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('installed')}
          className={`flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] px-3 text-xs font-semibold transition-colors ${
            activeTab === 'installed'
              ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>{t('storeTabInstalled')} ({installedPlugins.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('catalog')}
          className={`flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] px-3 text-xs font-semibold transition-colors ${
            activeTab === 'catalog'
              ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>{t('storeTabAll')} ({catalog.length})</span>
        </button>
      </div>

      {/* Installed Tab View */}
      {activeTab === 'installed' ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {installedPlugins.map((plugin) => (
            <Card
              key={plugin.id}
              className="flex flex-col justify-between p-4"
            >
              <div>
                <div className="mb-3 flex items-start justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)]">
                    {renderPluginIcon(plugin)}
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <Badge tone={plugin.is_enabled ? 'success' : 'neutral'}>
                      {plugin.is_enabled ? t('active') : t('inactive')}
                    </Badge>
                    <span className="text-[10px] font-medium text-[var(--ink-muted)]">
                      {plugin.is_external ? tx('إضافة خارجية', 'External') : tx('وحدة أساسية', 'Built-in')}
                    </span>
                  </div>
                </div>

                <div className="mb-0.5 text-[11px] font-semibold text-[var(--ink-muted)]">
                  {plugin.brand_name} <span className="text-[10px]">v{plugin.version}</span>
                </div>
                <h4 className="mb-1 text-sm font-bold text-[var(--ink-primary)]">
                  {lang === 'en' ? plugin.brand_name : plugin.title_ar}
                </h4>
                <p className="mb-4 text-xs leading-relaxed text-[var(--ink-secondary)]">
                  {plugin.description_ar}
                </p>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-[var(--outline-subtle)] pt-3">
                <Button
                  variant={plugin.is_enabled ? 'secondary' : 'primary'}
                  size="sm"
                  onClick={() => handleOpenPinModal('toggle', plugin, !plugin.is_enabled)}
                  className="flex items-center gap-1.5 text-xs"
                >
                  <Power className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>{plugin.is_enabled ? t('disable') : t('enable')}</span>
                </Button>

                {plugin.is_external ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleOpenPinModal('uninstall', plugin)}
                    className="flex items-center gap-1 text-xs text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>{t('delete')}</span>
                  </Button>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      ) : null}

      {/* Full Catalog Tab View */}
      {activeTab === 'catalog' ? (
        <div className="space-y-4">
          <div className="flex items-center gap-2.5 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--ink-secondary)]">
            <Lock className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" strokeWidth={1.5} />
            <span>
              {tx(
                'تفعيل أو تعطيل الإضافات محمي برمز المطور لحماية الحسابات.',
                'Plugin changes require Developer PIN approval.',
              )}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {catalog.map((plugin) => {
              const isComingSoon = plugin.availability === 'coming_soon';
              const isRemoved = plugin.is_removed;

              return (
                <Card
                  key={plugin.id}
                  className={`flex flex-col justify-between p-4 ${
                    isComingSoon || isRemoved ? 'border-dashed opacity-85' : ''
                  }`}
                >
                  <div>
                    <div className="mb-3 flex items-start justify-between gap-2">
                      <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)]">
                        {renderPluginIcon(plugin)}
                      </div>
                      <div>
                        {isComingSoon ? (
                          <Badge tone="warning">{t('storeTabComingSoon')}</Badge>
                        ) : isRemoved ? (
                          <Badge tone="neutral">{tx('محذوفة', 'Removed')}</Badge>
                        ) : plugin.is_enabled ? (
                          <Badge tone="success">{t('active')}</Badge>
                        ) : (
                          <Badge tone="neutral">{t('inactive')}</Badge>
                        )}
                      </div>
                    </div>

                    <div className="mb-0.5 text-[11px] font-semibold text-[var(--ink-muted)]">
                      {plugin.brand_name}
                    </div>
                    <h4 className="mb-1 text-sm font-bold text-[var(--ink-primary)]">
                      {lang === 'en' ? plugin.brand_name : plugin.title_ar}
                    </h4>
                    <p className="mb-4 text-xs leading-relaxed text-[var(--ink-secondary)]">
                      {plugin.description_ar}
                    </p>
                  </div>

                  <div className="flex items-center justify-between border-t border-[var(--outline-subtle)] pt-3">
                    {isComingSoon ? (
                      <span className="text-xs font-medium text-[var(--ink-muted)]">
                        {tx('متاحة عند الطلب', 'Available on request')}
                      </span>
                    ) : isRemoved ? (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => handleOpenPinModal('restore', plugin)}
                        className="flex items-center gap-1.5 text-xs"
                      >
                        <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>{tx('استعادة', 'Restore')}</span>
                      </Button>
                    ) : (
                      <Button
                        variant={plugin.is_enabled ? 'secondary' : 'primary'}
                        size="sm"
                        onClick={() => handleOpenPinModal('toggle', plugin, !plugin.is_enabled)}
                        className="text-xs"
                      >
                        {plugin.is_enabled ? t('disable') : t('enable')}
                      </Button>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Developer PIN Modal */}
      <Modal
        open={pinModalOpen}
        onClose={() => {
          if (!actionBusy) setPinModalOpen(false);
        }}
        title={tx('تأكيد العملية — PIN المطور', 'Confirm — Developer PIN')}
      >
        <div className="space-y-4 p-2">
          <div className="flex items-start gap-3 rounded-[var(--radius-card)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-xs text-[var(--tone-warning-ink)]">
            <ShieldAlert className="h-5 w-5 shrink-0 text-[var(--tone-warning-ink)]" aria-hidden="true" />
            <div>
              <div className="mb-0.5 font-bold">
                {tx('منطقة المطور المحمية (NexSolutions)', 'Protected Developer Zone (NexSolutions)')}
              </div>
              <div>
                {tx(
                  'تفعيل أو إلغاء تثبيت أو استعادة الإضافات يؤثر على هيكل النظام والواجهة. يرجى إدخال Developer PIN للمتابعة.',
                  'Toggling, uninstalling, or restoring plugins changes system modules. Enter Developer PIN to continue.',
                )}
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
              {tx('رقم PIN المطور (Developer PIN):', 'Developer PIN:')}
            </label>
            <input
              type="password"
              inputMode="text"
              maxLength={64}
              autoFocus
              value={devPin}
              onChange={(e) => setDevPin(e.target.value)}
              placeholder="••••"
              disabled={actionBusy}
              className="w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-4 py-2.5 text-center text-xl tracking-widest text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
            />
          </div>

          {pinActionTarget?.activeDependents && pinActionTarget.activeDependents.length > 0 ? (
            <div className="space-y-1 rounded-[var(--radius-control)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-xs text-[var(--tone-warning-ink)]">
              <div className="font-bold">
                {tx('توجد إضافات تابعة نشطة', 'Active Dependent Plugins')}
              </div>
              <div>
                {tx('هذه الإضافة مطلوبة لتشغيل:', 'Required by:')}{' '}
                <strong>
                  {pinActionTarget.activeDependents.map((d) => d.brand_name).join('، ')}
                </strong>
                .{' '}
                {tx(
                  'يمكنك تعطيلها مع التابعين لها بضغطة واحدة.',
                  'You can disable it along with its dependents in one click.',
                )}
              </div>
            </div>
          ) : null}

          {actionError ? (
            <div className="rounded-[var(--radius-control)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] p-3 text-xs font-medium text-[var(--tone-danger-ink)]">
              {actionError}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPinModalOpen(false)}
              disabled={actionBusy}
            >
              {tx('إلغاء', 'Cancel')}
            </Button>
            {pinActionTarget?.activeDependents && pinActionTarget.activeDependents.length > 0 ? (
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  void handleExecutePinAction(true);
                }}
                disabled={actionBusy || !devPin.trim()}
              >
                {actionBusy ? tx('جاري التنفيذ...', 'Working...') : t('storeDisableWithDeps')}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  void handleExecutePinAction(false);
                }}
                disabled={actionBusy || !devPin.trim()}
              >
                {actionBusy ? tx('جاري التحقق...', 'Verifying...') : t('confirm')}
              </Button>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
