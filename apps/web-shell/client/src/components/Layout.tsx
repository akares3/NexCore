import { useState, type ReactNode } from 'react';
import {
  BarChart3,
  Boxes,
  Building2,
  ChefHat,
  Clock,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Settings,
  ShoppingBag,
  Truck,
  Users,
  X,
} from 'lucide-react';
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';

interface NavGroup {
  title: string;
  items: Array<{
    key: string;
    route: NavRoute;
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
  '/pilot': 'settings',
};

export function AppLayout(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  route: NavRoute;
  onNavigate: (route: NavRoute) => void;
  onBranchChange: (branchId: string) => void;
  onLogout: () => void;
  children: ReactNode;
}): JSX.Element {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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

  const pendingProposals = props.bootstrap.proposals.filter(
    (p) => p.status === 'pending_approval',
  ).length;
  const inTransitCount = props.bootstrap.stock_matrix.in_transit_transfers_count;

  const groups: NavGroup[] = [
    {
      title: 'الرئيسية',
      items: [
        {
          key: 'dashboard',
          route: 'dashboard',
          label: 'لوحة التحكم والبداية',
          icon: <LayoutDashboard className="h-4 w-4" />,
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
          icon: <ShoppingBag className="h-4 w-4" />,
          hidden: !posSlot,
        },
        {
          key: 'orders',
          route: 'orders',
          label: 'الفواتير والمرتجعات',
          icon: <FileText className="h-4 w-4" />,
          hidden: !posSlot,
        },
        {
          key: shiftsSlot?.slot_id ?? 'shifts',
          route: 'shifts',
          label: shiftsSlot ? `${shiftsSlot.label_ar} والتقفيل` : 'الورديات والتقفيل',
          icon: <Clock className="h-4 w-4" />,
          badge: props.bootstrap.open_shift ? 'مفتوحة' : undefined,
          hidden: !shiftsSlot,
        },
        {
          key: kdsSlot?.slot_id ?? 'kds',
          route: 'kds',
          label: kdsSlot ? kdsSlot.label_ar : 'شاشة المطبخ (KDS)',
          icon: <ChefHat className="h-4 w-4" />,
          hidden: !kdsSlot,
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
          icon: <Package className="h-4 w-4" />,
        },
        {
          key: stockSlot?.slot_id ?? 'stock',
          route: 'stock',
          label: stockSlot ? stockSlot.label_ar : 'المخازن والتحويلات',
          icon: <Boxes className="h-4 w-4" />,
          badge: inTransitCount > 0 ? inTransitCount : undefined,
          hidden: !stockSlot,
        },
        {
          key: 'purchases',
          route: 'purchases',
          label: 'الموردين والمشتريات',
          icon: <Truck className="h-4 w-4" />,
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
          icon: <Users className="h-4 w-4" />,
          hidden: !customersSlot,
        },
        {
          key: accountingSlot?.slot_id ?? 'accounting',
          route: 'accounting',
          label: accountingSlot ? `${accountingSlot.label_ar} (${accountingSlot.brand_name})` : 'المحاسبة والضرائب',
          icon: <BarChart3 className="h-4 w-4" />,
          hidden: !accountingSlot,
        },
      ],
    },
    {
      title: 'الإدارة والنظام',
      items: [
        {
          key: 'settings',
          route: 'settings',
          label: 'الفروع والفريق والإضافات',
          icon: <Settings className="h-4 w-4" />,
          badge: pendingProposals > 0 ? pendingProposals : undefined,
        },
      ],
    },
  ];

  const routeTitles: Record<NavRoute, string> = {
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

  const handleSelectNav = (r: NavRoute): void => {
    props.onNavigate(r);
    setMobileMenuOpen(false);
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-slate-900 text-slate-200">
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-sm font-extrabold text-white shadow-sm">
            NC
          </div>
          <div>
            <div className="text-sm font-extrabold tracking-tight text-white">NexCore ERP</div>
            <div className="text-[11px] font-medium text-slate-400">منظومة NexSolutions</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
        {groups.map((group) => {
          const visibleItems = group.items.filter((i) => !i.hidden);
          if (visibleItems.length === 0) return null;
          return (
            <div key={group.title}>
              <div className="mb-1.5 px-3 text-[11px] font-semibold text-slate-500">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {visibleItems.map((item) => {
                  const active = props.route === item.route;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => handleSelectNav(item.route)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-right text-sm font-medium transition-colors ${
                        active
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <span className={active ? 'text-white' : 'text-slate-400'}>
                          {item.icon}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge !== undefined ? (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            active
                              ? 'bg-indigo-500 text-white'
                              : 'bg-slate-800 text-slate-200 border border-slate-700'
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

      <div className="border-t border-slate-800 p-3.5">
        <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-800/70 px-3 py-2.5">
          <div className="min-w-0">
            <div className="truncate text-xs font-bold text-white">{props.user.name}</div>
            <div className="truncate text-[11px] text-slate-400">{props.user.role_name}</div>
          </div>
          <button
            type="button"
            onClick={props.onLogout}
            title="تسجيل الخروج"
            className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-rose-500/40 hover:bg-rose-950/50 hover:text-rose-200"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>خروج</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden w-64 shrink-0 border-l border-slate-800 lg:block">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileMenuOpen ? (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div className="w-64 shrink-0">{sidebarContent}</div>
          <div
            className="flex-1 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      ) : null}

      {/* Main Content Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="no-print flex h-16 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="فتح القائمة"
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold text-slate-900 lg:text-base">
                {routeTitles[props.route]}
              </h1>
              <p className="hidden truncate text-xs text-slate-500 sm:block">
                {props.bootstrap.organization.name}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Data Mode Pill */}
            <span
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold md:inline-flex ${
                props.bootstrap.data_mode === 'demo'
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  props.bootstrap.data_mode === 'demo' ? 'bg-amber-500' : 'bg-emerald-500'
                }`}
              />
              {props.bootstrap.data_mode === 'demo' ? 'بيانات تجريبية' : 'بيانات شركتك'}
            </span>

            {/* Shift Indicator */}
            <button
              type="button"
              onClick={() => props.onNavigate('shifts')}
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold sm:inline-flex ${
                props.bootstrap.open_shift
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-slate-100 text-slate-600'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              {props.bootstrap.open_shift ? 'وردية مفتوحة' : 'الوردية مغلقة'}
            </button>

            {/* Branch Switcher */}
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <Building2 className="h-4 w-4 text-slate-500" />
              <select
                aria-label="الفرع النشط"
                value={props.bootstrap.active_branch_id}
                onChange={(e) => props.onBranchChange(e.target.value)}
                className="bg-transparent text-xs font-bold text-slate-800 outline-none"
              >
                {props.bootstrap.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 lg:p-6">{props.children}</main>
      </div>
    </div>
  );
}
