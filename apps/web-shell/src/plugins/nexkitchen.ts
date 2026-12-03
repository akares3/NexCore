import { executeRegisteredAction } from '@nexcore/core';
import type { NexCorePluginHarness, RuntimePluginDefinition } from '@nexcore/plugin-harness';
import type {
  BootstrapEnrichContext,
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

    const unregBootstrap = ctx.on<[BootstrapEnrichContext]>('bootstrap.enrich', (enrichCtx) => {
      const cashEnabled = enrichCtx.harness.isPluginEnabled(
        enrichCtx.db,
        enrichCtx.branchId,
        'nexcore.plugin.nexcash',
      );
      const kitchenEnabled = enrichCtx.harness.isPluginEnabled(
        enrichCtx.db,
        enrichCtx.branchId,
        'nexcore.plugin.nexkitchen',
      );
      if (!cashEnabled || !kitchenEnabled) {
        enrichCtx.payload['tables'] = [];
        return;
      }
      const res = executeRegisteredAction(
        'pos.table.list',
        { branch_id: enrichCtx.branchId },
        { db: enrichCtx.db, actorType: 'system', branchId: enrichCtx.branchId },
      ).data as { tables: unknown[] };
      enrichCtx.payload['tables'] = res.tables ?? [];
    });
    ctx.effect(unregBootstrap);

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
      matches: (method, pathname) =>
        (method === 'GET' &&
          (pathname === '/api/kds/tickets' ||
            pathname === '/api/tables' ||
            pathname === '/api/delivery/custody')) ||
        (method === 'POST' && pathname === '/api/tables'),
      async handle(reqCtx) {
        const { method, pathname, req, reqUrl, res, db, session, defaultBranchId, defaultDeviceId } = reqCtx;
        const body = method === 'POST' ? await reqCtx.readJsonBody(req) : {};
        const branchId = reqCtx.resolveEffectiveBranchId(
          db,
          (typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : reqUrl.searchParams.get('branch_id')) ??
            session.branchId ??
            defaultBranchId,
        );
        reqCtx.assertBranchAccess(session, branchId);
        const execCtx = {
          db,
          actorType: 'user' as const,
          actorId: session.userId,
          deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
          enforcePluginEntitlements: true,
          branchId,
        };

        if (method === 'GET' && pathname === '/api/tables') {
          const result = executeRegisteredAction('pos.table.list', { branch_id: branchId }, execCtx).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(result as Record<string, unknown>) });
          return;
        }
        if (method === 'POST' && pathname === '/api/tables') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const result = executeRegisteredAction(
            'pos.table.upsert',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, table: result });
          return;
        }
        if (method === 'GET' && pathname === '/api/delivery/custody') {
          const result = executeRegisteredAction(
            'pos.delivery.custodyList',
            { branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(result as Record<string, unknown>) });
          return;
        }

        const station = reqUrl.searchParams.get('station')?.trim();
        const result = executeRegisteredAction(
          'kds.ticket.list',
          {
            branch_id: branchId,
            ...(station ? { station } : {}),
          },
          execCtx,
        ).data;
        reqCtx.sendJson(res, 200, { ok: true, ...(result as Record<string, unknown>) });
      },
    });

    ctx.effect(unreg);
  },
};
