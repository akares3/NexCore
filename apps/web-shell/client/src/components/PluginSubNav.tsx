import {
  Boxes,
  Clock,
  FileText,
  Package,
  ShoppingBag,
  Truck,
} from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';
import { clientPluginCatalog } from '../plugins/descriptors';

function renderSubTabIcon(iconName: string): JSX.Element {
  const cls = 'h-3.5 w-3.5';
  switch (iconName) {
    case 'cashier':
      return <ShoppingBag className={cls} strokeWidth={1.6} aria-hidden="true" />;
    case 'orders':
      return <FileText className={cls} strokeWidth={1.6} aria-hidden="true" />;
    case 'shifts':
      return <Clock className={cls} strokeWidth={1.6} aria-hidden="true" />;
    case 'catalog':
      return <Package className={cls} strokeWidth={1.6} aria-hidden="true" />;
    case 'inventory':
      return <Boxes className={cls} strokeWidth={1.6} aria-hidden="true" />;
    case 'purchases':
      return <Truck className={cls} strokeWidth={1.6} aria-hidden="true" />;
    default:
      return <Boxes className={cls} strokeWidth={1.6} aria-hidden="true" />;
  }
}

/**
 * Compact workspace sub-navigation bar displayed automatically inside multi-screen plugins
 * (e.g. NexCash: POS / Invoices / Shifts, NexStock: Items / Stock / Purchases).
 * Preserves all deep-link routes while keeping the Launcher and Sidebar 1-icon-per-plugin.
 */
export function PluginSubNav(props: {
  route: NavRoute;
  bootstrap: BootstrapData;
  user: AuthUser;
  onNavigate: (route: NavRoute) => void;
}): JSX.Element | null {
  const { lang, t, tx } = useI18n();
  const plugin = clientPluginCatalog.getPluginForRoute(props.route);
  if (!plugin || plugin.routes.length <= 1) {
    return null;
  }

  const visibleRoutes = plugin.routes.filter((r) => {
    if (r.route === 'purchases' && props.user.role_code === 'cashier') {
      return false;
    }
    return true;
  });
  if (visibleRoutes.length <= 1) {
    return null;
  }

  const inTransitCount = props.bootstrap.stock_matrix.in_transit_transfers_count;

  const resolveLabel = (r: NavRoute, fallbackAr: string, fallbackEn: string): string => {
    switch (r) {
      case 'pos':
        return t('routePos');
      case 'orders':
        return t('routeOrders');
      case 'shifts':
        return t('routeShifts');
      case 'catalog':
        return t('routeCatalog');
      case 'stock':
        return t('routeStock');
      case 'purchases':
        return t('routePurchases');
      default:
        return lang === 'en' ? fallbackEn : fallbackAr;
    }
  };

  return (
    <div
      data-testid="plugin-subnav"
      data-plugin-id={plugin.pluginId}
      className="no-print mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--outline-subtle)] pb-2.5"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="me-1 rounded-[var(--radius-pill)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-bold text-[var(--ink-secondary)]">
          {plugin.brandName}
        </span>
        {visibleRoutes.map((item) => {
          const active = props.route === item.route;
          return (
            <button
              key={item.route}
              type="button"
              onClick={() => props.onNavigate(item.route)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-[var(--radius-control)] px-3 py-1.5 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)] shadow-[var(--elevation-sm)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {renderSubTabIcon(item.icon)}
              <span>{resolveLabel(item.route, item.labelAr, item.labelEn)}</span>
              {item.badgeKind === 'open_shift' && props.bootstrap.open_shift ? (
                <span
                  className="h-1.5 w-1.5 rounded-full bg-[var(--tone-success-ink)]"
                  title={tx('وردية مفتوحة', 'Shift Open')}
                />
              ) : null}
              {item.badgeKind === 'in_transit' && inTransitCount > 0 ? (
                <span
                  className={`rounded-[var(--radius-pill)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                    active
                      ? 'bg-white/20 text-[var(--ink-on-accent)]'
                      : 'bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]'
                  }`}
                >
                  {inTransitCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
