import { assertBranchExists, executeRegisteredAction, resolveBranchIdFromPayload } from '@nexcore/core';
import { isV27SchemaApplied } from '@nexcore/database';
import type { RuntimePluginDefinition } from '@nexcore/plugin-harness';
import type { PluginRouteRegistry } from './route-context.js';

export const nexcustodyServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexcustody',
  inject: ['http.routes', 'nexcore.plugin.nexbooks'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexcustody',
      matches: (method, pathname) =>
        (method === 'GET' &&
          (pathname === '/api/custody/summary' ||
            pathname === '/api/custody/wallets' ||
            pathname === '/api/custody/revenue-sources' ||
            pathname === '/api/custody/transactions' ||
            pathname === '/api/custody/reports/settlement')) ||
        (method === 'POST' &&
          (pathname === '/api/custody/wallets' ||
            pathname === '/api/custody/revenue-sources' ||
            pathname === '/api/custody/transfers' ||
            pathname === '/api/custody/spend' ||
            pathname === '/api/custody/advances/recover' ||
            pathname === '/api/custody/revenues' ||
            pathname === '/api/custody/owner-financing' ||
            (pathname.startsWith('/api/custody/transactions/') &&
              pathname.endsWith('/cancel')))) ||
        (method === 'PUT' &&
          (pathname.startsWith('/api/custody/wallets/') ||
            pathname.startsWith('/api/custody/revenue-sources/'))),
      async resolveBranchId(reqCtx) {
        const { method, pathname, req, reqUrl, db, session, defaultBranchId } = reqCtx;
        const body = method === 'GET' ? ({} as Record<string, unknown>) : await reqCtx.readJsonBody(req);
        const rawPayload: Record<string, unknown> = { ...body };
        if (pathname.startsWith('/api/custody/wallets/')) {
          rawPayload['wallet_id'] = decodeURIComponent(pathname.slice('/api/custody/wallets/'.length)).trim();
        } else if (pathname.startsWith('/api/custody/revenue-sources/')) {
          rawPayload['revenue_source_id'] = decodeURIComponent(
            pathname.slice('/api/custody/revenue-sources/'.length),
          ).trim();
        } else if (
          pathname.startsWith('/api/custody/transactions/') &&
          pathname.endsWith('/cancel')
        ) {
          rawPayload['tx_id'] = decodeURIComponent(
            pathname.slice('/api/custody/transactions/'.length, -'/cancel'.length),
          ).trim();
        } else if (reqUrl.searchParams.get('wallet_id')) {
          rawPayload['wallet_id'] = reqUrl.searchParams.get('wallet_id')!.trim();
        }

        const resolvedEntityBranch = isV27SchemaApplied(db)
          ? resolveBranchIdFromPayload(db, { ...rawPayload, branch_id: undefined })
          : null;
        const explicitBranch =
          reqUrl.searchParams.get('branch_id')?.trim() ||
          (typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : null);
        if (explicitBranch) {
          reqCtx.assertBranchAccess(session, explicitBranch);
          assertBranchExists(db, explicitBranch);
        }
        if (explicitBranch && resolvedEntityBranch && explicitBranch !== resolvedEntityBranch) {
          throw new Error(
            `CROSS_BRANCH: target custody entity belongs to '${resolvedEntityBranch}', not '${explicitBranch}'`,
          );
        }
        if (resolvedEntityBranch) {
          return assertBranchExists(db, resolvedEntityBranch);
        }
        if (explicitBranch) {
          return explicitBranch;
        }
        return reqCtx.resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
      },
      async handle(reqCtx) {
        const {
          method,
          pathname,
          req,
          reqUrl,
          res,
          db,
          session,
          defaultBranchId,
          defaultDeviceId,
        } = reqCtx;

        reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);

        const body =
          method === 'GET' ? ({} as Record<string, unknown>) : await reqCtx.readJsonBody(req);

        const rawBranch =
          reqUrl.searchParams.get('branch_id')?.trim() ||
          (typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : undefined);

        const branchId = rawBranch
          ? assertBranchExists(db, rawBranch)
          : reqCtx.resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
        reqCtx.assertBranchAccess(session, branchId);
        const deviceId = reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId);

        const execCtx = {
          db,
          actorType: 'user' as const,
          actorId: session.userId,
          deviceId,
          enforcePluginEntitlements: true,
          branchId,
        };

        if (method === 'GET' && pathname === '/api/custody/summary') {
          const data = executeRegisteredAction(
            'custody.summary.read',
            {
              branch_id: branchId,
              from_date: reqUrl.searchParams.get('from_date') ?? undefined,
              to_date: reqUrl.searchParams.get('to_date') ?? undefined,
            },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(data as Record<string, unknown>) });
          return;
        }

        if (method === 'GET' && pathname === '/api/custody/wallets') {
          const data = executeRegisteredAction(
            'custody.wallet.list',
            {
              branch_id: branchId,
              include_inactive: reqUrl.searchParams.get('include_inactive') === '1',
            },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(data as Record<string, unknown>) });
          return;
        }

        if (method === 'POST' && pathname === '/api/custody/wallets') {
          const data = executeRegisteredAction(
            'custody.wallet.create',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, wallet: data });
          return;
        }

        if (method === 'PUT' && pathname.startsWith('/api/custody/wallets/')) {
          const walletId = decodeURIComponent(
            pathname.slice('/api/custody/wallets/'.length),
          ).trim();
          const data = executeRegisteredAction(
            'custody.wallet.update',
            { ...body, wallet_id: walletId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, wallet: data });
          return;
        }

        if (method === 'GET' && pathname === '/api/custody/revenue-sources') {
          const data = executeRegisteredAction(
            'custody.revenueSource.list',
            {
              branch_id: branchId,
              include_inactive: reqUrl.searchParams.get('include_inactive') === '1',
            },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(data as Record<string, unknown>) });
          return;
        }

        if (method === 'POST' && pathname === '/api/custody/revenue-sources') {
          const data = executeRegisteredAction(
            'custody.revenueSource.create',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, revenue_source: data });
          return;
        }

        if (method === 'PUT' && pathname.startsWith('/api/custody/revenue-sources/')) {
          const rsId = decodeURIComponent(
            pathname.slice('/api/custody/revenue-sources/'.length),
          ).trim();
          const data = executeRegisteredAction(
            'custody.revenueSource.update',
            { ...body, revenue_source_id: rsId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, revenue_source: data });
          return;
        }

        if (method === 'POST' && pathname === '/api/custody/transfers') {
          const data = executeRegisteredAction(
            'custody.transfer.record',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, transaction: data });
          return;
        }

        if (method === 'POST' && pathname === '/api/custody/spend') {
          const data = executeRegisteredAction(
            'custody.spend.record',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, transaction: data });
          return;
        }

        if (method === 'POST' && pathname === '/api/custody/advances/recover') {
          const data = executeRegisteredAction(
            'custody.advance.recover',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, transaction: data });
          return;
        }

        if (method === 'POST' && pathname === '/api/custody/revenues') {
          const data = executeRegisteredAction(
            'custody.revenue.record',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, transaction: data });
          return;
        }

        if (method === 'POST' && pathname === '/api/custody/owner-financing') {
          const data = executeRegisteredAction(
            'custody.ownerFinancing.record',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, transaction: data });
          return;
        }

        if (method === 'GET' && pathname === '/api/custody/transactions') {
          const data = executeRegisteredAction(
            'custody.transaction.list',
            {
              branch_id: branchId,
              wallet_id: reqUrl.searchParams.get('wallet_id') ?? undefined,
              tx_type: reqUrl.searchParams.get('tx_type') ?? undefined,
              from_date: reqUrl.searchParams.get('from_date') ?? undefined,
              to_date: reqUrl.searchParams.get('to_date') ?? undefined,
              include_cancelled: reqUrl.searchParams.get('include_cancelled') !== '0',
            },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(data as Record<string, unknown>) });
          return;
        }

        if (
          method === 'POST' &&
          pathname.startsWith('/api/custody/transactions/') &&
          pathname.endsWith('/cancel')
        ) {
          const txId = decodeURIComponent(
            pathname.slice('/api/custody/transactions/'.length, -'/cancel'.length),
          ).trim();
          const data = executeRegisteredAction(
            'custody.transaction.cancel',
            { ...body, tx_id: txId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, transaction: data });
          return;
        }

        if (method === 'GET' && pathname === '/api/custody/reports/settlement') {
          const walletId = reqUrl.searchParams.get('wallet_id')?.trim();
          if (!walletId) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'wallet_id is required' });
            return;
          }
          const data = executeRegisteredAction(
            'custody.report.settlement',
            {
              wallet_id: walletId,
              from_date: reqUrl.searchParams.get('from_date') ?? undefined,
              to_date: reqUrl.searchParams.get('to_date') ?? undefined,
            },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, settlement: data });
        }
      },
    });

    ctx.effect(unreg);
  },
};
