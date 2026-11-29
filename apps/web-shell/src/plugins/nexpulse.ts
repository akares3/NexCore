import { executeRegisteredAction } from '@nexcore/core';
import {
  approveAndExecuteProposal,
  listProposals,
  rejectProposal,
  type RuntimePluginDefinition,
} from '@nexcore/plugin-harness';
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
      matches: (method, pathname) =>
        (method === 'GET' &&
          (pathname === '/api/owner/summary' ||
            pathname === '/api/pulse/summary' ||
            pathname === '/api/pulse/proposals')) ||
        (method === 'POST' &&
          (/^\/api\/pulse\/proposals\/[^/]+\/approve$/.test(pathname) ||
            /^\/api\/pulse\/proposals\/[^/]+\/reject$/.test(pathname))),
      async handle(reqCtx) {
        const { method, pathname, req, reqUrl, res, db, session, defaultBranchId, defaultDeviceId, harness } =
          reqCtx;

        const isStrictPulseRoute = pathname.startsWith('/api/pulse/');
        if (isStrictPulseRoute) {
          if (session.roleCode !== 'owner') {
            reqCtx.sendJson(res, 403, {
              ok: false,
              error: 'RBAC_DENIED: OWNER_ONLY_PULSE',
            });
            return;
          }
        } else {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        }

        if (method === 'GET' && pathname === '/api/pulse/proposals') {
          const branchId = reqUrl.searchParams.get('branch_id')?.trim();
          const proposals = listProposals(db, branchId ? { branchId } : {});
          reqCtx.sendJson(res, 200, { ok: true, proposals });
          return;
        }

        const approveMatch = /^\/api\/pulse\/proposals\/([^/]+)\/approve$/.exec(pathname);
        if (method === 'POST' && approveMatch && approveMatch[1]) {
          const proposalId = decodeURIComponent(approveMatch[1]).trim();
          const propRow = db
            .prepare('SELECT branch_id FROM settings WHERE key = ?')
            .get(`nexpilot_proposal:${proposalId}`) as { branch_id: string } | undefined;
          const propBranch = propRow?.branch_id ?? defaultBranchId;
          if (!harness.isPluginEnabled(db, propBranch, 'nexcore.plugin.nexpilot')) {
            reqCtx.sendJson(res, 403, {
              ok: false,
              code: 'PLUGIN_DISABLED',
              plugin_id: 'nexcore.plugin.nexpilot',
              branch_id: propBranch,
              error: `PLUGIN_DISABLED: plugin 'NexPilot' (nexcore.plugin.nexpilot) is disabled for branch '${propBranch}'`,
            });
            return;
          }
          const body = await reqCtx.readJsonBody(req);
          const ownerPin =
            typeof body['owner_pin'] === 'string' && body['owner_pin'].trim()
              ? body['owner_pin'].trim()
              : typeof body['approver_pin'] === 'string' && body['approver_pin'].trim()
                ? body['approver_pin'].trim()
                : '';
          if (!ownerPin) {
            reqCtx.sendJson(res, 403, {
              ok: false,
              error: 'OWNER_PIN_REQUIRED: يلزم رقم PIN المالك لاعتماد المقترح',
            });
            return;
          }
          const updated = approveAndExecuteProposal(db, {
            proposalId,
            approverUserId: session.userId,
            approverPin: ownerPin,
            deviceId: reqCtx.resolveBranchDeviceId(db, propBranch, defaultDeviceId),
            reason:
              typeof body['reason'] === 'string' && body['reason'].trim()
                ? body['reason'].trim()
                : 'owner_pulse_approval',
          });
          reqCtx.sendJson(res, 200, { ok: true, proposal: updated });
          return;
        }

        const rejectMatch = /^\/api\/pulse\/proposals\/([^/]+)\/reject$/.exec(pathname);
        if (method === 'POST' && rejectMatch && rejectMatch[1]) {
          const proposalId = decodeURIComponent(rejectMatch[1]).trim();
          const propRow = db
            .prepare('SELECT branch_id FROM settings WHERE key = ?')
            .get(`nexpilot_proposal:${proposalId}`) as { branch_id: string } | undefined;
          const propBranch = propRow?.branch_id ?? defaultBranchId;
          if (!harness.isPluginEnabled(db, propBranch, 'nexcore.plugin.nexpilot')) {
            reqCtx.sendJson(res, 403, {
              ok: false,
              code: 'PLUGIN_DISABLED',
              plugin_id: 'nexcore.plugin.nexpilot',
              branch_id: propBranch,
              error: `PLUGIN_DISABLED: plugin 'NexPilot' (nexcore.plugin.nexpilot) is disabled for branch '${propBranch}'`,
            });
            return;
          }
          const body = await reqCtx.readJsonBody(req);
          const updated = rejectProposal(db, {
            proposalId,
            reviewerUserId: session.userId,
            reason:
              typeof body['reason'] === 'string' && body['reason'].trim()
                ? body['reason'].trim()
                : 'رفض من لوحة المالك',
          });
          reqCtx.sendJson(res, 200, { ok: true, proposal: updated });
          return;
        }

        const branchId = reqCtx.resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
        );
        reqCtx.assertBranchAccess(session, branchId);
        const branchDevices =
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
              ];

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
          generated_at: new Date().toISOString(),
          ...summaryData,
        });
      },
    });

    ctx.effect(unreg);
  },
};
