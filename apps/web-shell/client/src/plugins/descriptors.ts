import type { BootstrapData, NavRoute } from '../lib/types.js';
import { isBootstrapPluginEnabled } from '../lib/uxHelpers.js';

export interface ClientPluginShortcut {
  id: string;
  labelAr: string;
  labelEn: string;
  keywords: string[];
  route: NavRoute;
  quickAction?: 'new_purchase' | 'new_customer' | 'new_journal';
  roles?: readonly string[];
}

export interface ClientPluginRouteMeta {
  route: NavRoute;
  labelAr: string;
  labelEn: string;
}

export interface ClientPluginMetadata {
  pluginId: string;
  brandName: string;
  titleAr: string;
  titleEn: string;
  icon: string;
  logoUrl?: string;
  availability: 'builtin' | 'coming_soon' | 'external';
  routes: readonly ClientPluginRouteMeta[];
  shortcuts: readonly ClientPluginShortcut[];
}

export const OFFICIAL_CLIENT_PLUGIN_METADATA: readonly ClientPluginMetadata[] = [
  {
    pluginId: 'nexcore.plugin.nexcash',
    brandName: 'NexCash',
    titleAr: 'الكاشير ونقطة البيع',
    titleEn: 'NexCash POS',
    icon: 'cashier',
    logoUrl: '/brand/nc-icon.png',
    availability: 'builtin',
    routes: [
      { route: 'pos', labelAr: 'الكاشير', labelEn: 'POS' },
      { route: 'orders', labelAr: 'الفواتير', labelEn: 'Orders' },
      { route: 'shifts', labelAr: 'الورديات', labelEn: 'Shifts' },
    ],
    shortcuts: [
      { id: 'nexcash.open_pos', labelAr: 'فتح الكاشير', labelEn: 'Open POS', keywords: ['pos', 'كاشير', 'بيع'], route: 'pos' },
      { id: 'nexcash.orders', labelAr: 'سجل الفواتير', labelEn: 'Orders', keywords: ['orders', 'فواتير'], route: 'orders' },
      { id: 'nexcash.shifts', labelAr: 'الورديات والتقفيل', labelEn: 'Shifts', keywords: ['shifts', 'وردية'], route: 'shifts' },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexkitchen',
    brandName: 'NexKitchen',
    titleAr: 'المطبخ والبار',
    titleEn: 'NexKitchen',
    icon: 'utensils',
    availability: 'builtin',
    routes: [{ route: 'kds', labelAr: 'المطبخ', labelEn: 'KDS' }],
    shortcuts: [
      { id: 'nexkitchen.kds', labelAr: 'شاشة المطبخ', labelEn: 'Kitchen Display', keywords: ['kds', 'مطبخ'], route: 'kds' },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexstock',
    brandName: 'NexStock',
    titleAr: 'المخازن والفروع',
    titleEn: 'NexStock',
    icon: 'inventory',
    availability: 'builtin',
    routes: [
      { route: 'catalog', labelAr: 'الأصناف', labelEn: 'Catalog' },
      { route: 'stock', labelAr: 'المخازن', labelEn: 'Stock' },
      { route: 'purchases', labelAr: 'المشتريات', labelEn: 'Purchases' },
    ],
    shortcuts: [
      { id: 'nexstock.matrix', labelAr: 'أرصدة المخازن', labelEn: 'Stock Matrix', keywords: ['stock', 'مخزون'], route: 'stock' },
      {
        id: 'nexstock.new_purchase',
        labelAr: 'فاتورة مشتريات',
        labelEn: 'New Purchase',
        keywords: ['purchase', 'مشتريات'],
        route: 'purchases',
        quickAction: 'new_purchase',
        roles: ['owner', 'manager', 'accountant'],
      },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexcrm',
    brandName: 'NexCRM',
    titleAr: 'العملاء والولاء',
    titleEn: 'NexCRM',
    icon: 'users',
    availability: 'builtin',
    routes: [{ route: 'customers', labelAr: 'العملاء', labelEn: 'Customers' }],
    shortcuts: [
      {
        id: 'nexcrm.new_customer',
        labelAr: 'عميل جديد',
        labelEn: 'New Customer',
        keywords: ['customer', 'عميل', 'crm'],
        route: 'customers',
        quickAction: 'new_customer',
      },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexbooks',
    brandName: 'NexBooks',
    titleAr: 'المحاسبة والضرائب',
    titleEn: 'NexBooks',
    icon: 'ledger',
    availability: 'builtin',
    routes: [{ route: 'accounting', labelAr: 'المحاسبة', labelEn: 'Accounting' }],
    shortcuts: [
      {
        id: 'nexbooks.accounting',
        labelAr: 'التقارير المالية',
        labelEn: 'Financial Reports',
        keywords: ['accounting', 'حسابات', 'ضريبة'],
        route: 'accounting',
        roles: ['owner', 'manager', 'accountant'],
      },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexreports',
    brandName: 'NexReports',
    titleAr: 'مركز التقارير الديناميكية',
    titleEn: 'NexReports',
    icon: 'bar-chart',
    availability: 'builtin',
    routes: [{ route: 'reports', labelAr: 'التقارير', labelEn: 'Reports' }],
    shortcuts: [
      {
        id: 'nexreports.hub',
        labelAr: 'مركز التقارير',
        labelEn: 'NexReports Hub',
        keywords: ['reports', 'تقارير', 'ميزانية', 'ربحية', 'أعمار', 'جرد'],
        route: 'reports',
        roles: ['owner', 'manager', 'accountant'],
      },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexpulse',
    brandName: 'NexPulse',
    titleAr: 'لوحة المالك',
    titleEn: 'NexPulse',
    icon: 'activity',
    availability: 'builtin',
    routes: [{ route: 'dashboard', labelAr: 'لوحة المالك', labelEn: 'Owner Pulse' }],
    shortcuts: [
      { id: 'nexpulse.dashboard', labelAr: 'لوحة المالك', labelEn: 'Owner Pulse', keywords: ['pulse', 'مالك', 'لوحة'], route: 'dashboard' },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexpilot',
    brandName: 'NexPilot',
    titleAr: 'المساعد الذكي',
    titleEn: 'NexPilot',
    icon: 'bot',
    availability: 'builtin',
    routes: [{ route: 'pilot', labelAr: 'المساعد الذكي', labelEn: 'NexPilot' }],
    shortcuts: [
      { id: 'nexpilot.open', labelAr: 'مساعد المالك', labelEn: 'NexPilot AI', keywords: ['pilot', 'ai', 'مساعد'], route: 'pilot' },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexcustody',
    brandName: 'NexCustody',
    titleAr: 'العهد والخزائن',
    titleEn: 'NexCustody',
    icon: 'wallet',
    availability: 'coming_soon',
    routes: [],
    shortcuts: [],
  },
  {
    pluginId: 'nexcore.plugin.nexcontracting',
    brandName: 'NexContracting',
    titleAr: 'المقاولات والمشاريع',
    titleEn: 'NexContracting',
    icon: 'building',
    availability: 'coming_soon',
    routes: [],
    shortcuts: [],
  },
  {
    pluginId: 'nexcore.plugin.nexfurniture',
    brandName: 'NexFurniture',
    titleAr: 'الموبيليا والتصنيع',
    titleEn: 'NexFurniture',
    icon: 'layers',
    availability: 'coming_soon',
    routes: [],
    shortcuts: [],
  },
];

export class ClientPluginCatalog {
  private readonly descriptors = new Map<string, ClientPluginMetadata>();
  private readonly routeOwner = new Map<NavRoute, string>();

  public constructor(initial: readonly ClientPluginMetadata[] = OFFICIAL_CLIENT_PLUGIN_METADATA) {
    for (const desc of initial) {
      this.register(desc);
    }
  }

  public register(desc: ClientPluginMetadata): void {
    this.descriptors.set(desc.pluginId, desc);
    for (const r of desc.routes) {
      this.routeOwner.set(r.route, desc.pluginId);
    }
  }

  public listAll(): ClientPluginMetadata[] {
    return Array.from(this.descriptors.values());
  }

  public getRouteOwnerPluginId(route: NavRoute): string | null {
    return this.routeOwner.get(route) ?? null;
  }

  public getEnabledPlugins(bootstrap: BootstrapData): ClientPluginMetadata[] {
    return this.listAll().filter(
      (desc) =>
        desc.availability === 'builtin' && isBootstrapPluginEnabled(bootstrap, desc.pluginId),
    );
  }

  public getEnabledShortcuts(bootstrap: BootstrapData, roleCode: string): ClientPluginShortcut[] {
    const out: ClientPluginShortcut[] = [];
    for (const plugin of this.getEnabledPlugins(bootstrap)) {
      for (const shortcut of plugin.shortcuts) {
        if (shortcut.roles && !shortcut.roles.includes(roleCode)) {
          continue;
        }
        out.push(shortcut);
      }
    }
    return out;
  }
}

export const clientPluginCatalog = new ClientPluginCatalog(OFFICIAL_CLIENT_PLUGIN_METADATA);
