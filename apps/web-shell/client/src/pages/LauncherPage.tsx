import { useMemo } from 'react';
import {
  BarChart3,
  Bot,
  Boxes,
  ChefHat,
  Clock,
  Hammer,
  Package,
  Puzzle,
  Settings,
  ShoppingBag,
  Sparkles,
  Store,
  Truck,
  Users,
} from 'lucide-react';
import { Badge, Button, Card, PageHeader } from '../components/UiPrimitives';
import type { AuthUser, BootstrapData, NavRoute } from '../lib/types';
import type { ParsedAppRoute } from '@nexcore/ui';

interface LauncherAppTile {
  id: string;
  title: string;
  brand: string;
  description: string;
  icon: JSX.Element;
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
  const isCashEnabled = useMemo(
    () => props.bootstrap.plugins.some((p) => p.manifest.id === 'nexcore.plugin.nexcash' && p.is_enabled),
    [props.bootstrap.plugins],
  );
  const isStockEnabled = useMemo(
    () => props.bootstrap.plugins.some((p) => p.manifest.id === 'nexcore.plugin.nexstock' && p.is_enabled),
    [props.bootstrap.plugins],
  );
  const isCrmEnabled = useMemo(
    () => props.bootstrap.plugins.some((p) => p.manifest.id === 'nexcore.plugin.nexcrm' && p.is_enabled),
    [props.bootstrap.plugins],
  );
  const isBooksEnabled = useMemo(
    () => props.bootstrap.plugins.some((p) => p.manifest.id === 'nexcore.plugin.nexbooks' && p.is_enabled),
    [props.bootstrap.plugins],
  );
  const isKitchenEnabled = useMemo(
    () => props.bootstrap.plugins.some((p) => p.manifest.id === 'nexcore.plugin.nexkitchen' && p.is_enabled),
    [props.bootstrap.plugins],
  );
  const isPilotEnabled = useMemo(
    () => props.bootstrap.plugins.some((p) => p.manifest.id === 'nexcore.plugin.nexpilot' && p.is_enabled),
    [props.bootstrap.plugins],
  );

  const externalActive = useMemo(() => {
    const list = props.bootstrap.catalog ?? [];
    return list.filter((p) => p.is_external && p.is_installed && p.is_enabled);
  }, [props.bootstrap.catalog]);

  const appTiles = useMemo<LauncherAppTile[]>(() => {
    const tiles: LauncherAppTile[] = [];

    // NexCash POS
    if (isCashEnabled) {
      tiles.push({
        id: 'nexcash-pos',
        title: 'نقطة البيع والكاشير',
        brand: 'NexCash',
        description: 'إصدار الفواتير السريعة، المدفوعات المجزأة، وإدارة الصالة والدليفري',
        icon: <ShoppingBag className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />,
        badge: props.bootstrap.open_shift ? 'وردية مفتوحة' : 'جاهز للفتح',
        badgeTone: props.bootstrap.open_shift ? 'success' : 'neutral',
        route: 'pos',
      });
      tiles.push({
        id: 'nexcash-shifts',
        title: 'الورديات والإقفال الأعمى',
        brand: 'NexCash Shifts',
        description: 'بدء الورديات، تسجيل المصروفات، والتقفيل الأعمى المحمي من التلاعب',
        icon: <Clock className="h-6 w-6 text-teal-600 dark:text-teal-400" />,
        route: 'shifts',
      });
    }

    // NexKitchen KDS
    if (isKitchenEnabled) {
      tiles.push({
        id: 'nexkitchen-kds',
        title: 'شاشة المطبخ والتحضير',
        brand: 'NexKitchen KDS',
        description: 'متابعة بونات المطبخ الحية وإشعار الصالة عند انتهاء التحضير',
        icon: <ChefHat className="h-6 w-6 text-amber-600 dark:text-amber-400" />,
        route: 'kds',
      });
    }

    // NexStock
    if (isStockEnabled) {
      tiles.push({
        id: 'nexstock-items',
        title: 'الأصناف والتصنيفات',
        brand: 'NexStock',
        description: 'دليل المنتجات، الباركود، الأسعار ومراقبة الحدود الدنيا للنواقص',
        icon: <Package className="h-6 w-6 text-indigo-600 dark:text-indigo-400" />,
        route: 'catalog',
      });
      tiles.push({
        id: 'nexstock-warehouses',
        title: 'المخازن والتحويلات',
        brand: 'NexStock',
        description: 'أرصدة الفروع، تحويلات البضائع بخطوتين، وتسويات الجرد الدوري',
        icon: <Boxes className="h-6 w-6 text-blue-600 dark:text-blue-400" />,
        badge: props.bootstrap.stock_matrix.in_transit_transfers_count > 0 ? `${props.bootstrap.stock_matrix.in_transit_transfers_count} في الطريق` : undefined,
        badgeTone: 'info',
        route: 'stock',
      });
      tiles.push({
        id: 'nexstock-purchases',
        title: 'المشتريات والموردين',
        brand: 'NexStock Purchases',
        description: 'فواتير التوريد، تسويات الذمم، وحساب ضريبة المدخلات تلقائياً',
        icon: <Truck className="h-6 w-6 text-violet-600 dark:text-violet-400" />,
        route: 'purchases',
      });
    }

    // NexCRM
    if (isCrmEnabled) {
      tiles.push({
        id: 'nexcrm-customers',
        title: 'إدارة العملاء والولاء',
        brand: 'NexCRM',
        description: 'سجل العملاء، فلاتر VIP الذكية، خط زمني للمشتريات، وحسابات الآجل',
        icon: <Users className="h-6 w-6 text-rose-600 dark:text-rose-400" />,
        route: 'customers',
      });
    }

    // NexBooks
    if (isBooksEnabled) {
      tiles.push({
        id: 'nexbooks-accounting',
        title: 'المحاسبة ودفتر الأستاذ',
        brand: 'NexBooks',
        description: 'شجرة الـ 35 حساباً، قيود اليومية المتوازنة، وميزان المراجعة بالقرش',
        icon: <BarChart3 className="h-6 w-6 text-cyan-600 dark:text-cyan-400" />,
        route: 'accounting',
      });
    }

    // External Active Plugins
    for (const ext of externalActive) {
      tiles.push({
        id: ext.id,
        title: ext.title_ar,
        brand: ext.brand_name,
        description: ext.description_ar,
        icon: ext.vertical === 'manufacturing' ? (
          <Hammer className="h-6 w-6 text-amber-600 dark:text-amber-400" />
        ) : (
          <Puzzle className="h-6 w-6 text-purple-600 dark:text-purple-400" />
        ),
        badge: 'إضافة خارجية',
        badgeTone: 'info',
        route: { route: 'plugin', recordId: ext.id },
      });
    }

    if (isPilotEnabled) {
      tiles.push({
        id: 'core-nexpilot',
        title: 'مساعد الأعمال والاستوديو',
        brand: 'NexPilot',
        description: 'ربط وكلاء الذكاء الاصطناعي المحليين وبناء إضافات جديدة بضغطة واحدة',
        icon: <Bot className="h-6 w-6 text-indigo-600 dark:text-indigo-400" />,
        badge: 'ذكاء اصطناعي',
        badgeTone: 'info',
        route: 'pilot',
      });
    }

    // System Settings
    tiles.push({
      id: 'core-settings',
      title: 'الإعدادات والنظام',
      brand: 'NexCore OS',
      description: 'إدارة الفروع، صلاحيات الفريق، والنسخ الاحتياطي المشفر AES-256',
      icon: <Settings className="h-6 w-6 text-slate-600 dark:text-slate-400" />,
      route: 'settings',
    });

    return tiles;
  }, [
    isCashEnabled,
    isKitchenEnabled,
    isPilotEnabled,
    isStockEnabled,
    isCrmEnabled,
    isBooksEnabled,
    externalActive,
    props.bootstrap.open_shift,
    props.bootstrap.stock_matrix.in_transit_transfers_count,
  ]);

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      {/* OS Header & Hero Banner */}
      <PageHeader
        title={`شاشة التطبيقات — ${props.bootstrap.organization.name}`}
        subtitle={`مرحباً بك، ${props.user.name} (${props.user.role_name}). نظام تشغيل الأعمال المعياري NexCore OS.`}
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void props.onRefresh();
              }}
            >
              تحديث
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => props.onNavigate('plugins')}
              className="flex items-center gap-1.5 bg-gradient-to-l from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white shadow-sm"
            >
              <Store className="h-4 w-4" />
              <span>متجر وكتالوج الإضافات</span>
            </Button>
          </div>
        }
      />

      {/* Prominent Store Banner Card */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => props.onNavigate('plugins')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            props.onNavigate('plugins');
          }
        }}
        className="group relative overflow-hidden rounded-2xl bg-gradient-to-r from-indigo-900 via-purple-900 to-slate-900 p-6 text-white shadow-md cursor-pointer transition hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-indigo-400"
      >
        <div className="relative z-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/30 px-2.5 py-0.5 text-xs font-semibold text-indigo-200 backdrop-blur-sm border border-indigo-400/20">
                <Sparkles className="h-3 w-3" />
                كتالوج NexCore الشامل
              </span>
              <span className="text-xs text-indigo-300">محمي بـ Developer PIN</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight">
              متجر وتوسعات نظام التشغيل NexCore
            </h2>
            <p className="text-sm text-indigo-200/90 leading-relaxed">
              تصفح الإضافات القطاعية الجاهزة والقادمة (العهد النقدية، المقاولات، ورش الأثاث) أو قم بتوليد وتركيب إضافات مخصصة عبر استوديو المطور.
            </p>
          </div>
          <Button
            variant="secondary"
            className="shrink-0 bg-white/10 hover:bg-white/20 text-white border-white/20 backdrop-blur-sm"
            onClick={(e) => {
              e.stopPropagation();
              props.onNavigate('plugins');
            }}
          >
            فتح المتجر الآن
          </Button>
        </div>
      </div>

      {/* Applications Grid */}
      <div>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">
            التطبيقات والوحدات المفعّلة ({appTiles.length})
          </h3>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            تختفي الوحدات المعطلة تلقائياً للحفاظ على تركيز الفريق
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {appTiles.map((app) => (
            <Card
              key={app.id}
              onClick={() => props.onNavigate(app.route)}
              className="group cursor-pointer transition-all hover:scale-[1.02] hover:shadow-md p-5 flex flex-col justify-between border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900"
            >
              <div>
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 group-hover:bg-indigo-50 dark:group-hover:bg-indigo-950/40 transition">
                    {app.icon}
                  </div>
                  {app.badge ? (
                    <Badge tone={app.badgeTone ?? 'neutral'}>{app.badge}</Badge>
                  ) : null}
                </div>

                <div className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 mb-1">
                  {app.brand}
                </div>
                <h4 className="text-base font-bold text-slate-900 dark:text-slate-100 mb-1.5 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition">
                  {app.title}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed line-clamp-2">
                  {app.description}
                </p>
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between text-xs text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-400">
                <span>فتح التطبيق</span>
                <span className="text-base font-bold">←</span>
              </div>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
