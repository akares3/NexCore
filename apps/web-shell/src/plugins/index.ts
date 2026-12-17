import { NexPilotChatOrchestrator } from '@nexcore/nexpilot';
import {
  NexCorePluginRuntime,
  OfflineEd25519LicenseProvider,
  type NexCorePluginHarness,
  type RuntimePluginDefinition,
} from '@nexcore/plugin-harness';
import {
  PluginRouteRegistry,
  type WebShellHookLogEntry,
  type WebShellRuntimeSeamProviders,
} from './route-context.js';
import { nexbooksServerPlugin } from './nexbooks.js';
import { nexcashServerPlugin } from './nexcash.js';
import { nexcrmServerPlugin } from './nexcrm.js';
import { nexcustodyServerPlugin } from './nexcustody.js';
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
  nexcustodyServerPlugin,
  nexkitchenServerPlugin,
  nexpilotServerPlugin,
  nexpulseServerPlugin,
  nexreportsServerPlugin,
  nexstockServerPlugin,
};

export const OFFICIAL_SERVER_PLUGINS: readonly RuntimePluginDefinition[] = [
  nexbooksServerPlugin,
  nexcustodyServerPlugin,
  nexreportsServerPlugin,
  nexstockServerPlugin,
  nexcashServerPlugin,
  nexcrmServerPlugin,
  nexkitchenServerPlugin,
  nexpulseServerPlugin,
  nexpilotServerPlugin,
];

export interface BootstrappedWebShellRuntime {
  runtime: NexCorePluginRuntime;
  routeRegistry: PluginRouteRegistry;
  hookLog: WebShellHookLogEntry[];
}

/**
 * Composes the real Everything-is-a-Plugin runtime for the Web Shell server:
 * - Registers all 5 Capability Seam providers (`sessionStore`, `pluginEntitlement`,
 *   `cloudSyncTransport`, `printTransport`, `nexpilotProvider`)
 * - Loads all 8 official runtime plugins in topological dependency order
 * - Wires decoupled cross-plugin event hooks (`bootstrap.enrich`, `http.preauth`,
 *   `pos.order.completed`, `pos.order.firedToKitchen`)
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
  runtime.provide(
    'license.provider',
    seams.licenseProvider ?? new OfflineEd25519LicenseProvider(),
  );
  runtime.provide(
    'nexpilot.chatOrchestrator',
    seams.chatOrchestrator ?? new NexPilotChatOrchestrator(),
  );

  // Wire all 5 Capability Seams via registerProvider -> resolved via runtime.resolveProvider(...)
  runtime.registerProvider('sessionStore', 'in_memory_session_store', seams.sessionStore, {
    priority: 10,
  });
  runtime.registerProvider(
    'pluginEntitlement',
    seams.pluginEntitlement.id || 'local_developer_pin_gate',
    seams.pluginEntitlement,
    { priority: 10 },
  );
  runtime.registerProvider('cloudSyncTransport', 'configured_cloud_sync_transport', seams.cloudSyncTransport, {
    priority: 10,
  });
  runtime.registerProvider('printTransport', seams.printTransport.transportId, seams.printTransport, {
    priority: 10,
  });
  runtime.registerProvider('nexpilotProvider', 'nexpilot_local_provider_registry', seams.nexpilotProvider, {
    priority: 10,
  });

  // Load all 8 official plugins in topological dependency order
  for (const plugin of OFFICIAL_SERVER_PLUGINS) {
    runtime.use(plugin);
  }

  return { runtime, routeRegistry, hookLog };
}
