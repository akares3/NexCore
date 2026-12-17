import type { TranslationKey } from '@nexcore/ui';
import type { BootstrapData, NavRoute, PluginUiSlotKind } from '../lib/types.js';
import { isBootstrapPluginEnabled } from '../lib/uxHelpers.js';

export type ClientNavGroupId = 'home' | 'sales' | 'inventory' | 'finance' | 'ai';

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
  icon: string;
  badgeKind?: 'open_shift' | 'in_transit' | 'pending_proposals';
}

export interface ClientPluginTileMeta {
  id: string;
  route: NavRoute;
  titleKey: TranslationKey;
  descriptionKey: TranslationKey;
  icon: string;
  logoUrl?: string;
  badgeKind?: 'open_shift' | 'in_transit';
}

export interface ClientPluginSlotMeta {
  slotId: string;
  kind: PluginUiSlotKind;
  labelAr: string;
  labelEn: string;
  order: number;
}

export interface ClientPluginMetadata {
  pluginId: string;
  brandName: string;
  titleAr: string;
  titleEn: string;
  icon: string;
  logoUrl?: string;
  navGroup: ClientNavGroupId;
  availability: 'builtin' | 'coming_soon' | 'external';
  routes: readonly ClientPluginRouteMeta[];
  tiles: readonly ClientPluginTileMeta[];
  uiSlots: readonly ClientPluginSlotMeta[];
  shortcuts: readonly ClientPluginShortcut[];
}

export const OFFICIAL_CLIENT_PLUGIN_METADATA: readonly ClientPluginMetadata[] = [
  {
    pluginId: 'nexcore.plugin.nexpulse',
    brandName: 'NexPulse',
    titleAr: 'لوحة المالك',
    titleEn: 'NexPulse',
    icon: 'activity',
    navGroup: 'home',
    availability: 'builtin',
    routes: [
      {
        route: 'dashboard',
        labelAr: 'نظرة عامة',
        labelEn: 'Overview',
        icon: 'dashboard',
      },
    ],
    tiles: [
      {
        id: 'nexpulse-dashboard',
        route: 'dashboard',
        titleKey: 'routeDashboard',
        descriptionKey: 'launcherDescPulse',
        icon: 'activity',
      },
    ],
    uiSlots: [
      {
        slotId: 'nexpulse.cloud_sync.status',
        kind: 'settings_panel',
        labelAr: 'حالة المزامنة السحابية',
        labelEn: 'Cloud Sync Status',
        order: 10,
      },
    ],
    shortcuts: [
      {
        id: 'nexpulse.dashboard',
        labelAr: 'لوحة المالك',
        labelEn: 'Owner Pulse',
        keywords: ['pulse', 'مالك', 'لوحة'],
        route: 'dashboard',
      },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexcash',
    brandName: 'NexCash',
    titleAr: 'الكاشير ونقطة البيع',
    titleEn: 'NexCash POS',
    icon: 'cashier',
    logoUrl: '/brand/nc-icon.png',
    navGroup: 'sales',
    availability: 'builtin',
    routes: [
      { route: 'pos', labelAr: 'الكاشير', labelEn: 'POS', icon: 'cashier' },
      { route: 'orders', labelAr: 'الفواتير', labelEn: 'Invoices', icon: 'orders' },
      {
        route: 'shifts',
        labelAr: 'الورديات',
        labelEn: 'Shifts',
        icon: 'shifts',
        badgeKind: 'open_shift',
      },
    ],
    tiles: [
      {
        id: 'nexcash-pos',
        route: 'pos',
        titleKey: 'routePos',
        descriptionKey: 'launcherDescPos',
        icon: 'cashier',
        logoUrl: '/brand/nc-icon.png',
        badgeKind: 'open_shift',
      },
    ],
    uiSlots: [],
    shortcuts: [
      {
        id: 'nexcash.open_pos',
        labelAr: 'فتح الكاشير',
        labelEn: 'Open POS',
        keywords: ['pos', 'كاشير', 'بيع'],
        route: 'pos',
      },
      {
        id: 'nexcash.orders',
        labelAr: 'سجل الفواتير',
        labelEn: 'Orders',
        keywords: ['orders', 'فواتير'],
        route: 'orders',
      },
      {
        id: 'nexcash.shifts',
        labelAr: 'الورديات والتقفيل',
        labelEn: 'Shifts',
        keywords: ['shifts', 'وردية'],
        route: 'shifts',
      },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexkitchen',
    brandName: 'NexKitchen',
    titleAr: 'المطبخ والبار',
    titleEn: 'NexKitchen',
    icon: 'utensils',
    navGroup: 'sales',
    availability: 'builtin',
    routes: [{ route: 'kds', labelAr: 'المطبخ', labelEn: 'Kitchen', icon: 'utensils' }],
    tiles: [
      {
        id: 'nexkitchen-kds',
        route: 'kds',
        titleKey: 'routeKds',
        descriptionKey: 'launcherDescKds',
        icon: 'utensils',
      },
    ],
    uiSlots: [],
    shortcuts: [
      {
        id: 'nexkitchen.kds',
        labelAr: 'شاشة المطبخ',
        labelEn: 'Kitchen Display',
        keywords: ['kds', 'مطبخ'],
        route: 'kds',
      },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexstock',
    brandName: 'NexStock',
    titleAr: 'المخازن والفروع',
    titleEn: 'NexStock',
    icon: 'inventory',
    navGroup: 'inventory',
    availability: 'builtin',
    routes: [
      { route: 'catalog', labelAr: 'الأصناف', labelEn: 'Items', icon: 'catalog' },
      {
        route: 'stock',
        labelAr: 'المخازن',
        labelEn: 'Stock',
        icon: 'inventory',
        badgeKind: 'in_transit',
      },
      { route: 'purchases', labelAr: 'المشتريات', labelEn: 'Purchases', icon: 'purchases' },
    ],
    tiles: [
      {
        id: 'nexstock-warehouses',
        route: 'stock',
        titleKey: 'routeStock',
        descriptionKey: 'launcherDescStock',
        icon: 'inventory',
        badgeKind: 'in_transit',
      },
    ],
    uiSlots: [
      {
        slotId: 'nexstock.lowstock.widget',
        kind: 'dashboard_widget',
        labelAr: 'تنبيهات نواقص المخزون',
        labelEn: 'Low Stock Alerts',
        order: 20,
      },
    ],
    shortcuts: [
      {
        id: 'nexstock.matrix',
        labelAr: 'أرصدة المخازن',
        labelEn: 'Stock Matrix',
        keywords: ['stock', 'مخزون'],
        route: 'stock',
      },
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
    navGroup: 'finance',
    availability: 'builtin',
    routes: [{ route: 'customers', labelAr: 'العملاء', labelEn: 'Customers', icon: 'users' }],
    tiles: [
      {
        id: 'nexcrm-customers',
        route: 'customers',
        titleKey: 'routeCustomers',
        descriptionKey: 'launcherDescCustomers',
        icon: 'users',
      },
    ],
    uiSlots: [
      {
        slotId: 'nexcrm.pos.quick_customer',
        kind: 'pos_toolbar',
        labelAr: 'اختيار عميل',
        labelEn: 'Customer Lookup',
        order: 10,
      },
    ],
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
    navGroup: 'finance',
    availability: 'builtin',
    routes: [{ route: 'accounting', labelAr: 'الحسابات', labelEn: 'Accounting', icon: 'ledger' }],
    tiles: [
      {
        id: 'nexbooks-accounting',
        route: 'accounting',
        titleKey: 'routeAccounting',
        descriptionKey: 'launcherDescAccounting',
        icon: 'ledger',
      },
    ],
    uiSlots: [],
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
    navGroup: 'finance',
    availability: 'builtin',
    routes: [{ route: 'reports', labelAr: 'التقارير', labelEn: 'Reports', icon: 'bar-chart' }],
    tiles: [
      {
        id: 'nexreports-hub',
        route: 'reports',
        titleKey: 'routeReports',
        descriptionKey: 'launcherDescReports',
        icon: 'bar-chart',
      },
    ],
    uiSlots: [],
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
    pluginId: 'nexcore.plugin.nexpilot',
    brandName: 'NexPilot',
    titleAr: 'المساعد الذكي',
    titleEn: 'NexPilot',
    icon: 'bot',
    navGroup: 'ai',
    availability: 'builtin',
    routes: [
      {
        route: 'pilot',
        labelAr: 'NexPilot',
        labelEn: 'NexPilot',
        icon: 'bot',
        badgeKind: 'pending_proposals',
      },
    ],
    tiles: [
      {
        id: 'core-nexpilot',
        route: 'pilot',
        titleKey: 'routePilot',
        descriptionKey: 'launcherDescPilot',
        icon: 'bot',
      },
    ],
    uiSlots: [],
    shortcuts: [
      {
        id: 'nexpilot.open',
        labelAr: 'مساعد المالك',
        labelEn: 'NexPilot AI',
        keywords: ['pilot', 'ai', 'مساعد'],
        route: 'pilot',
      },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexcustody',
    brandName: 'NexCustody',
    titleAr: 'العهد والخزائن',
    titleEn: 'NexCustody',
    icon: 'wallet',
    navGroup: 'finance',
    availability: 'builtin',
    routes: [
      {
        route: 'custody',
        labelAr: 'العهد والخزائن',
        labelEn: 'Custody & Safes',
        icon: 'wallet',
      },
    ],
    tiles: [
      {
        id: 'nexcustody-wallets',
        route: 'custody',
        titleKey: 'routeCustody',
        descriptionKey: 'launcherDescCustody',
        icon: 'wallet',
      },
    ],
    uiSlots: [],
    shortcuts: [
      {
        id: 'nexcustody.overview',
        labelAr: 'العهد والخزائن',
        labelEn: 'Custody & Safes',
        keywords: ['custody', 'wallet', 'safe', 'عهدة', 'خزينة', 'تصفية'],
        route: 'custody',
        roles: ['owner', 'manager', 'accountant'],
      },
    ],
  },
  {
    pluginId: 'nexcore.plugin.nexcontracting',
    brandName: 'NexContracting',
    titleAr: 'المقاولات والمشاريع',
    titleEn: 'NexContracting',
    icon: 'building',
    navGroup: 'finance',
    availability: 'coming_soon',
    routes: [],
    tiles: [],
    uiSlots: [],
    shortcuts: [],
  },
  {
    pluginId: 'nexcore.plugin.nexfurniture',
    brandName: 'NexFurniture',
    titleAr: 'الموبيليا والتصنيع',
    titleEn: 'NexFurniture',
    icon: 'layers',
    navGroup: 'inventory',
    availability: 'coming_soon',
    routes: [],
    tiles: [],
    uiSlots: [],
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

  public getPluginForRoute(route: NavRoute): ClientPluginMetadata | null {
    const id = this.routeOwner.get(route);
    return id ? (this.descriptors.get(id) ?? null) : null;
  }

  public getEnabledPlugins(bootstrap: Pick<BootstrapData, 'plugins' | 'catalog' | 'ui_slots'>): ClientPluginMetadata[] {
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
