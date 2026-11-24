import type { BadgeTone, TimelineEntry } from '@nexcore/ui';
import { formatEgp, formatNumber, ORDER_STATUS_AR } from './format.js';
import type {
  BootstrapData,
  CartItem,
  CustomerDirectoryRecord,
  CustomerOrderSummary,
  DocumentContextTimelineItem,
  NavRoute,
  PluginRuntimeStatus,
} from './types.js';

export type CustomerSegment = 'all' | 'vip' | 'dormant' | 'credit';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function isDormantCustomer(
  customer: Pick<CustomerDirectoryRecord, 'last_order_at'>,
  nowMs = Date.now(),
): boolean {
  if (!customer.last_order_at) return true;
  const parsed = Date.parse(customer.last_order_at);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed > THIRTY_DAYS_MS;
}

/**
 * Pure filter helper for NexCRM one-click Smart Filter Chips and search query.
 */
export function filterCustomersBySegment(
  customers: readonly CustomerDirectoryRecord[],
  segment: CustomerSegment,
  searchQuery: string,
  nowMs = Date.now(),
): CustomerDirectoryRecord[] {
  const q = searchQuery.trim().toLowerCase();
  return customers.filter((c) => {
    if (segment === 'vip' && !c.is_vip) return false;
    if (segment === 'dormant' && !isDormantCustomer(c, nowMs)) return false;
    if (segment === 'credit' && (c.outstanding_balance_piasters ?? 0) <= 0) return false;
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.phone_display.includes(q) ||
      c.phone_last4.includes(q)
    );
  });
}

export function mapDocumentTimelineItemsToEntries(
  items: readonly DocumentContextTimelineItem[],
): TimelineEntry[] {
  return items.map((item) => {
    let tone: BadgeTone = 'neutral';
    if (item.override_by_name) {
      tone = 'warning';
    } else if (item.kind === 'void') {
      tone = 'danger';
    } else if (item.kind === 'payment') {
      tone = 'success';
    } else if (item.kind === 'audit') {
      tone = 'info';
    }
    return {
      id: item.id,
      type: item.kind,
      title_ar: item.title_ar,
      actor_name: item.actor_name,
      timestamp: item.timestamp,
      detail: item.detail_ar ?? null,
      tone,
      override_by_name: item.override_by_name ?? null,
    };
  });
}

/**
 * Combines customer orders, refunds, loyalty milestones, and audit_logs context items
 * into a chronological ActivityTimeline feed.
 */
export function buildCustomerTimelineEntries(
  customer: CustomerDirectoryRecord,
  orders: readonly CustomerOrderSummary[],
  contextTimeline: readonly DocumentContextTimelineItem[],
): TimelineEntry[] {
  const entries: TimelineEntry[] = [...mapDocumentTimelineItemsToEntries(contextTimeline)];

  for (const ord of orders) {
    const isRefunded = ord.status === 'refunded' || ord.status.startsWith('voided');
    entries.push({
      id: `cust_ord_${ord.id}`,
      type: isRefunded ? 'refund' : 'order',
      title_ar: isRefunded
        ? `مرتجع / إلغاء فاتورة ${ord.order_number}`
        : `فاتورة مبيعات ${ord.order_number}`,
      timestamp: ord.completed_at ?? ord.created_at,
      detail: `${ORDER_STATUS_AR[ord.status] ?? ord.status} · الإجمالي ${formatEgp(ord.total_piasters)}`,
      tone: isRefunded ? 'danger' : ord.status === 'completed' ? 'success' : 'info',
    });
  }

  if (customer.loyalty_points > 0) {
    entries.push({
      id: `cust_loyalty_${customer.id}`,
      type: 'loyalty',
      title_ar: `رصيد نقاط الولاء المكتسبة: ${formatNumber(customer.loyalty_points)} نقطة`,
      timestamp: customer.last_order_at ?? customer.created_at,
      detail: customer.is_vip
        ? 'العميل مصنّف ضمن شريحة VIP المميزة'
        : 'نقاط ولاء نشطة قابلة للاستخدام',
      tone: 'info',
    });
  }

  entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return entries;
}

export function buildHeldCartsStorageKey(branchId: string, userId: string): string {
  return `nexcore.pos.heldCarts.${branchId}.${userId}`;
}

export function computePosCartTotals(params: {
  cart: readonly CartItem[];
  discountPercent: number;
  kitchenMode: boolean;
  orderType: 'takeaway' | 'dine_in' | 'delivery';
}): {
  subtotalPiasters: number;
  discountPiasters: number;
  afterDiscountPiasters: number;
  serviceChargeEstimatePiasters: number;
  netTotalPiasters: number;
} {
  const subtotalPiasters = params.cart.reduce(
    (sum, item) => sum + item.unit_price_piasters * item.quantity,
    0,
  );
  const discountPiasters =
    params.discountPercent > 0
      ? Math.round((subtotalPiasters * Math.min(100, params.discountPercent) * 100) / 10000)
      : 0;
  const afterDiscountPiasters = Math.max(0, subtotalPiasters - discountPiasters);
  const serviceChargeEstimatePiasters =
    params.kitchenMode && params.orderType === 'dine_in'
      ? Math.round((afterDiscountPiasters * 1200) / 10000)
      : 0;
  const netTotalPiasters = afterDiscountPiasters + serviceChargeEstimatePiasters;
  return {
    subtotalPiasters,
    discountPiasters,
    afterDiscountPiasters,
    serviceChargeEstimatePiasters,
    netTotalPiasters,
  };
}

/**
 * Pure helper returning all currently enabled plugins that declare a dependency on `pluginId`.
 * Used to visualize reverse-dependency locks in the Plugin Manager before deactivation.
 */
export function getActivePluginDependents(
  pluginId: string,
  plugins: readonly PluginRuntimeStatus[],
): PluginRuntimeStatus[] {
  return plugins.filter(
    (p) =>
      p.is_enabled &&
      p.manifest.id !== pluginId &&
      p.manifest.requires.includes(pluginId),
  );
}

/**
 * Checks whether a given plugin ID (or its legacy alias) is enabled in the current BootstrapData.
 */
export function isBootstrapPluginEnabled(
  bootstrap: Pick<BootstrapData, 'plugins' | 'catalog' | 'ui_slots'>,
  pluginId: string,
): boolean {
  const aliases: Record<string, readonly string[]> = {
    'nexcore.plugin.nexcash': ['nexcore.plugin.nexcash', 'nexcore.plugin.pos'],
    'nexcore.plugin.nexstock': ['nexcore.plugin.nexstock', 'nexcore.plugin.inventory'],
  };
  const candidates = aliases[pluginId] ?? [pluginId];

  const foundPlugin = bootstrap.plugins.find((p) => candidates.includes(p.manifest.id));
  if (foundPlugin) {
    return foundPlugin.is_enabled;
  }

  const foundCatalog = bootstrap.catalog?.find((c) => candidates.includes(c.id));
  if (foundCatalog) {
    return foundCatalog.is_installed && !foundCatalog.is_removed && foundCatalog.is_enabled;
  }

  return false;
}

/**
 * Pure Business OS route gate driven strictly by enabled plugins.
 * Disabling e.g. NexCash immediately hides and blocks /pos, /orders, and /shifts.
 */
export function isRouteEnabledForBootstrap(
  bootstrap: Pick<BootstrapData, 'plugins' | 'catalog' | 'ui_slots'>,
  route: NavRoute,
  recordId?: string,
): boolean {
  switch (route) {
    case 'launcher':
    case 'plugins':
    case 'dashboard':
    case 'settings':
      return true;
    case 'pos':
    case 'orders':
    case 'shifts':
      return isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexcash');
    case 'kds':
      return isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexkitchen');
    case 'catalog':
    case 'stock':
    case 'purchases':
      return isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexstock');
    case 'customers':
      return isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexcrm');
    case 'accounting':
      return isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexbooks');
    case 'pilot':
      return isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexpilot');
    case 'plugin':
      if (!recordId) return false;
      return isBootstrapPluginEnabled(bootstrap, recordId);
  }
}

export function getEnabledNavRoutes(
  bootstrap: Pick<BootstrapData, 'plugins' | 'catalog' | 'ui_slots'>,
): NavRoute[] {
  const allRoutes: NavRoute[] = [
    'launcher',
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
    'pilot',
    'plugins',
    'settings',
  ];
  return allRoutes.filter((r) => isRouteEnabledForBootstrap(bootstrap, r));
}
