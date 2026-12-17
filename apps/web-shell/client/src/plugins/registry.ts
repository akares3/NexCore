import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { NavRoute } from '../lib/types';
import {
  ClientPluginCatalog,
  OFFICIAL_CLIENT_PLUGIN_METADATA,
  clientPluginCatalog,
} from './descriptors';

export { ClientPluginCatalog, OFFICIAL_CLIENT_PLUGIN_METADATA, clientPluginCatalog };
export type {
  ClientNavGroupId,
  ClientPluginMetadata,
  ClientPluginRouteMeta,
  ClientPluginShortcut,
  ClientPluginSlotMeta,
  ClientPluginTileMeta,
} from './descriptors';
export {
  ClientSlotRegistry,
  PluginSlotHost,
  clientSlotRegistry,
  type PosQuickCustomerSelection,
  type SlotWidgetContext,
  type SlotWidgetRegistration,
} from './slot-registry';

function lazyNamedPage<TProps extends object>(
  loader: () => Promise<ComponentType<TProps>>,
): LazyExoticComponent<ComponentType<Record<string, unknown>>> {
  return lazy(async () => {
    const Comp = await loader();
    return { default: Comp as unknown as ComponentType<Record<string, unknown>> };
  });
}

const LAZY_ROUTE_COMPONENTS: Readonly<
  Partial<Record<NavRoute, LazyExoticComponent<ComponentType<Record<string, unknown>>>>>
> = {
  pos: lazyNamedPage(() => import('../pages/PosPage').then((m) => m.PosPage)),
  orders: lazyNamedPage(() => import('../pages/OrdersPage').then((m) => m.OrdersPage)),
  shifts: lazyNamedPage(() => import('../pages/ShiftsPage').then((m) => m.ShiftsPage)),
  kds: lazyNamedPage(() => import('../pages/KdsPage').then((m) => m.KdsPage)),
  catalog: lazyNamedPage(() => import('../pages/CatalogPage').then((m) => m.CatalogPage)),
  stock: lazyNamedPage(() => import('../pages/StockPage').then((m) => m.StockPage)),
  purchases: lazyNamedPage(() => import('../pages/PurchasesPage').then((m) => m.PurchasesPage)),
  customers: lazyNamedPage(() => import('../pages/CustomersPage').then((m) => m.CustomersPage)),
  accounting: lazyNamedPage(() => import('../pages/AccountingPage').then((m) => m.AccountingPage)),
  custody: lazyNamedPage(() => import('../pages/CustodyPage').then((m) => m.CustodyPage)),
  reports: lazyNamedPage(() => import('../pages/ReportsPage').then((m) => m.ReportsPage)),
  dashboard: lazyNamedPage(() => import('../pages/DashboardPage').then((m) => m.DashboardPage)),
  pilot: lazyNamedPage(() => import('../pages/PilotPage').then((m) => m.PilotPage)),
  plugin: lazyNamedPage(() =>
    import('../components/DynamicPluginView').then((m) => m.DynamicPluginView),
  ),
};

export class ClientPluginRegistry {
  public readonly catalog: ClientPluginCatalog;

  public constructor(catalog: ClientPluginCatalog = clientPluginCatalog) {
    this.catalog = catalog;
  }

  public resolveRouteComponent(
    route: NavRoute,
  ): { pluginId: string; component: LazyExoticComponent<ComponentType<Record<string, unknown>>> } | null {
    const component = LAZY_ROUTE_COMPONENTS[route];
    if (!component) {
      return null;
    }
    const pluginId = route === 'plugin' ? 'external' : (this.catalog.getRouteOwnerPluginId(route) ?? 'core');
    return { pluginId, component };
  }
}

export const clientPluginRegistry = new ClientPluginRegistry(clientPluginCatalog);
