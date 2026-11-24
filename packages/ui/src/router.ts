export type AppRouteId =
  | 'launcher'
  | 'plugins'
  | 'plugin'
  | 'pilot'
  | 'dashboard'
  | 'pos'
  | 'orders'
  | 'shifts'
  | 'kds'
  | 'catalog'
  | 'stock'
  | 'purchases'
  | 'customers'
  | 'accounting'
  | 'settings';

export interface ParsedAppRoute {
  route: AppRouteId;
  recordId?: string;
  tab?: string;
}

export interface BreadcrumbItem {
  label: string;
  route?: AppRouteId;
  href?: string;
  current?: boolean;
}

export const ROUTE_LABELS_AR: Record<AppRouteId, string> = {
  launcher: 'شاشة التطبيقات (Launcher)',
  plugins: 'متجر وكتالوج الإضافات',
  plugin: 'عرض الإضافة',
  pilot: 'مساعد الأعمال (NexPilot)',
  dashboard: 'لوحة التحكم',
  pos: 'نقطة البيع (NexCash)',
  orders: 'الفواتير والمرتجعات',
  shifts: 'الورديات والتقفيل',
  kds: 'شاشة المطبخ (KDS)',
  catalog: 'الأصناف والأسعار',
  stock: 'المخزون والتحويلات',
  purchases: 'المشتريات والموردين',
  customers: 'العملاء (NexCRM)',
  accounting: 'الحسابات (NexBooks)',
  settings: 'الإعدادات والإضافات',
};

const ROUTE_SECTION_LABELS_AR: Record<AppRouteId, string | null> = {
  launcher: null,
  plugins: 'النظام',
  plugin: 'الإضافات',
  pilot: 'النظام',
  dashboard: null,
  pos: 'المبيعات',
  orders: 'المبيعات',
  shifts: 'المبيعات',
  kds: 'المبيعات',
  catalog: 'المخزون والمشتريات',
  stock: 'المخزون والمشتريات',
  purchases: 'المخزون والمشتريات',
  customers: 'العملاء والمالية',
  accounting: 'العملاء والمالية',
  settings: 'النظام',
};

const PILOT_TAB_LABELS_AR: Record<string, string> = {
  copilot: 'مساعد المالك (Copilot)',
  studio: 'استوديو المطور (Creator)',
};

const SETTINGS_TAB_LABELS_AR: Record<string, string> = {
  plugins: 'الإضافات',
  branches: 'الفروع والضرائب',
  users: 'المستخدمين والصلاحيات',
  general: 'الإعدادات العامة',
  sync: 'المزامنة',
  pilot: 'NexPilot',
};

const ACCOUNTING_TAB_LABELS_AR: Record<string, string> = {
  overview: 'ملخص الحسابات',
  gl: 'دفتر الأستاذ العام',
  journal: 'القيود اليومية',
  coa: 'دليل الحسابات',
};

const VALID_ROUTES: ReadonlySet<string> = new Set<AppRouteId>([
  'launcher',
  'plugins',
  'plugin',
  'pilot',
  'dashboard',
  'pos',
  'orders',
  'shifts',
  'kds',
  'catalog',
  'stock',
  'purchases',
  'customers',
  'accounting',
  'settings',
]);

const TAB_ROUTES: ReadonlySet<AppRouteId> = new Set<AppRouteId>([
  'settings',
  'accounting',
  'plugins',
  'pilot',
]);
const RECORD_ROUTES: ReadonlySet<AppRouteId> = new Set<AppRouteId>([
  'orders',
  'purchases',
  'customers',
  'stock',
  'plugin',
]);

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Parses a browser pathname (e.g. '/orders/ord_1' or '/settings/plugins') into a typed route object.
 */
export function parseAppUrl(pathname: string): ParsedAppRoute {
  const withoutHash = pathname.split('#')[0] ?? '';
  const withoutQuery = withoutHash.split('?')[0] ?? '';
  const segments = withoutQuery
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (segments.length === 0) {
    return { route: 'launcher' };
  }

  const head = safeDecode(segments[0] ?? '').toLowerCase();
  if (!VALID_ROUTES.has(head)) {
    return { route: 'launcher' };
  }

  const route = head as AppRouteId;
  const sub = segments[1] ? safeDecode(segments[1]) : undefined;
  if (!sub) {
    return { route };
  }

  if (TAB_ROUTES.has(route)) {
    return { route, tab: sub };
  }
  if (RECORD_ROUTES.has(route)) {
    return { route, recordId: sub };
  }
  return { route };
}

/**
 * Builds a canonical History URL path from a ParsedAppRoute.
 */
export function buildAppUrl(parsed: ParsedAppRoute): string {
  if (parsed.route === 'launcher') {
    return '/';
  }
  if (TAB_ROUTES.has(parsed.route) && parsed.tab) {
    return `/${parsed.route}/${encodeURIComponent(parsed.tab)}`;
  }
  if (RECORD_ROUTES.has(parsed.route) && parsed.recordId) {
    return `/${parsed.route}/${encodeURIComponent(parsed.recordId)}`;
  }
  return `/${parsed.route}`;
}

/**
 * Builds Arabic RTL breadcrumbs for the sticky shell header.
 */
export function buildBreadcrumbs(
  parsed: ParsedAppRoute,
  recordLabel?: string,
): BreadcrumbItem[] {
  const items: BreadcrumbItem[] = [];
  const sectionLabel = ROUTE_SECTION_LABELS_AR[parsed.route];

  if (sectionLabel) {
    items.push({
      label: sectionLabel,
      route: parsed.route,
      href: `/${parsed.route}`,
    });
  }

  const hasDetail = Boolean(parsed.recordId || parsed.tab);
  items.push({
    label: ROUTE_LABELS_AR[parsed.route],
    route: parsed.route,
    href: `/${parsed.route}`,
    current: !hasDetail,
  });

  if (parsed.tab) {
    const tabMap =
      parsed.route === 'settings'
        ? SETTINGS_TAB_LABELS_AR
        : parsed.route === 'pilot'
          ? PILOT_TAB_LABELS_AR
          : ACCOUNTING_TAB_LABELS_AR;
    items.push({
      label: recordLabel ?? tabMap[parsed.tab] ?? parsed.tab,
      current: true,
    });
  } else if (parsed.recordId) {
    items.push({
      label: recordLabel ?? parsed.recordId,
      current: true,
    });
  }

  return items;
}
