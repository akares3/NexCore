import { useMemo } from 'react';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Bot,
  Boxes,
  ChefHat,
  Clock,
  FileText,
  Hammer,
  Package,
  Puzzle,
  RefreshCw,
  Settings,
  ShoppingBag,
  Store,
  Truck,
  Users,
  Wallet,
} from 'lucide-react';
import type { ParsedAppRoute } from '@nexcore/ui';
import { Badge, Button, PageHeader } from '../components/UiPrimitives';
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';
import { clientPluginCatalog } from '../plugins/descriptors';

interface LauncherAppTile {
  id: string;
  title: string;
  brand: string;
  description: string;
  subScreens?: string[];
  icon: JSX.Element;
  logoUrl?: string;
  badge?: string;
  badgeTone?: 'success' | 'info' | 'warning' | 'neutral';
  route: NavRoute | ParsedAppRoute;
}

function renderTileIcon(iconName: string): JSX.Element {
  const cls = 'h-5 w-5 text-[var(--ink-primary)]';
  switch (iconName) {
    case 'cashier':
      return <ShoppingBag className={cls} strokeWidth={1.5} />;
    case 'shifts':
      return <Clock className={cls} strokeWidth={1.5} />;
    case 'orders':
      return <FileText className={cls} strokeWidth={1.5} />;
    case 'utensils':
      return <ChefHat className={cls} strokeWidth={1.5} />;
    case 'catalog':
      return <Package className={cls} strokeWidth={1.5} />;
    case 'inventory':
      return <Boxes className={cls} strokeWidth={1.5} />;
    case 'purchases':
      return <Truck className={cls} strokeWidth={1.5} />;
    case 'users':
      return <Users className={cls} strokeWidth={1.5} />;
    case 'ledger':
    case 'bar-chart':
      return <BarChart3 className={cls} strokeWidth={1.5} />;
    case 'wallet':
      return <Wallet className={cls} strokeWidth={1.5} />;
    case 'activity':
      return <Activity className={cls} strokeWidth={1.5} />;
    case 'bot':
      return <Bot className={cls} strokeWidth={1.5} />;
    default:
      return <Puzzle className={cls} strokeWidth={1.5} />;
  }
}

export function LauncherPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onNavigate: (route: NavRoute | ParsedAppRoute | `/${string}`) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();

  const externalActive = useMemo(() => {
    const list = props.bootstrap.catalog ?? [];
    return list.filter((p) => p.is_external && p.is_installed && !p.is_removed && p.is_enabled);
  }, [props.bootstrap.catalog]);

  const appTiles = useMemo<LauncherAppTile[]>(() => {
    const tiles: LauncherAppTile[] = [];
    const enabledPlugins = clientPluginCatalog.getEnabledPlugins(props.bootstrap);
    const inTransitCount = props.bootstrap.stock_matrix.in_transit_transfers_count;

    for (const plugin of enabledPlugins) {
      if (plugin.pluginId === 'nexcore.plugin.nexpilot') {
        continue;
      }
      for (const tile of plugin.tiles) {
        let badge: string | undefined;
        let badgeTone: LauncherAppTile['badgeTone'];
        if (tile.badgeKind === 'open_shift') {
          badge = props.bootstrap.open_shift ? t('shiftOpen') : t('launcherReady');
          badgeTone = props.bootstrap.open_shift ? 'success' : 'neutral';
        } else if (tile.badgeKind === 'in_transit' && inTransitCount > 0) {
          badge = tx(`${inTransitCount} تحويل`, `${inTransitCount} in transit`);
          badgeTone = 'info';
        }
        const subScreens =
          plugin.routes.length > 1
            ? plugin.routes
                .filter((r) => !(r.route === 'purchases' && props.user.role_code === 'cashier'))
                .map((r) => (lang === 'en' ? r.labelEn : r.labelAr))
            : undefined;
        tiles.push({
          id: tile.id,
          title:
            plugin.routes.length > 1
              ? lang === 'en'
                ? plugin.titleEn
                : plugin.titleAr
              : t(tile.titleKey),
          brand: plugin.brandName,
          description: t(tile.descriptionKey),
          subScreens,
          logoUrl: tile.logoUrl,
          icon: renderTileIcon(tile.icon),
          badge,
          badgeTone,
          route: tile.route,
        });
      }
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

    const pilotPlugin = enabledPlugins.find((p) => p.pluginId === 'nexcore.plugin.nexpilot');
    if (pilotPlugin) {
      for (const tile of pilotPlugin.tiles) {
        tiles.push({
          id: tile.id,
          title: t(tile.titleKey),
          brand: pilotPlugin.brandName,
          description: t(tile.descriptionKey),
          icon: renderTileIcon(tile.icon),
          route: tile.route,
        });
      }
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
    props.bootstrap,
    props.user.role_code,
    externalActive,
    lang,
    t,
    tx,
  ]);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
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
                {app.subScreens && app.subScreens.length > 0 ? (
                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {app.subScreens.map((sub) => (
                      <span
                        key={sub}
                        className="rounded-[var(--radius-pill)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ink-secondary)]"
                      >
                        {sub}
                      </span>
                    ))}
                  </div>
                ) : null}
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
