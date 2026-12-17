import type { BadgeTone, TimelineEntry } from '@nexcore/ui';
import { clientPluginCatalog } from '../plugins/descriptors.js';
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

export interface PosCartTaxPolicyInput {
  tax_rate_bps: number;
  service_charge_bps: number;
  price_includes_tax: boolean | number;
}

export function computePosCartTotals(params: {
  cart: readonly CartItem[];
  discountPercent: number;
  discountAmountPiasters?: number;
  kitchenMode: boolean;
  orderType: 'takeaway' | 'dine_in' | 'delivery';
  taxPolicy?: PosCartTaxPolicyInput;
  itemVatMap?: Readonly<Record<string, number>>;
}): {
  grossSubtotalPiasters: number;
  subtotalPiasters: number;
  discountPiasters: number;
  afterDiscountPiasters: number;
  serviceChargeEstimatePiasters: number;
  taxEstimatePiasters: number;
  netTotalPiasters: number;
} {
  const grossSubtotalPiasters = params.cart.reduce(
    (sum, item) =>
      sum + (item.unit_price_piasters + (item.modifiers_total_piasters ?? 0)) * item.quantity,
    0,
  );

  const explicitAmount = Math.max(0, Math.round(params.discountAmountPiasters ?? 0));

  if (!params.taxPolicy) {
    const discountPiasters =
      explicitAmount > 0
        ? Math.min(explicitAmount, grossSubtotalPiasters)
        : params.discountPercent > 0
          ? Math.round((grossSubtotalPiasters * Math.min(100, params.discountPercent) * 100) / 10000)
          : 0;
    const afterDiscountPiasters = Math.max(0, grossSubtotalPiasters - discountPiasters);
    const serviceChargeEstimatePiasters =
      params.kitchenMode && params.orderType === 'dine_in'
        ? Math.round((afterDiscountPiasters * 1200) / 10000)
        : 0;
    const netTotalPiasters = afterDiscountPiasters + serviceChargeEstimatePiasters;
    return {
      grossSubtotalPiasters,
      subtotalPiasters: grossSubtotalPiasters,
      discountPiasters,
      afterDiscountPiasters,
      serviceChargeEstimatePiasters,
      taxEstimatePiasters: 0,
      netTotalPiasters,
    };
  }

  const priceIncludesTax =
    params.taxPolicy.price_includes_tax === true || params.taxPolicy.price_includes_tax === 1;
  const taxRateBps = Math.max(0, params.taxPolicy.tax_rate_bps);
  const serviceBps =
    params.kitchenMode && params.orderType === 'dine_in'
      ? Math.max(0, params.taxPolicy.service_charge_bps)
      : 0;

  const lineNets = params.cart.map((item) => {
    const lineTotal =
      (item.unit_price_piasters + (item.modifiers_total_piasters ?? 0)) * item.quantity;
    const vatApplicable = (params.itemVatMap?.[item.item_id] ?? 1) === 1;
    if (priceIncludesTax && vatApplicable && taxRateBps > 0) {
      return {
        net: Math.round((lineTotal * 10000) / (10000 + taxRateBps)),
        vatApplicable: true,
      };
    }
    return { net: lineTotal, vatApplicable };
  });

  const subtotalPiasters = lineNets.reduce((s, l) => s + l.net, 0);
  const discountPiasters =
    explicitAmount > 0
      ? Math.min(explicitAmount, subtotalPiasters)
      : params.discountPercent > 0
        ? Math.round((subtotalPiasters * Math.min(100, params.discountPercent) * 100) / 10000)
        : 0;

  let remainingDiscount = Math.min(discountPiasters, subtotalPiasters);
  let serviceChargeEstimatePiasters = 0;
  let taxEstimatePiasters = 0;

  for (let idx = 0; idx < lineNets.length; idx += 1) {
    const ln = lineNets[idx];
    if (!ln) continue;
    let lineDisc = 0;
    if (discountPiasters > 0 && subtotalPiasters > 0) {
      if (idx === lineNets.length - 1) {
        lineDisc = remainingDiscount;
      } else {
        lineDisc = Math.min(
          ln.net,
          remainingDiscount,
          Math.round((discountPiasters * ln.net) / subtotalPiasters),
        );
        remainingDiscount -= lineDisc;
      }
    }
    const netAfterLineDisc = Math.max(0, ln.net - lineDisc);
    const lineService = serviceBps > 0 ? Math.round((netAfterLineDisc * serviceBps) / 10000) : 0;
    const taxableBase = netAfterLineDisc + lineService;
    const lineTax =
      ln.vatApplicable && taxRateBps > 0 ? Math.round((taxableBase * taxRateBps) / 10000) : 0;
    serviceChargeEstimatePiasters += lineService;
    taxEstimatePiasters += lineTax;
  }

  const afterDiscountPiasters = Math.max(0, subtotalPiasters - discountPiasters);
  const netTotalPiasters =
    afterDiscountPiasters + serviceChargeEstimatePiasters + taxEstimatePiasters;

  return {
    grossSubtotalPiasters,
    subtotalPiasters,
    discountPiasters,
    afterDiscountPiasters,
    serviceChargeEstimatePiasters,
    taxEstimatePiasters,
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
 * Pure helper returning all transitively enabled dependents of `pluginId` (deepest first).
 */
export function getTransitiveActivePluginDependents(
  pluginId: string,
  plugins: readonly PluginRuntimeStatus[],
): PluginRuntimeStatus[] {
  const enabled = plugins.filter((p) => p.is_enabled);
  const result: PluginRuntimeStatus[] = [];
  const seen = new Set<string>();
  const visiting = new Set<string>();

  const visit = (targetId: string): void => {
    if (seen.has(targetId) || visiting.has(targetId)) return;
    visiting.add(targetId);
    for (const candidate of enabled) {
      if (candidate.manifest.id !== targetId && candidate.manifest.requires.includes(targetId)) {
        visit(candidate.manifest.id);
        if (!result.some((r) => r.manifest.id === candidate.manifest.id)) {
          result.push(candidate);
        }
      }
    }
    visiting.delete(targetId);
    seen.add(targetId);
  };

  visit(pluginId);
  return result;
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
  if (route === 'launcher' || route === 'plugins' || route === 'settings') {
    return true;
  }
  if (route === 'plugin') {
    if (!recordId) return false;
    return isBootstrapPluginEnabled(bootstrap, recordId);
  }
  const ownerPluginId = clientPluginCatalog.getRouteOwnerPluginId(route);
  if (!ownerPluginId) {
    return false;
  }
  return isBootstrapPluginEnabled(bootstrap, ownerPluginId);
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
    'custody',
    'reports',
    'pilot',
    'plugins',
    'settings',
  ];
  return allRoutes.filter((r) => isRouteEnabledForBootstrap(bootstrap, r));
}

export interface AuthLockState {
  authenticated: boolean;
  screenLocked: boolean;
}

export type AuthLockEvent =
  | 'lock_screen'
  | 'unauthorized_401'
  | 'unlock_success'
  | 'logout'
  | 'login_success'
  | 'reset_complete';

/**
 * Pure state machine preventing double-lock (LoginScreen + AutoLockModal):
 * - Background 401 responses while Auto-Lock is active are ignored so the active screen stays preserved behind the lock overlay.
 * - Logout, LoginScreen sign-in, Unlock, Reset, and non-locked 401 all clear `screenLocked = false`.
 */
export function reduceAuthLockEvent(
  state: AuthLockState,
  event: AuthLockEvent,
): { next: AuthLockState; ignoreUnauthorized: boolean } {
  switch (event) {
    case 'lock_screen':
      return {
        next: { authenticated: state.authenticated, screenLocked: state.authenticated },
        ignoreUnauthorized: false,
      };
    case 'unauthorized_401':
      if (state.screenLocked) {
        return { next: state, ignoreUnauthorized: true };
      }
      return {
        next: { authenticated: false, screenLocked: false },
        ignoreUnauthorized: false,
      };
    case 'unlock_success':
    case 'login_success':
      return {
        next: { authenticated: true, screenLocked: false },
        ignoreUnauthorized: false,
      };
    case 'logout':
    case 'reset_complete':
      return {
        next: { authenticated: false, screenLocked: false },
        ignoreUnauthorized: false,
      };
  }
}
