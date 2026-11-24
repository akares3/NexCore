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
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';

export function PluginsStorePage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onNavigate: (route: NavRoute | `/${string}`) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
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
  } | null>(null);
  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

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
    setPinActionTarget({ kind, plugin, targetEnabled });
    setDevPin('');
    setActionError(null);
    setPinModalOpen(true);
  };

  const handleExecutePinAction = async (): Promise<void> => {
    if (!pinActionTarget) return;
    if (!devPin.trim()) {
      setActionError('يرجى إدخال رقم PIN المطور الخاص بـ NexSolutions');
      return;
    }

    setActionBusy(true);
    setActionError(null);

    try {
      if (pinActionTarget.kind === 'toggle') {
        await apiPost('/api/plugins/toggle', {
          branch_id: props.bootstrap.active_branch_id,
          plugin_id: pinActionTarget.plugin.id,
          enabled: pinActionTarget.targetEnabled ?? !pinActionTarget.plugin.is_enabled,
          developer_pin: devPin.trim(),
        });
        props.notify(
          'success',
          pinActionTarget.targetEnabled
            ? `تم تفعيل إضافة ${pinActionTarget.plugin.brand_name} بنجاح`
            : `تم تعطيل إضافة ${pinActionTarget.plugin.brand_name} وإخفائها من الواجهة`,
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
    if (item.vertical === 'custody') {
      return <Wallet className="h-6 w-6 text-amber-600 dark:text-amber-400" />;
    }
    if (item.vertical === 'contracting') {
      return <Boxes className="h-6 w-6 text-blue-600 dark:text-blue-400" />;
    }
    if (item.vertical === 'manufacturing') {
      return <Hammer className="h-6 w-6 text-orange-600 dark:text-orange-400" />;
    }
    if (item.id === 'nexcore.plugin.nexcrm') {
      return <Users className="h-6 w-6 text-rose-600 dark:text-rose-400" />;
    }
    return <Puzzle className="h-6 w-6 text-indigo-600 dark:text-indigo-400" />;
  };

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <PageHeader
        title="متجر وكتالوج إضافات NexCore OS"
        subtitle="إدارة وحدات الأعمال القطاعية، تفعيل وتعطيل الإضافات، وتثبيت التوسعات المعيارية عبر بوابة المطور الآمنة."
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
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => props.onNavigate('launcher')}
            >
              العودة للـ Launcher
            </Button>
          </div>
        }
      />

      {/* Tabs */}
      <div className="flex items-center gap-3 border-b border-slate-200 dark:border-slate-800 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('installed')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold transition ${
            activeTab === 'installed'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>المثبتة والمفعّلة ({installedPlugins.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('catalog')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold transition ${
            activeTab === 'catalog'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Sparkles className="h-4 w-4" />
          <span>كتالوج NexCore الشامل والتوسعات ({catalog.length})</span>
        </button>
      </div>

      {/* Installed Tab View */}
      {activeTab === 'installed' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {installedPlugins.map((plugin) => (
            <Card
              key={plugin.id}
              className="p-5 flex flex-col justify-between border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
            >
              <div>
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800">
                    {renderPluginIcon(plugin)}
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <Badge tone={plugin.is_enabled ? 'success' : 'neutral'}>
                      {plugin.is_enabled ? 'مفعّل ونشط' : 'معطّل'}
                    </Badge>
                    {plugin.is_external ? (
                      <span className="text-[10px] text-purple-600 dark:text-purple-400 font-semibold bg-purple-50 dark:bg-purple-950/50 px-2 py-0.5 rounded-md border border-purple-200 dark:border-purple-800/40">
                        إضافة خارجية
                      </span>
                    ) : (
                      <span className="text-[10px] text-slate-500 font-medium">مدمج بالنظام</span>
                    )}
                  </div>
                </div>

                <div className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 mb-1">
                  {plugin.brand_name} <span className="text-slate-400 text-[10px]">v{plugin.version}</span>
                </div>
                <h4 className="text-base font-bold text-slate-900 dark:text-slate-100 mb-1.5">
                  {plugin.title_ar}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed mb-4">
                  {plugin.description_ar}
                </p>
              </div>

              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                <Button
                  variant={plugin.is_enabled ? 'secondary' : 'primary'}
                  size="sm"
                  onClick={() => handleOpenPinModal('toggle', plugin, !plugin.is_enabled)}
                  className="flex items-center gap-1.5 text-xs"
                >
                  <Power className="h-3.5 w-3.5" />
                  <span>{plugin.is_enabled ? 'تعطيل الإضافة' : 'تفعيل الإضافة'}</span>
                </Button>

                {plugin.is_external ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleOpenPinModal('uninstall', plugin)}
                    className="text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs flex items-center gap-1"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>إلغاء التثبيت</span>
                  </Button>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      ) : null}

      {/* Full Catalog Tab View */}
      {activeTab === 'catalog' ? (
        <div className="space-y-6">
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-4 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-3">
            <Lock className="h-4 w-4 text-amber-500 shrink-0" />
            <span>
              جميع عمليات تثبيت أو تعديل الإضافات مقفولة بـ <strong>Developer PIN</strong> الخاص بشركة NexSolutions لحماية الحسابات واستقرار النظام.
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {catalog.map((plugin) => {
              const isComingSoon = plugin.availability === 'coming_soon';
              const isRemoved = plugin.is_removed;

              return (
                <Card
                  key={plugin.id}
                  className={`p-5 flex flex-col justify-between border ${
                    isComingSoon
                      ? 'border-dashed border-amber-300 dark:border-amber-700/60 bg-amber-50/20 dark:bg-amber-950/10'
                      : isRemoved
                        ? 'border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 opacity-80'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3 mb-3">
                      <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800">
                        {renderPluginIcon(plugin)}
                      </div>
                      <div>
                        {isComingSoon ? (
                          <Badge tone="warning">متاح قريباً / للطلب</Badge>
                        ) : isRemoved ? (
                          <Badge tone="neutral">في سلة التراجع (Undo)</Badge>
                        ) : plugin.is_enabled ? (
                          <Badge tone="success">مثبت ومفعّل</Badge>
                        ) : (
                          <Badge tone="neutral">مثبت (معطّل)</Badge>
                        )}
                      </div>
                    </div>

                    <div className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 mb-1">
                      {plugin.brand_name}
                    </div>
                    <h4 className="text-base font-bold text-slate-900 dark:text-slate-100 mb-1.5">
                      {plugin.title_ar}
                    </h4>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed mb-4">
                      {plugin.description_ar}
                    </p>
                  </div>

                  <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                    {isComingSoon ? (
                      <span className="text-xs text-amber-700 dark:text-amber-400 font-medium">
                        تواصل مع المطور للتفعيل القطاعي
                      </span>
                    ) : isRemoved ? (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => handleOpenPinModal('restore', plugin)}
                        className="flex items-center gap-1.5 text-xs bg-emerald-600 hover:bg-emerald-700"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>استعادة الإضافة (Restore)</span>
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => handleOpenPinModal('toggle', plugin, !plugin.is_enabled)}
                        className="text-xs"
                      >
                        {plugin.is_enabled ? 'تعطيل' : 'تفعيل'}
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
        title="تأكيد العملية — رقم PIN المطور"
      >
        <div className="space-y-4 p-2">
          <div className="flex items-start gap-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
            <ShieldAlert className="h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <div className="font-bold mb-0.5">منطقة المطور المحمية (NexSolutions)</div>
              <div>
                تفعيل أو إلغاء تثبيت أو استعادة الإضافات يؤثر على هيكل النظام والواجهة. يرجى إدخال Developer PIN للمتابعة.
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              رقم PIN المطور (Developer PIN):
            </label>
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              autoFocus
              value={devPin}
              onChange={(e) => setDevPin(e.target.value)}
              placeholder="••••"
              disabled={actionBusy}
              className="w-full text-center text-xl tracking-widest px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          {actionError ? (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 font-medium">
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
              إلغاء
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                void handleExecutePinAction();
              }}
              disabled={actionBusy || !devPin.trim()}
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              {actionBusy ? 'جاري التحقق...' : 'تأكيد العملية'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
