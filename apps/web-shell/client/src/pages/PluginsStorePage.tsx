import { useEffect, useMemo, useState } from 'react';
import {
  Boxes,
  CheckCircle2,
  Hammer,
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
  apiPost,
  fetchPluginCatalog,
  restoreExternalPluginApi,
  uninstallExternalPluginApi,
} from '../lib/api';
import { translateErrorAr } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';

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

  const loadCatalog = async (): Promise<void> => {
    setLoading(true);
    try {
      const items = await fetchPluginCatalog(props.bootstrap.active_branch_id);
      setCatalog(items);
    } catch (err) {
      props.notify(
        'error',
        `تعذر جلب كتالوج الإضافات: ${translateErrorAr(err instanceof Error ? err.message : String(err))}`,
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCatalog();
  }, [props.bootstrap.active_branch_id]);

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
      setActionError('أدخل رقم PIN المطور أولاً');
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
            ? `تم تفعيل ${pinActionTarget.plugin.brand_name}`
            : cascadeDependents
              ? `تم تعطيل ${pinActionTarget.plugin.brand_name} والتابعين لها`
              : `تم تعطيل ${pinActionTarget.plugin.brand_name}`,
        );
      } else if (pinActionTarget.kind === 'uninstall') {
        await uninstallExternalPluginApi({
          pluginId: pinActionTarget.plugin.id,
          developerPin: devPin.trim(),
          branchId: props.bootstrap.active_branch_id,
        });
        props.notify(
          'success',
          `تم إلغاء تثبيت إضافة ${pinActionTarget.plugin.brand_name} ونقلها إلى سلة التراجع (Undo)`,
        );
      } else if (pinActionTarget.kind === 'restore') {
        await restoreExternalPluginApi({
          pluginId: pinActionTarget.plugin.id,
          developerPin: devPin.trim(),
          branchId: props.bootstrap.active_branch_id,
        });
        props.notify('success', `تمت استعادة إضافة ${pinActionTarget.plugin.brand_name} بنجاح`);
      }

      setPinModalOpen(false);
      await loadCatalog();
      await props.onRefresh();
    } catch (err) {
      setActionError(translateErrorAr(err instanceof Error ? err.message : String(err)));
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
                {actionBusy ? 'جاري التنفيذ...' : 'تعطيل مع التابعين'}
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
                {actionBusy ? 'جاري التحقق...' : 'تأكيد'}
              </Button>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
