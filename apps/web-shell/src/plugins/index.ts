import {
  NexCorePluginRuntime,
  type NexCorePluginHarness,
} from '@nexcore/plugin-harness';
import {
  PluginRouteRegistry,
  type WebShellHookLogEntry,
  type WebShellRuntimeSeamProviders,
} from './route-context.js';
import { nexbooksServerPlugin } from './nexbooks.js';
import { nexcashServerPlugin } from './nexcash.js';
import { nexcrmServerPlugin } from './nexcrm.js';
import { nexkitchenServerPlugin } from './nexkitchen.js';
import { nexpilotServerPlugin } from './nexpilot.js';
import { nexpulseServerPlugin } from './nexpulse.js';
import { nexreportsServerPlugin } from './nexreports.js';
import { nexstockServerPlugin } from './nexstock.js';

export * from './route-context.js';
export {
  nexbooksServerPlugin,
  nexcashServerPlugin,
  nexcrmServerPlugin,
  nexkitchenServerPlugin,
  nexpilotServerPlugin,
  nexpulseServerPlugin,
  nexreportsServerPlugin,
  nexstockServerPlugin,
};

export interface BootstrappedWebShellRuntime {
  runtime: NexCorePluginRuntime;
  routeRegistry: PluginRouteRegistry;
  hookLog: WebShellHookLogEntry[];
}

/**
 * Composes the real Everything-is-a-Plugin runtime for the Web Shell server:
 * - Registers all 5 Capability Seam providers (`sessionStore`, `pluginEntitlement`,
 *   `cloudSyncTransport`, `printTransport`, `nexpilotProvider`)
 * - Loads all 7 official runtime plugins in topological dependency order
 * - Wires decoupled cross-plugin event hooks (`pos.order.completed`, `pos.order.firedToKitchen`)
 */
export function createWebShellPluginRuntime(
  harness: NexCorePluginHarness,
  seams: WebShellRuntimeSeamProviders,
): BootstrappedWebShellRuntime {
  const runtime = new NexCorePluginRuntime(true);
  const routeRegistry = new PluginRouteRegistry();
  const hookLog: WebShellHookLogEntry[] = [];

  runtime.provide('http.routes', routeRegistry);
  runtime.provide('plugin.registry', harness);
  runtime.provide('runtime.hookLog', hookLog);

  // Wire all 5 Capability Seams via registerProvider -> resolved via runtime.resolveProvider(...)
  runtime.registerProvider('sessionStore', 'in_memory_session_store', seams.sessionStore, {
    priority: 10,
  });
  runtime.registerProvider('pluginEntitlement', 'local_developer_pin_gate', seams.pluginEntitlement, {
    priority: 10,
  });
  runtime.registerProvider('cloudSyncTransport', 'in_memory_cloud_sync_transport', seams.cloudSyncTransport, {
    priority: 10,
  });
  runtime.registerProvider('printTransport', seams.printTransport.transportId, seams.printTransport, {
    priority: 10,
  });
  runtime.registerProvider('nexpilotProvider', 'nexpilot_local_provider_registry', seams.nexpilotProvider, {
    priority: 10,
  });

  // Load all 8 official plugins in topological dependency order
  runtime.use(nexbooksServerPlugin);
  runtime.use(nexreportsServerPlugin);
  runtime.use(nexstockServerPlugin);
  runtime.use(nexcashServerPlugin);
  runtime.use(nexcrmServerPlugin);
  runtime.use(nexkitchenServerPlugin);
  runtime.use(nexpulseServerPlugin);
  runtime.use(nexpilotServerPlugin);

  return { runtime, routeRegistry, hookLog };
}
