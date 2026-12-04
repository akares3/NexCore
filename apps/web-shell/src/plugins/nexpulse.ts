import fs from 'node:fs';
import path from 'node:path';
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
  sanitizeSyncStatusSnapshot,
  type CloudSyncTransport,
  type StoredCloudSyncRecord,
} from '@nexcore/sync-engine';
import type { HttpPreauthContext, PluginRouteRegistry } from './route-context.js';

export const nexpulseServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexpulse',
  inject: ['http.routes', 'nexcore.plugin.nexbooks'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');

    // Pre-auth Owner PWA static hosting (/pulse & /pulse/*) gated by NexPulse enablement
    const unregPreauth = ctx.on<[HttpPreauthContext], boolean | undefined>('http.preauth', (preCtx) => {
      if (
        preCtx.method !== 'GET' ||
        (preCtx.pathname !== '/pulse' && !preCtx.pathname.startsWith('/pulse/'))
      ) {
        return undefined;
      }
      if (!preCtx.harness.isPluginEnabled(preCtx.db, preCtx.defaultBranchId, 'nexcore.plugin.nexpulse')) {
        preCtx.sendJson(preCtx.res, 403, {
          ok: false,
          code: 'PLUGIN_DISABLED',
          plugin_id: 'nexcore.plugin.nexpulse',
          branch_id: preCtx.defaultBranchId,
          error: `PLUGIN_DISABLED: plugin 'NexPulse' (nexcore.plugin.nexpulse) is disabled for branch '${preCtx.defaultBranchId}'`,
        });
        return true;
      }
      const subPath =
        preCtx.pathname === '/pulse' || preCtx.pathname === '/pulse/'
          ? 'index.html'
          : preCtx.pathname.slice('/pulse/'.length);
      const safeSub = subPath === '' ? 'index.html' : subPath;
      const resolvedPulseAsset = path.resolve(preCtx.ownerPwaDir, safeSub);
      if (
        (resolvedPulseAsset === preCtx.ownerPwaDir ||
          resolvedPulseAsset.startsWith(preCtx.ownerPwaDir + path.sep)) &&
        fs.existsSync(resolvedPulseAsset) &&
        fs.statSync(resolvedPulseAsset).isFile()
      ) {
        preCtx.sendStaticFile(preCtx.res, resolvedPulseAsset);
        return true;
      }
      preCtx.sendJson(preCtx.res, 404, { ok: false, error: 'Pulse asset not found' });
      return true;
    });
    ctx.effect(unregPreauth);

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexpulse',
      matches: (method, pathname) =>
        (method === 'GET' &&
          (pathname === '/api/owner/summary' ||
            pathname === '/api/pulse/summary' ||
            pathname === '/api/pulse/proposals' ||
            pathname === '/api/sync/status')) ||
        (method === 'POST' &&
          (pathname === '/api/sync/trigger' ||
            /^\/api\/pulse\/proposals\/[^/]+\/approve$/.test(pathname) ||
            /^\/api\/pulse\/proposals\/[^/]+\/reject$/.test(pathname))),
      async handle(reqCtx) {
        const { method, pathname, req, reqUrl, res, db, session, defaultBranchId, defaultDeviceId, harness } =
          reqCtx;

        if (method === 'GET' && pathname === '/api/sync/status') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const actionData = executeRegisteredAction(
            'pulse.sync.status',
            { branch_id: branchId },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data as Record<string, unknown>;
          const syncEngine = reqCtx.getSyncEngine();
          const supabaseConfig = reqCtx.getSupabaseConfig();
          const counts = syncEngine.getOutboxCounts();
          const lastSyncedAt =
            typeof actionData['last_synced_at'] === 'string' ? actionData['last_synced_at'] : null;
          const snapshot = sanitizeSyncStatusSnapshot(
            supabaseConfig,
            counts,
            lastSyncedAt,
            reqCtx.getLastSyncError(),
          );
          reqCtx.sendJson(res, 200, {
            ok: true,
            ...actionData,
            ...snapshot,
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/sync/trigger') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const body = await reqCtx.readJsonBody(req);
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            (typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? body['branch_id'].trim()
              : undefined) ??
              session.branchId ??
              defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const triggerData = executeRegisteredAction(
            'pulse.sync.triggerNow',
            {
              branch_id: branchId,
              requeue_failed: body['requeue_failed'] !== false,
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
          const syncEngine = reqCtx.getSyncEngine();
          const syncReport = await syncEngine.syncOnce();
          reqCtx.setLastSyncError(
            syncReport.errors.length > 0 ? (syncReport.errors[0]?.error ?? null) : null,
          );
          const supabaseConfig = reqCtx.getSupabaseConfig();
          const counts = syncEngine.getOutboxCounts();
          const postActionStatus = executeRegisteredAction(
            'pulse.sync.status',
            { branch_id: branchId },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data as Record<string, unknown>;
          const lastSyncedAt =
            typeof postActionStatus['last_synced_at'] === 'string'
              ? postActionStatus['last_synced_at']
              : null;
          const snapshot = sanitizeSyncStatusSnapshot(
            supabaseConfig,
            counts,
            lastSyncedAt,
            reqCtx.getLastSyncError(),
          );
          const sanitizedSyncReport = {
            ...syncReport,
            errors: syncReport.errors.map((item) => ({
              ...item,
              error:
                supabaseConfig.configured && supabaseConfig.apiKey.length > 0
                  ? item.error.split(supabaseConfig.apiKey).join('[REDACTED]')
                  : item.error,
            })),
          };
          reqCtx.sendJson(res, 200, {
            ok: true,
            ...triggerData,
            ...postActionStatus,
            sync_report: sanitizedSyncReport,
            ...snapshot,
          });
          return;
        }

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
        const cloudTransport = reqCtx.runtime.resolveProvider<
          CloudSyncTransport & { getRecords?: () => StoredCloudSyncRecord[] }
        >('cloudSyncTransport');
        const syncReport = await syncEngine.syncOnce();
        reqCtx.setLastSyncError(
          syncReport.errors.length > 0 ? (syncReport.errors[0]?.error ?? null) : null,
        );
        const records =
          typeof cloudTransport.getRecords === 'function' ? cloudTransport.getRecords() : undefined;

        const summaryData = executeRegisteredAction(
          'pulse.owner.summary',
          {
            branch_id: branchId,
            include_all_branches: session.roleCode === 'owner',
            ...(records ? { cloud_records: records } : {}),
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
