import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  BarChart3,
  Bot,
  Boxes,
  Building2,
  ChefHat,
  ChevronDown,
  Clock,
  FileText,
  Globe,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  Lock,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  Search,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
  Store,
  Sun,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  buildBreadcrumbs,
  type DensityPreference,
  type EffectiveDensity,
  type EffectiveTheme,
  type ParsedAppRoute,
  type ThemePreference,
} from '@nexcore/ui';
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';
import { isRouteEnabledForBootstrap } from '../lib/uxHelpers';
import { clientPluginCatalog, type ClientNavGroupId } from '../plugins/descriptors';
import { PluginSubNav } from './PluginSubNav';
import { Breadcrumbs, Button } from './UiPrimitives';

interface NavGroup {
  title: string;
  items: Array<{
    key: string;
    route: NavRoute;
    matchRoutes?: readonly NavRoute[];
    recordId?: string;
    label: string;
    icon: ReactNode;
    badge?: string | number;
    hidden?: boolean;
  }>;
}

function renderSidebarIcon(iconName: string): ReactNode {
  const cls = 'h-[18px] w-[18px]';
  switch (iconName) {
    case 'dashboard':
      return <LayoutDashboard className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'cashier':
      return <ShoppingBag className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'orders':
      return <FileText className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'shifts':
      return <Clock className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'utensils':
      return <ChefHat className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'catalog':
      return <Package className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'inventory':
      return <Boxes className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'purchases':
      return <Truck className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'users':
      return <Users className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'ledger':
      return <BarChart3 className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'wallet':
      return <Wallet className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'bar-chart':
      return <SlidersHorizontal className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'bot':
      return <Bot className={cls} strokeWidth={1.5} aria-hidden="true" />;
    case 'activity':
      return <Activity className={cls} strokeWidth={1.5} aria-hidden="true" />;
    default:
      return <Puzzle className={cls} strokeWidth={1.5} aria-hidden="true" />;
  }
}

const RAIL_STORAGE_KEY = 'nexcore.rail_expanded';

function readInitialRailExpanded(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(RAIL_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function AppLayout(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  parsedRoute: ParsedAppRoute;
  recordLabel?: string;
  themePreference: ThemePreference;
  effectiveTheme: EffectiveTheme;
  densityPreference: DensityPreference;
  effectiveDensity: EffectiveDensity;
  onChangeTheme: (pref: ThemePreference) => void;
  onChangeDensity: (pref: DensityPreference) => void;
  onOpenAwesomeBar: () => void;
  onNavigate: (target: NavRoute | ParsedAppRoute | `/${string}`) => void;
  onBranchChange: (branchId: string) => void;
  onLockScreen?: () => void;
  onLogout: () => void;
  children: ReactNode;
}): JSX.Element {
  const { lang, setLang, t, tx } = useI18n();
  const [railExpanded, setRailExpanded] = useState<boolean>(readInitialRailExpanded);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [userMenuOpen, setUserMenuOpen] = useState<boolean>(false);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  const route = props.parsedRoute.route;

  useEffect(() => {
    if (!userMenuOpen || typeof document === 'undefined') return;
    const handleClickOutside = (event: MouseEvent): void => {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const handleEsc = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setUserMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [userMenuOpen]);

  const toggleRailExpanded = (): void => {
    setRailExpanded((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(RAIL_STORAGE_KEY, String(next));
        } catch {
          // ignore storage failure
        }
      }
      return next;
    });
  };

  const enabledPlugins = clientPluginCatalog.getEnabledPlugins(props.bootstrap);
  const externalPlugins = (props.bootstrap.catalog ?? []).filter(
    (c) => c.is_external && c.is_installed && !c.is_removed && c.is_enabled,
  );

  const pendingProposals = props.bootstrap.proposals.filter(
    (p) => p.status === 'pending_approval',
  ).length;
  const inTransitCount = props.bootstrap.stock_matrix.in_transit_transfers_count;

  const routeLabelForNav = (r: NavRoute, fallbackAr: string, fallbackEn: string): string => {
    switch (r) {
      case 'dashboard':
        return t('routeDashboard');
      case 'pos':
        return t('routePos');
      case 'orders':
        return t('routeOrders');
      case 'shifts':
        return t('routeShifts');
      case 'kds':
        return t('routeKds');
      case 'catalog':
        return t('routeCatalog');
      case 'stock':
        return t('routeStock');
      case 'purchases':
        return t('routePurchases');
      case 'customers':
        return t('routeCustomers');
      case 'accounting':
        return t('routeAccounting');
      case 'custody':
        return t('routeCustody');
      case 'reports':
        return t('routeReports');
      case 'pilot':
        return t('routePilot');
      default:
        return lang === 'en' ? fallbackEn : fallbackAr;
    }
  };

  const buildGroupItems = (groupId: ClientNavGroupId): NavGroup['items'] => {
    const out: NavGroup['items'] = [];
    for (const plugin of enabledPlugins) {
      if (plugin.navGroup !== groupId || plugin.routes.length === 0) continue;
      const primaryRoute = plugin.tiles[0]?.route ?? plugin.routes[0]!.route;
      const primaryRouteMeta =
        plugin.routes.find((r) => r.route === primaryRoute) ?? plugin.routes[0]!;
      let badge: string | number | undefined;
      for (const r of plugin.routes) {
        if (r.badgeKind === 'open_shift' && props.bootstrap.open_shift) {
          badge = '●';
          break;
        }
        if (r.badgeKind === 'in_transit' && inTransitCount > 0) {
          badge = inTransitCount;
          break;
        }
        if (r.badgeKind === 'pending_proposals' && pendingProposals > 0) {
          badge = pendingProposals;
          break;
        }
      }
      const label =
        plugin.routes.length > 1
          ? plugin.brandName
          : routeLabelForNav(
              primaryRouteMeta.route,
              primaryRouteMeta.labelAr,
              primaryRouteMeta.labelEn,
            );
      out.push({
        key: plugin.pluginId,
        route: primaryRoute,
        matchRoutes: plugin.routes.map((r) => r.route),
        label,
        icon: renderSidebarIcon(primaryRouteMeta.icon),
        badge,
      });
    }
    return out;
  };

  const homeItems: NavGroup['items'] = [
    {
      key: 'launcher',
      route: 'launcher',
      label: t('routeLauncher'),
      icon: <LayoutGrid className="h-[18px] w-[18px]" strokeWidth={1.5} aria-hidden="true" />,
    },
    ...buildGroupItems('home'),
  ];

  const aiItems = buildGroupItems('ai');
  const groups: NavGroup[] = [
    { title: t('navGroupHome'), items: homeItems },
    { title: t('navGroupSales'), items: buildGroupItems('sales') },
    { title: t('navGroupInventory'), items: buildGroupItems('inventory') },
    { title: t('navGroupFinance'), items: buildGroupItems('finance') },
    ...(externalPlugins.length > 0
      ? [
          {
            title: t('navGroupExtensions'),
            items: externalPlugins.map((ext) => ({
              key: `plugin:${ext.id}`,
              route: 'plugin' as const,
              recordId: ext.id,
              label: lang === 'en' ? ext.brand_name : ext.title_ar,
              icon: <Puzzle className="h-[18px] w-[18px]" strokeWidth={1.5} aria-hidden="true" />,
            })),
          },
        ]
      : []),
    {
      title: t('navGroupSystem'),
      items: [
        {
          key: 'plugins',
          route: 'plugins',
          label: t('routePlugins'),
          icon: <Store className="h-[18px] w-[18px]" strokeWidth={1.5} aria-hidden="true" />,
        },
        ...aiItems,
        {
          key: 'settings',
          route: 'settings',
          label: t('routeSettings'),
          icon: <Settings className="h-[18px] w-[18px]" strokeWidth={1.5} aria-hidden="true" />,
        },
      ],
    },
  ];

  const breadcrumbs = buildBreadcrumbs(props.parsedRoute, props.recordLabel, lang);

  const cycleTheme = (): void => {
    const order: ThemePreference[] = ['system', 'light', 'dark'];
    const next = order[(order.indexOf(props.themePreference) + 1) % order.length] ?? 'system';
    props.onChangeTheme(next);
  };

  const cycleDensity = (): void => {
    const order: DensityPreference[] = ['auto', 'cozy', 'compact'];
    const next = order[(order.indexOf(props.densityPreference) + 1) % order.length] ?? 'auto';
    props.onChangeDensity(next);
  };

  const handleSelectNav = (r: NavRoute, recordId?: string): void => {
    if (recordId) {
      props.onNavigate({ route: r, recordId });
    } else {
      props.onNavigate(r);
    }
    setMobileMenuOpen(false);
  };

  const themeLabel =
    props.themePreference === 'system'
      ? t('themeSystem')
      : props.themePreference === 'dark'
        ? t('themeDark')
        : t('themeLight');

  const densityLabel =
    props.densityPreference === 'auto'
      ? t('densityAuto')
      : props.densityPreference === 'cozy'
        ? t('densityCozy')
        : t('densityCompact');

  const userInitial = (props.user.name.trim()[0] ?? 'N').toUpperCase();

  const renderRailContent = (expanded: boolean, isMobile = false): JSX.Element => (
    <div
      dir="ltr"
      className="flex h-full flex-col bg-[var(--surface-base)] text-[var(--ink-primary)] select-none"
    >
      {/* Top Brand Logo (clicks immediately back to /) */}
      <div
        className={`flex h-12 shrink-0 items-center border-b border-[var(--outline-subtle)] ${
          expanded ? 'justify-between px-3' : 'justify-center px-1.5'
        }`}
      >
        <button
          type="button"
          onClick={() => handleSelectNav('launcher')}
          title={t('routeLauncher')}
          aria-label={t('routeLauncher')}
          className="flex items-center gap-2.5 rounded-[var(--radius-control)] p-1 transition-colors hover:bg-[var(--surface-subtle)]"
        >
          <img
            src="/brand/nc-icon.png"
            alt="NexCore"
            className="h-7 w-7 shrink-0 rounded-[7px] object-cover"
          />
          {expanded ? (
            <div className="min-w-0 text-left">
              <div className="truncate text-xs font-extrabold leading-tight tracking-tight text-[var(--ink-primary)]">
                {t('brandName')}
              </div>
              <div className="truncate text-[10px] font-medium leading-tight text-[var(--ink-muted)]">
                {props.bootstrap.organization.name}
              </div>
            </div>
          ) : null}
        </button>

        {isMobile ? (
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label={t('closeMenu')}
            className="rounded-[var(--radius-control)] p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {/* Navigation Groups (1 icon per enabled plugin, zero horizontal overflow) */}
      <nav
        aria-label={t('navGroupHome')}
        className={`flex-1 space-y-3 overflow-x-hidden overflow-y-auto py-3 ${expanded ? 'px-2.5' : 'px-1.5'}`}
      >
        {groups.map((group) => {
          const visibleItems = group.items.filter((i) => !i.hidden);
          if (visibleItems.length === 0) return null;
          return (
            <div key={group.title} className="space-y-0.5">
              {expanded ? (
                <div className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  {group.title}
                </div>
              ) : (
                <div className="mx-2 my-1.5 h-px bg-[var(--outline-subtle)] first:hidden" />
              )}

              {visibleItems.map((item) => {
                const routeMatches = item.matchRoutes
                  ? item.matchRoutes.includes(route)
                  : route === item.route;
                const active =
                  routeMatches &&
                  (!item.recordId || props.parsedRoute.recordId === item.recordId);

                return (
                  <div key={item.key} className="relative">
                    <button
                      type="button"
                      onClick={() => handleSelectNav(item.route, item.recordId)}
                      aria-current={active ? 'page' : undefined}
                      aria-label={item.label}
                      title={!expanded ? item.label : undefined}
                      className={`relative flex h-9 w-full items-center rounded-[var(--radius-control)] text-xs font-medium transition-colors ${
                        expanded ? 'justify-between gap-2 px-2.5' : 'justify-center px-0'
                      } ${
                        active
                          ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`shrink-0 ${
                            active ? 'text-[var(--ink-on-accent)]' : 'text-[var(--ink-muted)]'
                          }`}
                        >
                          {item.icon}
                        </span>
                        {expanded ? <span className="truncate">{item.label}</span> : null}
                      </span>

                      {expanded && item.badge !== undefined ? (
                        <span
                          className={`shrink-0 rounded-[var(--radius-pill)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                            active
                              ? 'bg-white/20 text-[var(--ink-on-accent)]'
                              : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                          }`}
                        >
                          {item.badge}
                        </span>
                      ) : null}

                      {!expanded && item.badge !== undefined ? (
                        <span
                          className={`absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full ${
                            item.badge === '●'
                              ? 'bg-[var(--tone-success-ink)]'
                              : 'bg-[var(--ink-primary)]'
                          }`}
                        />
                      ) : null}
                    </button>
                  </div>
                );
              })}
            </div>
          );
        })}
      </nav>

      {/* Fixed-Position Bottom Sidebar Toggle (stays in exact same spot collapsed & expanded) */}
      {!isMobile ? (
        <div
          className={`flex shrink-0 items-center border-t border-[var(--outline-subtle)] py-2 ${
            expanded ? 'px-2.5' : 'justify-center px-1.5'
          }`}
        >
          <button
            type="button"
            data-testid="sidebar-toggle-btn"
            onClick={toggleRailExpanded}
            title={expanded ? t('collapseSidebar') : t('expandSidebar')}
            aria-label={expanded ? t('collapseSidebar') : t('expandSidebar')}
            className={`flex h-8 items-center rounded-[var(--radius-control)] text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] ${
              expanded ? 'w-full gap-2 px-2.5' : 'w-8 justify-center'
            }`}
          >
            {expanded ? (
              <>
                <PanelLeftClose className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span className="truncate">{t('collapseSidebar')}</span>
              </>
            ) : (
              <PanelLeftOpen className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            )}
          </button>
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      id="app-shell-root"
      dir="ltr"
      className="flex h-screen overflow-hidden bg-[var(--surface-canvas)] text-[var(--ink-primary)]"
    >
      {/* Fixed Physical LEFT Icon Rail (52px collapsed / 240px expanded — NEVER flips on AR/EN) */}
      <aside
        data-rail-position="left"
        data-rail-width={railExpanded ? '240' : '52'}
        className={`no-print hidden shrink-0 overflow-hidden border-r border-[var(--outline-subtle)] transition-[width] duration-150 lg:block ${
          railExpanded ? 'w-[240px]' : 'w-[52px]'
        }`}
      >
        {renderRailContent(railExpanded, false)}
      </aside>

      {/* Mobile Drawer Sidebar (anchored LEFT) */}
      {mobileMenuOpen ? (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div className="w-[240px] shrink-0 border-r border-[var(--outline-subtle)] shadow-[var(--elevation-xl)]">
            {renderRailContent(true, true)}
          </div>
          <div
            className="flex-1 bg-black/40 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      ) : null}

      {/* Main Content Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Single-Row 48px ERPNext Espresso Top Bar */}
        <header
          dir="ltr"
          className="no-print sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 lg:px-4"
        >
          {/* Left: Mobile Menu Trigger + Compact Breadcrumbs */}
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={t('openMenu')}
              className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] lg:hidden"
            >
              <Menu className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            </button>
            <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className="min-w-0 truncate">
              <Breadcrumbs
                items={breadcrumbs}
                onNavigate={(targetRoute, href) => {
                  props.onNavigate(
                    href && href.startsWith('/') ? (href as `/${string}`) : targetRoute,
                  );
                }}
              />
            </div>
          </div>

          {/* Right: Calm Gray Search + Compact Branch Switcher + User Menu */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={props.onOpenAwesomeBar}
              aria-label={`${t('searchTriggerLabel')} (Ctrl+K)`}
              className="inline-flex h-8 items-center gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-2.5 text-xs font-medium text-[var(--ink-muted)] transition-colors hover:border-[var(--outline-strong)] hover:text-[var(--ink-primary)] sm:min-w-[180px] sm:justify-between"
            >
              <span className="flex items-center gap-1.5">
                <Search className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                <span className="hidden sm:inline">{t('searchPlaceholder')}</span>
              </span>
              <kbd className="hidden rounded border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)] md:inline">
                Ctrl+K
              </kbd>
            </button>

            {/* Compact Branch Switcher */}
            <div className="flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-2">
              <Building2 className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.5} aria-hidden="true" />
              {props.user.role_code === 'owner' || props.user.role_code === 'accountant' ? (
                <select
                  aria-label={t('activeBranch')}
                  value={props.bootstrap.active_branch_id}
                  onChange={(e) => props.onBranchChange(e.target.value)}
                  className="max-w-[140px] bg-transparent text-xs font-semibold text-[var(--ink-primary)] outline-none"
                >
                  {props.bootstrap.branches.map((b) => (
                    <option
                      key={b.id}
                      value={b.id}
                      className="bg-[var(--surface-base)] text-[var(--ink-primary)]"
                    >
                      {b.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="max-w-[140px] truncate text-xs font-semibold text-[var(--ink-primary)]">
                  {props.bootstrap.branches.find((b) => b.id === props.bootstrap.active_branch_id)
                    ?.name ?? props.bootstrap.active_branch_id}
                </span>
              )}
            </div>

            {/* Quick AR / EN Pill */}
            <button
              type="button"
              onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
              aria-label={t('language')}
              title={t('language')}
              className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-2 text-[11px] font-bold text-[var(--ink-secondary)] transition-colors hover:border-[var(--outline-strong)] hover:text-[var(--ink-primary)]"
            >
              <Globe className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              <span>{lang === 'ar' ? 'EN' : 'AR'}</span>
            </button>

            {props.onLockScreen ? (
              <button
                type="button"
                data-testid="instant-lock-btn"
                onClick={props.onLockScreen}
                aria-label={t('lockScreenBtn')}
                title={t('lockScreenBtn')}
                className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-2 text-[11px] font-bold text-[var(--ink-secondary)] transition-colors hover:border-[var(--tone-warning-border)] hover:bg-[var(--tone-warning-bg)] hover:text-[var(--tone-warning-ink)]"
              >
                <Lock className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                <span className="hidden sm:inline">{t('lockScreenBtn')}</span>
              </button>
            ) : null}

            {/* User Profile & Preferences Dropdown */}
            <div ref={userMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setUserMenuOpen((prev) => !prev)}
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-2 text-xs font-semibold text-[var(--ink-primary)] transition-colors hover:bg-[var(--surface-subtle)]"
              >
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--ink-primary)] text-[10px] font-bold text-[var(--ink-on-accent)]">
                  {userInitial}
                </span>
                <span className="hidden max-w-[90px] truncate md:inline">{props.user.name}</span>
                <ChevronDown className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.5} aria-hidden="true" />
              </button>

              {userMenuOpen ? (
                <div
                  role="menu"
                  dir={lang === 'ar' ? 'rtl' : 'ltr'}
                  className="absolute right-0 top-10 z-50 w-60 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-1.5 shadow-[var(--elevation-lg)]"
                >
                  <div className="border-b border-[var(--outline-subtle)] px-2.5 py-2">
                    <div className="truncate text-xs font-bold text-[var(--ink-primary)]">
                      {props.user.name}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                      <span className="truncate">{props.user.role_name}</span>
                      <span
                        className={`rounded-[var(--radius-pill)] border px-1.5 py-0.5 text-[10px] font-semibold ${
                          props.bootstrap.data_mode === 'demo'
                            ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]'
                            : 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]'
                        }`}
                      >
                        {props.bootstrap.data_mode === 'demo' ? t('modeDemo') : t('modeLive')}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-0.5 py-1">
                    {isRouteEnabledForBootstrap(props.bootstrap, 'shifts') ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setUserMenuOpen(false);
                          props.onNavigate('shifts');
                        }}
                        className="flex w-full items-center justify-between rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                      >
                        <span className="flex items-center gap-2">
                          <Clock className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                          <span>{t('routeShifts')}</span>
                        </span>
                        <span
                          className={`text-[11px] font-semibold ${
                            props.bootstrap.open_shift
                              ? 'text-[var(--tone-success-ink)]'
                              : 'text-[var(--ink-muted)]'
                          }`}
                        >
                          {props.bootstrap.open_shift ? t('shiftOpen') : t('shiftClosed')}
                        </span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
                      className="flex w-full items-center justify-between rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                    >
                      <span className="flex items-center gap-2">
                        <Globe className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                        <span>{t('language')}</span>
                      </span>
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {lang === 'ar' ? t('arabic') : t('english')}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={cycleTheme}
                      className="flex w-full items-center justify-between rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                    >
                      <span className="flex items-center gap-2">
                        {props.themePreference === 'system' ? (
                          <Monitor className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                        ) : props.effectiveTheme === 'dark' ? (
                          <Moon className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                        ) : (
                          <Sun className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                        )}
                        <span>{t('theme')}</span>
                      </span>
                      <span className="font-semibold text-[var(--ink-primary)]">{themeLabel}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={cycleDensity}
                      className="flex w-full items-center justify-between rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                    >
                      <span className="flex items-center gap-2">
                        <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                        <span>{t('density')}</span>
                      </span>
                      <span className="font-semibold text-[var(--ink-primary)]">{densityLabel}</span>
                    </button>
                  </div>

                  <div className="border-t border-[var(--outline-subtle)] pt-1">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setUserMenuOpen(false);
                        props.onLogout();
                      }}
                      className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs font-semibold text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
                    >
                      <LogOut className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                      <span>{t('logout')}</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </header>

        {/* Main Workspace Surface (keeps consistent spatial geometry) */}
        <main
          dir={lang === 'ar' ? 'rtl' : 'ltr'}
          className="flex-1 overflow-y-auto p-4 lg:p-5"
        >
          {props.user.role_code === 'owner' &&
          props.bootstrap.license_status &&
          (props.bootstrap.license_status.state === 'in_grace' ||
            props.bootstrap.license_status.state === 'expired' ||
            props.bootstrap.license_status.state === 'invalid' ||
            props.bootstrap.license_status.state === 'machine_mismatch') ? (
            <div
              data-license-banner={props.bootstrap.license_status.state}
              className={`mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-2.5 text-xs ${
                props.bootstrap.license_status.state === 'in_grace'
                  ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]'
                  : 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                <KeyRound className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span>
                  {props.bootstrap.license_status.state === 'in_grace'
                    ? tx(
                        `تنبيه الترخيص: متبقي ${props.bootstrap.license_status.grace_days_remaining ?? 0} يوم من فترة السماح.`,
                        `License notice: ${props.bootstrap.license_status.grace_days_remaining ?? 0} grace days remaining.`,
                      )
                    : tx(
                        'الترخيص التجاري منتهٍ أو غير مطابق: الوحدات التجارية متوقفة مؤقتاً بينما الحسابات والنسخ الاحتياطي متاحة.',
                        'Commercial license inactive: paid modules are locked while accounting and backups stay available.',
                      )}
                </span>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => props.onNavigate('plugins')}
              >
                {tx('تفعيل الترخيص', 'Activate')}
              </Button>
            </div>
          ) : null}
          <PluginSubNav
            route={route}
            bootstrap={props.bootstrap}
            user={props.user}
            onNavigate={(nextRoute) => props.onNavigate(nextRoute)}
          />
          {props.children}
        </main>
      </div>
    </div>
  );
}
