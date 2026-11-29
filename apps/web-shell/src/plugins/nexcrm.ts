import { executeRegisteredAction } from '@nexcore/core';
import type { NexCorePluginHarness, RuntimePluginDefinition } from '@nexcore/plugin-harness';
import type {
  OrderCompletedHookEvent,
  PluginRouteRegistry,
  WebShellHookLogEntry,
} from './route-context.js';

export const nexcrmServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexcrm',
  inject: ['http.routes', 'plugin.registry'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');
    const registry = ctx.get<NexCorePluginHarness>('plugin.registry');
    const hookLog = ctx.tryGet<WebShellHookLogEntry[]>('runtime.hookLog');

    // Decoupled runtime hook: reacts to completed POS orders ONLY if NexCRM is enabled for that branch
    ctx.on<[OrderCompletedHookEvent]>('pos.order.completed', (evt) => {
      if (!registry.isPluginEnabled(evt.db, evt.branchId, 'nexcore.plugin.nexcrm')) {
        return;
      }
      hookLog?.push({
        event: 'pos.order.completed',
        pluginId: 'nexcore.plugin.nexcrm',
        branchId: evt.branchId,
        entityId: evt.customerId ?? evt.orderId,
        timestamp: new Date().toISOString(),
      });
    });

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexcrm',
      matches: (method, pathname) =>
        method === 'GET' &&
        (pathname === '/api/customers' ||
          (pathname.startsWith('/api/customers/') && pathname.endsWith('/orders'))),
      handle(reqCtx) {
        const { pathname, reqUrl, res, db, session, defaultBranchId, defaultDeviceId } = reqCtx;
        const branchId = reqCtx.resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
        );
        reqCtx.assertBranchAccess(session, branchId);
        const execCtx = {
          db,
          actorType: 'user' as const,
          actorId: session.userId,
          deviceId: defaultDeviceId,
          enforcePluginEntitlements: true,
          branchId,
        };

        if (pathname === '/api/customers') {
          const q = (reqUrl.searchParams.get('q') ?? '').trim();
          const segment = reqUrl.searchParams.get('segment')?.trim();

          const result = executeRegisteredAction(
            'crm.customer.list',
            {
              ...(q ? { query: q } : {}),
              ...(segment ? { segment } : {}),
              limit: 500,
              offset: 0,
            },
            execCtx,
          ).data as { customers: Array<Record<string, unknown>>; total_count: number };

          reqCtx.sendJson(res, 200, {
            ok: true,
            customers: result.customers,
            total_count: result.total_count,
          });
          return;
        }

        const customerId = decodeURIComponent(
          pathname.slice('/api/customers/'.length, -'/orders'.length),
        ).trim();
        const ordersRes = executeRegisteredAction(
          'crm.customer.orders',
          {
            customer_id: customerId,
            ...(reqUrl.searchParams.get('branch_id') || (session.roleCode !== 'owner' && session.branchId)
              ? { branch_id: branchId }
              : {}),
            limit: 50,
          },
          execCtx,
        ).data as { orders: Array<Record<string, unknown>> };
        reqCtx.sendJson(res, 200, { ok: true, orders: ordersRes.orders });
      },
    });

    ctx.effect(unreg);
  },
};
