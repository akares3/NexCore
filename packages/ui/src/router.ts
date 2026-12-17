import type { LanguageCode } from './i18n.js';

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
  | 'custody'
  | 'reports'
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
  custody: 'العهد والخزائن (NexCustody)',
  reports: 'التقارير (NexReports)',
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
  custody: 'العملاء والمالية',
  reports: 'العملاء والمالية',
  settings: 'النظام',
};

export const PILOT_TAB_LABELS_AR: Record<string, string> = {
  copilot: 'المساعد الذكي',
  proposals: 'المقترحات',
  config: 'الإعدادات',
  studio: 'إنشاء إضافة',
};

const SETTINGS_TAB_LABELS_AR: Record<string, string> = {
  plugins: 'الإضافات',
  branches: 'الفروع والضرائب',
  users: 'المستخدمين والصلاحيات',
  general: 'الإعدادات العامة',
  audit: 'سجل الرقابة',
  sync: 'المزامنة',
  pilot: 'NexPilot',
};

const ACCOUNTING_TAB_LABELS_AR: Record<string, string> = {
  overview: 'ملخص الحسابات',
  gl: 'دفتر الأستاذ العام',
  journal: 'القيود اليومية',
  journals: 'القيود اليومية',
  bills: 'فواتير الموردين',
  assets: 'الأصول الثابتة',
  operations: 'العمليات المتقدمة',
  coa: 'دليل الحسابات',
};

const CUSTODY_TAB_LABELS_AR: Record<string, string> = {
  overview: 'ملخص السيولة',
  wallets: 'الخزائن والعهد',
  spend: 'الصرف والسلف',
  revenues: 'الإيراد اليومي',
  settlement: 'تصفية العهدة',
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
  'custody',
  'reports',
  'settings',
]);

const TAB_ROUTES: ReadonlySet<AppRouteId> = new Set<AppRouteId>([
  'settings',
  'accounting',
  'custody',
  'reports',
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

export const ROUTE_LABELS_EN: Record<AppRouteId, string> = {
  launcher: 'Apps',
  plugins: 'App Store',
  plugin: 'Extension',
  pilot: 'NexPilot',
  dashboard: 'Overview',
  pos: 'POS',
  orders: 'Invoices',
  shifts: 'Shifts',
  kds: 'Kitchen',
  catalog: 'Items',
  stock: 'Stock',
  purchases: 'Purchases',
  customers: 'Customers',
  accounting: 'Accounting',
  custody: 'Custody',
  reports: 'Reports',
  settings: 'Settings',
};

const ROUTE_SECTION_LABELS_EN: Record<AppRouteId, string | null> = {
  launcher: null,
  plugins: 'System',
  plugin: 'Extensions',
  pilot: 'System',
  dashboard: null,
  pos: 'Sales',
  orders: 'Sales',
  shifts: 'Sales',
  kds: 'Sales',
  catalog: 'Inventory',
  stock: 'Inventory',
  purchases: 'Inventory',
  customers: 'CRM & Finance',
  accounting: 'CRM & Finance',
  custody: 'CRM & Finance',
  reports: 'CRM & Finance',
  settings: 'System',
};

export const PILOT_TAB_LABELS_EN: Record<string, string> = {
  copilot: 'AI Assistants',
  proposals: 'Proposals',
  config: 'Config',
  studio: 'Plugin Studio',
};

const SETTINGS_TAB_LABELS_EN: Record<string, string> = {
  plugins: 'Plugins',
  branches: 'Branches',
  staff: 'Team',
  users: 'Team',
  printing: 'Print Templates',
  general: 'General',
  backups: 'Backups',
  audit: 'Audit Log',
  sync: 'Sync',
  pilot: 'NexPilot',
};

const ACCOUNTING_TAB_LABELS_EN: Record<string, string> = {
  overview: 'Overview',
  pnl: 'Profit & Loss',
  expenses: 'Expenses',
  trial: 'Trial Balance',
  gl: 'General Ledger',
  journal: 'Journal Entries',
  journals: 'Journal Entries',
  bills: 'Supplier Bills',
  assets: 'Fixed Assets',
  operations: 'Operations',
  coa: 'Chart of Accounts',
};

const CUSTODY_TAB_LABELS_EN: Record<string, string> = {
  overview: 'Liquidity',
  wallets: 'Safes & Custody',
  spend: 'Spend & Advances',
  revenues: 'Daily Revenue',
  settlement: 'Settlement',
};

export function getRouteLabel(route: AppRouteId, lang: LanguageCode = 'ar'): string {
  return lang === 'en' ? ROUTE_LABELS_EN[route] : ROUTE_LABELS_AR[route];
}

/**
 * Builds breadcrumbs for the sticky shell header (bilingual AR/EN).
 */
export function buildBreadcrumbs(
  parsed: ParsedAppRoute,
  recordLabel?: string,
  lang: LanguageCode = 'ar',
): BreadcrumbItem[] {
  const items: BreadcrumbItem[] = [];
  const sectionLabel =
    lang === 'en' ? ROUTE_SECTION_LABELS_EN[parsed.route] : ROUTE_SECTION_LABELS_AR[parsed.route];

  if (sectionLabel) {
    items.push({
      label: sectionLabel,
      route: parsed.route,
      href: `/${parsed.route}`,
    });
  }

  const hasDetail = Boolean(parsed.recordId || parsed.tab);
  items.push({
    label: getRouteLabel(parsed.route, lang),
    route: parsed.route,
    href: `/${parsed.route}`,
    current: !hasDetail,
  });

  if (parsed.tab) {
    const tabMap =
      lang === 'en'
        ? parsed.route === 'settings'
          ? SETTINGS_TAB_LABELS_EN
          : parsed.route === 'pilot'
            ? PILOT_TAB_LABELS_EN
            : parsed.route === 'custody'
              ? CUSTODY_TAB_LABELS_EN
              : ACCOUNTING_TAB_LABELS_EN
        : parsed.route === 'settings'
          ? SETTINGS_TAB_LABELS_AR
          : parsed.route === 'pilot'
            ? PILOT_TAB_LABELS_AR
            : parsed.route === 'custody'
              ? CUSTODY_TAB_LABELS_AR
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
