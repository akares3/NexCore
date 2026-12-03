import { executeRegisteredAction } from '@nexcore/core';
import type { RuntimePluginDefinition } from '@nexcore/plugin-harness';
import type { BootstrapEnrichContext, PluginRouteRegistry } from './route-context.js';

export const nexcashServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexcash',
  inject: ['http.routes', 'nexcore.plugin.nexstock', 'nexcore.plugin.nexbooks'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');

    const unregBootstrap = ctx.on<[BootstrapEnrichContext]>('bootstrap.enrich', (enrichCtx) => {
      const enabled = enrichCtx.harness.isPluginEnabled(
        enrichCtx.db,
        enrichCtx.branchId,
        'nexcore.plugin.nexcash',
      );
      if (!enabled) {
        enrichCtx.payload['open_shift'] = null;
        return;
      }
      const shiftRes = executeRegisteredAction(
        'pos.shift.list',
        { branch_id: enrichCtx.branchId, status: 'open', limit: 1, offset: 0 },
        { db: enrichCtx.db, actorType: 'system', branchId: enrichCtx.branchId },
      ).data as { open_shift: Record<string, unknown> | null };
      enrichCtx.payload['open_shift'] = shiftRes.open_shift ?? null;
    });
    ctx.effect(unregBootstrap);

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexcash',
      matches: (method, pathname) =>
        method === 'GET' &&
        (pathname === '/api/orders' ||
          pathname === '/api/shifts' ||
          /^\/api\/shifts\/[^/]+\/z-report$/.test(pathname)),
      handle(reqCtx) {
        const { pathname, reqUrl, db, session, defaultBranchId, defaultDeviceId } = reqCtx;
        const zMatch = /^\/api\/shifts\/([^/]+)\/z-report$/.exec(pathname);
        if (zMatch && zMatch[1]) {
          const shiftId = decodeURIComponent(zMatch[1]).trim();
          const summary = executeRegisteredAction(
            'pos.shift.zReportSummary',
            { shift_id: shiftId },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: defaultDeviceId,
              enforcePluginEntitlements: true,
              branchId: session.branchId ?? defaultBranchId,
            },
          ).data as { shift: { branch_id: string } };
          reqCtx.assertBranchAccess(session, summary.shift.branch_id);
          reqCtx.sendJson(reqCtx.res, 200, { ok: true, ...summary });
          return;
        }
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

        if (pathname === '/api/orders') {
          const statusFilter = reqUrl.searchParams.get('status')?.trim() ?? '';
          const limitRaw = Number.parseInt(reqUrl.searchParams.get('limit') ?? '100', 10);
          const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 250) : 100;
          const offsetRaw = Number.parseInt(reqUrl.searchParams.get('offset') ?? '0', 10);
          const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

          const result = executeRegisteredAction(
            'pos.order.list',
            {
              branch_id: branchId,
              ...(statusFilter ? { status: statusFilter } : {}),
              ...(reqUrl.searchParams.get('from_date')
                ? { from_date: reqUrl.searchParams.get('from_date') }
                : {}),
              ...(reqUrl.searchParams.get('to_date')
                ? { to_date: reqUrl.searchParams.get('to_date') }
                : {}),
              ...(reqUrl.searchParams.get('search')
                ? { search: reqUrl.searchParams.get('search') }
                : {}),
              limit,
              offset,
            },
            execCtx,
          ).data as { orders: Array<Record<string, unknown>>; total_count: number };

          reqCtx.sendJson(reqCtx.res, 200, {
            ok: true,
            orders: result.orders,
            total_count: result.total_count,
          });
          return;
        }

        const result = executeRegisteredAction(
          'pos.shift.list',
          { branch_id: branchId, status: 'all', limit: 30, offset: 0 },
          execCtx,
        ).data as { shifts: Array<Record<string, unknown>>; total_count: number };

        reqCtx.sendJson(reqCtx.res, 200, {
          ok: true,
          shifts: result.shifts,
          total_count: result.total_count,
        });
      },
    });

    ctx.effect(unreg);
  },
};
