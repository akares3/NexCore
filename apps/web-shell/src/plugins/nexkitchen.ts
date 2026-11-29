import { executeRegisteredAction } from '@nexcore/core';
import type { NexCorePluginHarness, RuntimePluginDefinition } from '@nexcore/plugin-harness';
import type {
  OrderCompletedHookEvent,
  OrderFiredHookEvent,
  PluginRouteRegistry,
  WebShellHookLogEntry,
} from './route-context.js';

export const nexkitchenServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexkitchen',
  inject: ['http.routes', 'plugin.registry', 'nexcore.plugin.nexcash'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');
    const registry = ctx.get<NexCorePluginHarness>('plugin.registry');
    const hookLog = ctx.tryGet<WebShellHookLogEntry[]>('runtime.hookLog');

    // Decoupled runtime hooks: react to POS events ONLY if NexKitchen is enabled for that branch
    ctx.on<[OrderFiredHookEvent]>('pos.order.firedToKitchen', (evt) => {
      if (!registry.isPluginEnabled(evt.db, evt.branchId, 'nexcore.plugin.nexkitchen')) {
        return;
      }
      hookLog?.push({
        event: 'pos.order.firedToKitchen',
        pluginId: 'nexcore.plugin.nexkitchen',
        branchId: evt.branchId,
        entityId: evt.orderId,
        timestamp: new Date().toISOString(),
      });
    });

    ctx.on<[OrderCompletedHookEvent]>('pos.order.completed', (evt) => {
      if (!registry.isPluginEnabled(evt.db, evt.branchId, 'nexcore.plugin.nexkitchen')) {
        return;
      }
      hookLog?.push({
        event: 'pos.order.completed',
        pluginId: 'nexcore.plugin.nexkitchen',
        branchId: evt.branchId,
        entityId: evt.orderId,
        timestamp: new Date().toISOString(),
      });
    });

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexkitchen',
      matches: (method, pathname) => method === 'GET' && pathname === '/api/kds/tickets',
      handle(reqCtx) {
        const { reqUrl, res, db, session, defaultBranchId, defaultDeviceId } = reqCtx;
        const branchId = reqCtx.resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
        );
        reqCtx.assertBranchAccess(session, branchId);
        const station = reqUrl.searchParams.get('station')?.trim();
        const result = executeRegisteredAction(
          'kds.ticket.list',
          {
            branch_id: branchId,
            ...(station ? { station } : {}),
          },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: defaultDeviceId,
            enforcePluginEntitlements: true,
            branchId,
          },
        ).data;
        reqCtx.sendJson(res, 200, { ok: true, ...(result as Record<string, unknown>) });
      },
    });

    ctx.effect(unreg);
  },
};
