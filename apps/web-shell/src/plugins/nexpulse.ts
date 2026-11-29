import { executeRegisteredAction } from '@nexcore/core';
import type { RuntimePluginDefinition } from '@nexcore/plugin-harness';
import {
  captureBranchOperationsToSyncOutbox,
  captureBranchStockToSyncOutbox,
  type InMemoryCloudSyncTransport,
} from '@nexcore/sync-engine';
import type { PluginRouteRegistry } from './route-context.js';

export const nexpulseServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexpulse',
  inject: ['http.routes', 'nexcore.plugin.nexbooks'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexpulse',
      matches: (method, pathname) => method === 'GET' && pathname === '/api/owner/summary',
      async handle(reqCtx) {
        const { reqUrl, res, db, session, defaultBranchId, defaultDeviceId } = reqCtx;
        reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const branchId = reqCtx.resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
        );
        reqCtx.assertBranchAccess(session, branchId);
        const branchDevices = (
          session.roleCode === 'owner'
            ? (db
                .prepare(
                  `SELECT b.id AS branch_id,
                          COALESCE((SELECT d.id FROM devices d WHERE d.branch_id = b.id AND d.is_active = 1 LIMIT 1), ?) AS device_id
                   FROM branches b WHERE b.is_active = 1`,
                )
                .all(defaultDeviceId) as unknown as Array<{ branch_id: string; device_id: string }>)
            : [
                {
                  branch_id: branchId,
                  device_id: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
                },
              ]
        );

        for (const bd of branchDevices) {
          captureBranchOperationsToSyncOutbox(db, {
            branchId: bd.branch_id,
            deviceId: bd.device_id,
          });
          captureBranchStockToSyncOutbox(db, {
            branchId: bd.branch_id,
            deviceId: bd.device_id,
          });
        }

        const syncEngine = reqCtx.getSyncEngine();
        const cloudTransport =
          reqCtx.runtime.resolveProvider<InMemoryCloudSyncTransport>('cloudSyncTransport');
        const syncReport = await syncEngine.syncOnce();
        const records = cloudTransport.getRecords();

        const summaryData = executeRegisteredAction(
          'pulse.owner.summary',
          {
            branch_id: branchId,
            include_all_branches: session.roleCode === 'owner',
            cloud_records: records,
            sync_report: syncReport,
            outbox_counts: syncEngine.getOutboxCounts(),
          },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
            enforcePluginEntitlements: true,
            branchId,
          },
        ).data as Record<string, unknown>;

        reqCtx.sendJson(res, 200, {
          ok: true,
          ...summaryData,
        });
      },
    });

    ctx.effect(unreg);
  },
};
