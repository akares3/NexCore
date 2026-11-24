import { useState, type ReactNode } from 'react';
import {
  BarChart3,
  Bot,
  Boxes,
  Building2,
  ChefHat,
  Clock,
  FileText,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Package,
  Puzzle,
  Search,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
  Store,
  Sun,
  Truck,
  Users,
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
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';
import { isBootstrapPluginEnabled } from '../lib/uxHelpers';
import { Breadcrumbs } from './UiPrimitives';

interface NavGroup {
  title: string;
  items: Array<{
    key: string;
    route: NavRoute;
    recordId?: string;
    label: string;
    icon: ReactNode;
    badge?: string | number;
    hidden?: boolean;
  }>;
}

const SLOT_ROUTE_TO_NAV: Record<string, NavRoute> = {
  '/pos': 'pos',
  '/shifts': 'shifts',
  '/kds': 'kds',
  '/stock': 'stock',
  '/customers': 'customers',
  '/accounting': 'accounting',
  '/owner': 'dashboard',
  '/pilot': 'pilot',
};

const THEME_LABELS_AR: Record<ThemePreference, string> = {
  system: 'تلقائي',
  light: 'فاتح',
  dark: 'داكن',
};

const DENSITY_LABELS_AR: Record<DensityPreference, string> = {
  auto: 'ذكي',
  cozy: 'لمسي',
  compact: 'مكثّف',
};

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
  onLogout: () => void;
  children: ReactNode;
}): JSX.Element {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const route = props.parsedRoute.route;

  const slotByNavRoute = new Map<
    NavRoute,
    { slot_id: string; route?: string; label_ar: string; brand_name: string }
  >();
  for (const slot of props.bootstrap.ui_slots) {
    if (!slot.route) continue;
    const mapped = SLOT_ROUTE_TO_NAV[slot.route];
    if (mapped && !slotByNavRoute.has(mapped)) {
      slotByNavRoute.set(mapped, slot);
    }
  }

  const posSlot = slotByNavRoute.get('pos');
  const shiftsSlot = slotByNavRoute.get('shifts');
  const kdsSlot = slotByNavRoute.get('kds');
  const stockSlot = slotByNavRoute.get('stock');
  const customersSlot = slotByNavRoute.get('customers');
  const accountingSlot = slotByNavRoute.get('accounting');

  const isCashEnabled = isBootstrapPluginEnabled(props.bootstrap, 'nexcore.plugin.nexcash');
  const isKitchenEnabled = isBootstrapPluginEnabled(props.bootstrap, 'nexcore.plugin.nexkitchen');
  const isStockEnabled = isBootstrapPluginEnabled(props.bootstrap, 'nexcore.plugin.nexstock');
  const isCrmEnabled = isBootstrapPluginEnabled(props.bootstrap, 'nexcore.plugin.nexcrm');
  const isBooksEnabled = isBootstrapPluginEnabled(props.bootstrap, 'nexcore.plugin.nexbooks');
  const isPilotEnabled = isBootstrapPluginEnabled(props.bootstrap, 'nexcore.plugin.nexpilot');

  const externalPlugins = (props.bootstrap.catalog ?? []).filter(
    (c) => c.is_external && c.is_installed && !c.is_removed && c.is_enabled,
  );

  const pendingProposals = props.bootstrap.proposals.filter(
    (p) => p.status === 'pending_approval',
  ).length;
  const inTransitCount = props.bootstrap.stock_matrix.in_transit_transfers_count;

  const groups: NavGroup[] = [
    {
      title: 'الرئيسية',
      items: [
        {
          key: 'launcher',
          route: 'launcher',
          label: 'شاشة التطبيقات (Launcher)',
          icon: <LayoutGrid className="h-4 w-4" aria-hidden="true" />,
        },
        {
          key: 'dashboard',
          route: 'dashboard',
          label: 'لوحة التحكم والبداية',
          icon: <LayoutDashboard className="h-4 w-4" aria-hidden="true" />,
        },
      ],
    },
    {
      title: 'المبيعات والكاشير',
      items: [
        {
          key: posSlot?.slot_id ?? 'pos',
          route: 'pos',
          label: posSlot ? `${posSlot.label_ar} (${posSlot.brand_name})` : 'الكاشير (NexCash)',
          icon: <ShoppingBag className="h-4 w-4" aria-hidden="true" />,
          hidden: !isCashEnabled,
        },
        {
          key: 'orders',
          route: 'orders',
          label: 'الفواتير والمرتجعات',
          icon: <FileText className="h-4 w-4" aria-hidden="true" />,
          hidden: !isCashEnabled,
        },
        {
          key: shiftsSlot?.slot_id ?? 'shifts',
          route: 'shifts',
          label: shiftsSlot ? `${shiftsSlot.label_ar} والتقفيل` : 'الورديات والتقفيل',
          icon: <Clock className="h-4 w-4" aria-hidden="true" />,
          badge: props.bootstrap.open_shift ? 'مفتوحة' : undefined,
          hidden: !isCashEnabled,
        },
        {
          key: kdsSlot?.slot_id ?? 'kds',
          route: 'kds',
          label: kdsSlot ? kdsSlot.label_ar : 'شاشة المطبخ (KDS)',
          icon: <ChefHat className="h-4 w-4" aria-hidden="true" />,
          hidden: !isKitchenEnabled,
        },
      ],
    },
    {
      title: 'المخزون والمشتريات',
      items: [
        {
          key: 'catalog',
          route: 'catalog',
          label: 'المنتجات والتصنيفات',
          icon: <Package className="h-4 w-4" aria-hidden="true" />,
          hidden: !isStockEnabled,
        },
        {
          key: stockSlot?.slot_id ?? 'stock',
          route: 'stock',
          label: stockSlot ? stockSlot.label_ar : 'المخازن والتحويلات',
          icon: <Boxes className="h-4 w-4" aria-hidden="true" />,
          badge: inTransitCount > 0 ? inTransitCount : undefined,
          hidden: !isStockEnabled,
        },
        {
          key: 'purchases',
          route: 'purchases',
          label: 'الموردين والمشتريات',
          icon: <Truck className="h-4 w-4" aria-hidden="true" />,
          hidden: !isStockEnabled,
        },
      ],
    },
    {
      title: 'العملاء والمالية',
      items: [
        {
          key: customersSlot?.slot_id ?? 'customers',
          route: 'customers',
          label: customersSlot ? `${customersSlot.label_ar} (${customersSlot.brand_name})` : 'العملاء والولاء',
          icon: <Users className="h-4 w-4" aria-hidden="true" />,
          hidden: !isCrmEnabled,
        },
        {
          key: accountingSlot?.slot_id ?? 'accounting',
          route: 'accounting',
          label: accountingSlot ? `${accountingSlot.label_ar} (${accountingSlot.brand_name})` : 'المحاسبة والضرائب',
          icon: <BarChart3 className="h-4 w-4" aria-hidden="true" />,
          hidden: !isBooksEnabled,
        },
      ],
    },
    ...(externalPlugins.length > 0
      ? [
          {
            title: 'الإضافات القطاعية',
            items: externalPlugins.map((ext) => ({
              key: `plugin:${ext.id}`,
              route: 'plugin' as const,
              recordId: ext.id,
              label: `${ext.title_ar} (${ext.brand_name})`,
              icon: <Puzzle className="h-4 w-4" aria-hidden="true" />,
            })),
          },
        ]
      : []),
    {
      title: 'الإدارة والنظام',
      items: [
        {
          key: 'plugins',
          route: 'plugins',
          label: 'متجر وكتالوج الإضافات',
          icon: <Store className="h-4 w-4" aria-hidden="true" />,
        },
        {
          key: 'pilot',
          route: 'pilot',
          label: 'مساعد الأعمال (NexPilot)',
          icon: <Bot className="h-4 w-4" aria-hidden="true" />,
          badge: pendingProposals > 0 ? pendingProposals : undefined,
          hidden: !isPilotEnabled,
        },
        {
          key: 'settings',
          route: 'settings',
          label: 'الفروع والفريق والنسخ الاحتياطي',
          icon: <Settings className="h-4 w-4" aria-hidden="true" />,
          badge: pendingProposals > 0 ? pendingProposals : undefined,
        },
      ],
    },
  ];

  const routeTitles: Record<NavRoute, string> = {
    launcher: 'شاشة التطبيقات الرئيسية — NexCore Business OS',
    plugins: 'متجر وكتالوج الإضافات والتوسعات القطاعية',
    pilot: 'مساعد الأعمال الذكي واستوديو المطور — NexPilot',
    plugin: 'تطبيق قطاعي متصل بالدفتر الموحد',
    dashboard: 'لوحة التحكم ومصدر البيانات',
    pos: 'نقطة البيع والكاشير — NexCash',
    orders: 'سجل الفواتير والمرتجعات',
    shifts: 'إدارة الورديات والتقفيل الأعمى',
    kds: 'شاشة المطبخ والبار والطاولات — NexKitchen',
    catalog: 'دليل المنتجات والتصنيفات',
    stock: 'المخازن والتحويلات والجرد — NexStock',
    purchases: 'الموردين وفواتير الشراء',
    customers: 'العملاء ونقاط الولاء — NexCRM',
    accounting: 'المحاسبة والمصروفات والضرائب — NexBooks',
    settings: 'إعدادات الفروع، الفريق، الإضافات والنسخ الاحتياطي',
  };

  const breadcrumbs = buildBreadcrumbs(props.parsedRoute, props.recordLabel);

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

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      <div className="flex items-center justify-between border-b border-[var(--outline-subtle)] px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-card)] bg-[var(--ink-primary)] text-sm font-extrabold text-[var(--ink-on-accent)] shadow-[var(--elevation-sm)]">
            NC
          </div>
          <div>
            <div className="text-sm font-extrabold tracking-tight text-[var(--ink-primary)]">
              NexCore ERP
            </div>
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">
              منظومة NexSolutions
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="إغلاق القائمة"
          className="rounded-[var(--radius-control)] p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] lg:hidden"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="القائمة الرئيسية">
        {groups.map((group) => {
          const visibleItems = group.items.filter((i) => !i.hidden);
          if (visibleItems.length === 0) return null;
          return (
            <div key={group.title}>
              <div className="mb-1.5 px-3 text-[11px] font-semibold text-[var(--ink-muted)]">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {visibleItems.map((item) => {
                  const active =
                    route === item.route &&
                    (!item.recordId || props.parsedRoute.recordId === item.recordId);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => handleSelectNav(item.route, item.recordId)}
                      aria-current={active ? 'page' : undefined}
                      className={`flex min-h-[36px] w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-3 py-1.5 text-right text-sm font-medium transition-colors ${
                        active
                          ? 'bg-[var(--ink-primary)] text-[var(--ink-on-accent)] shadow-[var(--elevation-sm)]'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <span
                          className={
                            active ? 'text-[var(--ink-on-accent)]' : 'text-[var(--ink-muted)]'
                          }
                        >
                          {item.icon}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge !== undefined ? (
                        <span
                          className={`rounded-[var(--radius-pill)] border px-2 py-0.5 text-[10px] font-bold tabular-nums ${
                            active
                              ? 'border-white/25 bg-white/15 text-[var(--ink-on-accent)]'
                              : 'border-[var(--outline-strong)] bg-[var(--surface-base)] text-[var(--ink-secondary)]'
                          }`}
                        >
                          {item.badge}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="border-t border-[var(--outline-subtle)] p-3.5">
        <div className="flex items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2.5 shadow-[var(--elevation-sm)]">
          <div className="min-w-0">
            <div className="truncate text-xs font-bold text-[var(--ink-primary)]">
              {props.user.name}
            </div>
            <div className="truncate text-[11px] text-[var(--ink-muted)]">
              {props.user.role_name}
            </div>
          </div>
          <button
            type="button"
            onClick={props.onLogout}
            title="تسجيل الخروج"
            aria-label="تسجيل الخروج"
            className="flex shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)]"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>خروج</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden w-64 shrink-0 border-l border-[var(--outline-subtle)] lg:block">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileMenuOpen ? (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div className="w-64 shrink-0 border-l border-[var(--outline-subtle)]">{sidebarContent}</div>
          <div
            className="flex-1 bg-black/45 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      ) : null}

      {/* Main Content Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="no-print sticky top-0 z-30 flex min-h-[64px] shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[var(--outline-subtle)] bg-[var(--surface-base)] px-4 py-2 lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="فتح القائمة"
              className="rounded-[var(--radius-control)] border border-[var(--outline-strong)] p-2 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold text-[var(--ink-primary)] lg:text-base">
                {routeTitles[route]}
              </h1>
              <p className="hidden truncate text-xs text-[var(--ink-muted)] sm:block">
                {props.bootstrap.organization.name}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Global Ctrl+K AwesomeBar Trigger */}
            <button
              type="button"
              onClick={props.onOpenAwesomeBar}
              aria-label="فتح شريط البحث والأوامر السريع (Ctrl+K)"
              className="inline-flex min-h-[34px] items-center gap-2 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-1 text-xs font-semibold text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">بحث أو أمر سريع</span>
              <kbd className="hidden rounded border border-[var(--outline-strong)] bg-[var(--surface-base)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)] md:inline">
                Ctrl+K
              </kbd>
            </button>

            {/* Theme Switcher */}
            <button
              type="button"
              onClick={cycleTheme}
              title={`المظهر: ${THEME_LABELS_AR[props.themePreference]}`}
              aria-label={`تبديل المظهر (${THEME_LABELS_AR[props.themePreference]})`}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              {props.themePreference === 'system' ? (
                <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
              ) : props.effectiveTheme === 'dark' ? (
                <Moon className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Sun className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span className="hidden xl:inline">{THEME_LABELS_AR[props.themePreference]}</span>
            </button>

            {/* Density Switcher */}
            <button
              type="button"
              onClick={cycleDensity}
              title={`الكثافة: ${DENSITY_LABELS_AR[props.densityPreference]} (${props.effectiveDensity === 'cozy' ? 'لمسي 44px' : 'مكثّف 32px'})`}
              aria-label={`تبديل الكثافة (${DENSITY_LABELS_AR[props.densityPreference]})`}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden xl:inline">{DENSITY_LABELS_AR[props.densityPreference]}</span>
            </button>

            {/* Data Mode Pill */}
            <span
              className={`hidden items-center gap-1.5 rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-semibold md:inline-flex ${
                props.bootstrap.data_mode === 'demo'
                  ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]'
                  : 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  props.bootstrap.data_mode === 'demo'
                    ? 'bg-[var(--tone-warning-ink)]'
                    : 'bg-[var(--tone-success-ink)]'
                }`}
              />
              {props.bootstrap.data_mode === 'demo' ? 'بيانات تجريبية' : 'بيانات شركتك'}
            </span>

            {/* Shift Indicator (visible only when NexCash is enabled) */}
            {isCashEnabled ? (
              <button
                type="button"
                onClick={() => props.onNavigate('shifts')}
                className={`hidden items-center gap-1.5 rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-semibold sm:inline-flex ${
                  props.bootstrap.open_shift
                    ? 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]'
                    : 'border-[var(--outline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                }`}
              >
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                {props.bootstrap.open_shift ? 'وردية مفتوحة' : 'الوردية مغلقة'}
              </button>
            ) : null}

            {/* Branch Switcher */}
            <div className="flex min-h-[34px] items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1">
              <Building2 className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
              <select
                aria-label="الفرع النشط"
                value={props.bootstrap.active_branch_id}
                onChange={(e) => props.onBranchChange(e.target.value)}
                className="bg-transparent text-xs font-bold text-[var(--ink-primary)] outline-none"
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
            </div>
          </div>
        </header>

        {/* Sticky RTL Breadcrumbs Strip */}
        <div className="no-print sticky top-0 z-20 border-b border-[var(--outline-subtle)] bg-[var(--surface-canvas)]/95 px-4 py-2 backdrop-blur-sm lg:px-6">
          <Breadcrumbs
            items={breadcrumbs}
            onNavigate={(targetRoute, href) => {
              props.onNavigate(href && href.startsWith('/') ? (href as `/${string}`) : targetRoute);
            }}
          />
        </div>

        <main className="flex-1 overflow-y-auto p-4 lg:p-6">{props.children}</main>
      </div>
    </div>
  );
}
