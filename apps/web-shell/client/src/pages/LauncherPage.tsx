import { useMemo } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  Bot,
  Boxes,
  ChefHat,
  Clock,
  Hammer,
  Package,
  Puzzle,
  RefreshCw,
  Settings,
  ShoppingBag,
  Store,
  Truck,
  Users,
} from 'lucide-react';
import type { ParsedAppRoute } from '@nexcore/ui';
import { Badge, Button, PageHeader } from '../components/UiPrimitives';
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';

interface LauncherAppTile {
  id: string;
  title: string;
  brand: string;
  description: string;
  icon: JSX.Element;
  logoUrl?: string;
  badge?: string;
  badgeTone?: 'success' | 'info' | 'warning' | 'neutral';
  route: NavRoute | ParsedAppRoute;
}

export function LauncherPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onNavigate: (route: NavRoute | ParsedAppRoute | `/${string}`) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();

  const pluginById = useMemo(() => {
    const map = new Map(props.bootstrap.plugins.map((p) => [p.manifest.id, p]));
    return map;
  }, [props.bootstrap.plugins]);

  const isCashEnabled = Boolean(pluginById.get('nexcore.plugin.nexcash')?.is_enabled);
  const isStockEnabled = Boolean(pluginById.get('nexcore.plugin.nexstock')?.is_enabled);
  const isCrmEnabled = Boolean(pluginById.get('nexcore.plugin.nexcrm')?.is_enabled);
  const isBooksEnabled = Boolean(pluginById.get('nexcore.plugin.nexbooks')?.is_enabled);
  const isReportsEnabled = Boolean(pluginById.get('nexcore.plugin.nexreports')?.is_enabled);
  const isKitchenEnabled = Boolean(pluginById.get('nexcore.plugin.nexkitchen')?.is_enabled);
  const isPilotEnabled = Boolean(pluginById.get('nexcore.plugin.nexpilot')?.is_enabled);

  const externalActive = useMemo(() => {
    const list = props.bootstrap.catalog ?? [];
    return list.filter((p) => p.is_external && p.is_installed && p.is_enabled);
  }, [props.bootstrap.catalog]);

  const appTiles = useMemo<LauncherAppTile[]>(() => {
    const tiles: LauncherAppTile[] = [];
    const cashLogo = pluginById.get('nexcore.plugin.nexcash')?.manifest.logo_url ?? '/brand/nc-icon.png';

    if (isCashEnabled) {
      tiles.push({
        id: 'nexcash-pos',
        title: t('routePos'),
        brand: 'NexCash',
        description: t('launcherDescPos'),
        logoUrl: cashLogo,
        icon: <ShoppingBag className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        badge: props.bootstrap.open_shift ? t('shiftOpen') : t('launcherReady'),
        badgeTone: props.bootstrap.open_shift ? 'success' : 'neutral',
        route: 'pos',
      });
      tiles.push({
        id: 'nexcash-shifts',
        title: t('routeShifts'),
        brand: 'NexCash',
        description: t('launcherDescShifts'),
        icon: <Clock className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        route: 'shifts',
      });
    }

    if (isKitchenEnabled) {
      tiles.push({
        id: 'nexkitchen-kds',
        title: t('routeKds'),
        brand: 'NexKitchen',
        description: t('launcherDescKds'),
        icon: <ChefHat className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        route: 'kds',
      });
    }

    if (isStockEnabled) {
      tiles.push({
        id: 'nexstock-items',
        title: t('routeCatalog'),
        brand: 'NexStock',
        description: t('launcherDescCatalog'),
        icon: <Package className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        route: 'catalog',
      });
      tiles.push({
        id: 'nexstock-warehouses',
        title: t('routeStock'),
        brand: 'NexStock',
        description: t('launcherDescStock'),
        icon: <Boxes className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        badge:
          props.bootstrap.stock_matrix.in_transit_transfers_count > 0
            ? tx(
                `${props.bootstrap.stock_matrix.in_transit_transfers_count} تحويل`,
                `${props.bootstrap.stock_matrix.in_transit_transfers_count} in transit`,
              )
            : undefined,
        badgeTone: 'info',
        route: 'stock',
      });
      tiles.push({
        id: 'nexstock-purchases',
        title: t('routePurchases'),
        brand: 'NexStock',
        description: t('launcherDescPurchases'),
        icon: <Truck className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        route: 'purchases',
      });
    }

    if (isCrmEnabled) {
      tiles.push({
        id: 'nexcrm-customers',
        title: t('routeCustomers'),
        brand: 'NexCRM',
        description: t('launcherDescCustomers'),
        icon: <Users className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        route: 'customers',
      });
    }

    if (isBooksEnabled) {
      tiles.push({
        id: 'nexbooks-accounting',
        title: t('routeAccounting'),
        brand: 'NexBooks',
        description: t('launcherDescAccounting'),
        icon: <BarChart3 className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        route: 'accounting',
      });
    }

    if (isReportsEnabled) {
      tiles.push({
        id: 'nexreports-hub',
        title: t('routeReports'),
        brand: 'NexReports',
        description: t('launcherDescReports'),
        icon: <BarChart3 className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        route: 'reports',
      });
    }

    for (const ext of externalActive) {
      tiles.push({
        id: ext.id,
        title: lang === 'en' ? ext.brand_name : ext.title_ar,
        brand: ext.brand_name,
        description: ext.description_ar,
        logoUrl: ext.logo_url,
        icon:
          ext.vertical === 'manufacturing' ? (
            <Hammer className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />
          ) : (
            <Puzzle className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />
          ),
        badge: t('launcherExternal'),
        badgeTone: 'neutral',
        route: { route: 'plugin', recordId: ext.id },
      });
    }

    if (isPilotEnabled) {
      tiles.push({
        id: 'core-nexpilot',
        title: t('routePilot'),
        brand: 'NexPilot',
        description: t('launcherDescPilot'),
        icon: <Bot className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
        route: 'pilot',
      });
    }

    tiles.push({
      id: 'core-settings',
      title: t('routeSettings'),
      brand: 'NexCore',
      description: t('launcherDescSettings'),
      icon: <Settings className="h-5 w-5 text-[var(--ink-primary)]" strokeWidth={1.5} />,
      route: 'settings',
    });

    return tiles;
  }, [
    pluginById,
    isCashEnabled,
    isKitchenEnabled,
    isPilotEnabled,
    isStockEnabled,
    isCrmEnabled,
    isBooksEnabled,
    externalActive,
    props.bootstrap.open_shift,
    props.bootstrap.stock_matrix.in_transit_transfers_count,
    lang,
    t,
    tx,
  ]);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Clean ERPNext Espresso Workspace Header (Zero AI-Slop Gradient Banner) */}
      <PageHeader
        title={props.bootstrap.organization.name}
        subtitle={`${props.user.name} · ${props.user.role_name}`}
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void props.onRefresh();
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              <span>{t('refresh')}</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => props.onNavigate('plugins')}
            >
              <Store className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              <span>{t('launcherStoreBtn')}</span>
            </Button>
          </div>
        }
      />

      {/* Active Workspace Applications Grid */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            {t('launcherActiveApps')} ({appTiles.length})
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {appTiles.map((app) => (
            <button
              key={app.id}
              type="button"
              onClick={() => props.onNavigate(app.route)}
              className="group flex flex-col justify-between rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-4 text-start transition-colors hover:border-[var(--outline-strong)] hover:bg-[var(--surface-subtle)]/40 focus-visible:outline-none"
            >
              <div>
                <div className="mb-3 flex items-start justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)]">
                    {app.logoUrl ? (
                      <img
                        src={app.logoUrl}
                        alt={app.brand}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      app.icon
                    )}
                  </div>
                  {app.badge ? (
                    <Badge tone={app.badgeTone ?? 'neutral'}>{app.badge}</Badge>
                  ) : null}
                </div>

                <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                  {app.brand}
                </div>
                <h3 className="mt-0.5 text-sm font-bold text-[var(--ink-primary)]">
                  {app.title}
                </h3>
                <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--ink-secondary)]">
                  {app.description}
                </p>
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-[var(--outline-subtle)] pt-2.5 text-[11px] font-semibold text-[var(--ink-muted)] group-hover:text-[var(--ink-primary)]">
                <span>{t('launcherOpenApp')}</span>
                <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
