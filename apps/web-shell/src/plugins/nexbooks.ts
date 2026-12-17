import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertBranchExists, executeRegisteredAction, resolveBranchIdFromPayload } from '@nexcore/core';
import { isV27SchemaApplied } from '@nexcore/database';
import type { RuntimePluginDefinition } from '@nexcore/plugin-harness';
import type { BootstrapEnrichContext, PluginRouteRegistry } from './route-context.js';

export const nexbooksServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexbooks',
  inject: ['http.routes'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');

    const unregBootstrap = ctx.on<[BootstrapEnrichContext]>('bootstrap.enrich', (enrichCtx) => {
      const enabled = enrichCtx.harness.isPluginEnabled(
        enrichCtx.db,
        enrichCtx.branchId,
        'nexcore.plugin.nexbooks',
      );
      if (!enabled) {
        enrichCtx.payload['expense_categories'] = [];
        enrichCtx.payload['accounts'] = [];
        enrichCtx.payload['cost_centers'] = [];
        enrichCtx.payload['fiscal_years'] = [];
        return;
      }
      const expenseCategories = enrichCtx.db
        .prepare(
          `SELECT ec.id, ec.name, ec.account_id, a.code AS account_code, a.name AS account_name
           FROM expense_categories ec
           JOIN accounts a ON a.id = ec.account_id
           WHERE ec.is_active = 1
           ORDER BY ec.name ASC`,
        )
        .all() as unknown as Array<Record<string, unknown>>;
      const accounts = enrichCtx.db
        .prepare(
          `SELECT id, code, name, account_type, system_role, parent_account_id, is_group
           FROM accounts
           WHERE is_active = 1
           ORDER BY code ASC`,
        )
        .all() as unknown as Array<Record<string, unknown>>;
      const costCenters = enrichCtx.db
        .prepare(
          `SELECT id, branch_id, code, name, parent_cost_center_id, is_group, is_default, is_active
           FROM cost_centers
           WHERE is_active = 1
           ORDER BY is_group DESC, code ASC`,
        )
        .all() as unknown as Array<Record<string, unknown>>;
      const fiscalYears = enrichCtx.db
        .prepare(
          `SELECT id, name, year_start_date, year_end_date, is_short_year, status, is_default
           FROM fiscal_years
           ORDER BY year_start_date DESC`,
        )
        .all() as unknown as Array<Record<string, unknown>>;
      enrichCtx.payload['expense_categories'] = expenseCategories;
      enrichCtx.payload['accounts'] = accounts;
      enrichCtx.payload['cost_centers'] = costCenters;
      enrichCtx.payload['fiscal_years'] = fiscalYears;
    });
    ctx.effect(unregBootstrap);

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexbooks',
      matches: (method, pathname) =>
        (method === 'GET' &&
          (pathname === '/api/accounting/overview' ||
            pathname === '/api/accounting/export' ||
            pathname === '/api/accounting/backoffice-expenses' ||
            pathname === '/api/accounting/supplier-bills' ||
            pathname === '/api/accounting/fixed-assets' ||
            pathname === '/api/accounting/branch-cutoff')) ||
        (method === 'POST' &&
          (pathname === '/api/accounting/ledger-preview' ||
            pathname === '/api/accounting/backoffice-expenses' ||
            (pathname.startsWith('/api/accounting/backoffice-expenses/') &&
              (pathname.endsWith('/submit') ||
                pathname.endsWith('/cancel') ||
                pathname.endsWith('/amend'))) ||
            pathname === '/api/accounting/supplier-bills' ||
            (pathname.startsWith('/api/accounting/supplier-bills/') &&
              (pathname.endsWith('/submit') ||
                pathname.endsWith('/cancel') ||
                pathname.endsWith('/amend'))) ||
            pathname === '/api/accounting/fixed-assets' ||
            (pathname.startsWith('/api/accounting/fixed-assets/') &&
              pathname.endsWith('/dispose')) ||
            pathname === '/api/accounting/branch-cutoff')) ||
        (method === 'PUT' && pathname === '/api/accounting/branch-cutoff'),
      async resolveBranchId(reqCtx) {
        const { method, pathname, req, reqUrl, db, session, defaultBranchId } = reqCtx;
        const body = method === 'GET' ? ({} as Record<string, unknown>) : await reqCtx.readJsonBody(req);
        const rawPayload: Record<string, unknown> = { ...body };
        if (pathname.startsWith('/api/accounting/backoffice-expenses/')) {
          rawPayload['backoffice_expense_id'] = decodeURIComponent(
            pathname.slice('/api/accounting/backoffice-expenses/'.length).split('/')[0] ?? '',
          ).trim();
        } else if (pathname.startsWith('/api/accounting/supplier-bills/')) {
          rawPayload['supplier_bill_id'] = decodeURIComponent(
            pathname.slice('/api/accounting/supplier-bills/'.length).split('/')[0] ?? '',
          ).trim();
        } else if (
          pathname.startsWith('/api/accounting/fixed-assets/') &&
          pathname.endsWith('/dispose')
        ) {
          rawPayload['fixed_asset_id'] = decodeURIComponent(
            pathname.slice('/api/accounting/fixed-assets/'.length, -'/dispose'.length),
          ).trim();
        }
        const resolvedEntityBranch = isV27SchemaApplied(db)
          ? resolveBranchIdFromPayload(db, { ...rawPayload, branch_id: undefined })
          : null;
        const nestedPayloadObj =
          typeof body['payload'] === 'object' && body['payload'] !== null && !Array.isArray(body['payload'])
            ? (body['payload'] as Record<string, unknown>)
            : null;
        const explicitBranch =
          reqUrl.searchParams.get('branch_id')?.trim() ||
          (typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : nestedPayloadObj &&
                typeof nestedPayloadObj['branch_id'] === 'string' &&
                nestedPayloadObj['branch_id'].trim()
              ? nestedPayloadObj['branch_id'].trim()
              : null);
        if (explicitBranch) {
          reqCtx.assertBranchAccess(session, explicitBranch);
          assertBranchExists(db, explicitBranch);
        }
        if (explicitBranch && resolvedEntityBranch && explicitBranch !== resolvedEntityBranch) {
          throw new Error(
            `CROSS_BRANCH: target accounting entity belongs to '${resolvedEntityBranch}', not '${explicitBranch}'`,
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
        const { method, pathname, req, reqUrl, res, db, session, defaultBranchId, defaultDeviceId } = reqCtx;
        reqCtx.requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        if (method === 'POST' && pathname === '/api/accounting/ledger-preview') {
          const body = await reqCtx.readJsonBody(req);
          const payloadObj =
            typeof body['payload'] === 'object' && body['payload'] !== null && !Array.isArray(body['payload'])
              ? (body['payload'] as Record<string, unknown>)
              : {};
          const targetBranch =
            typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? reqCtx.resolveEffectiveBranchId(db, body['branch_id'].trim())
              : typeof payloadObj['branch_id'] === 'string' && payloadObj['branch_id'].trim()
                ? reqCtx.resolveEffectiveBranchId(db, payloadObj['branch_id'].trim())
                : reqCtx.resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
          reqCtx.assertBranchAccess(session, targetBranch);
          const deviceId = reqCtx.resolveBranchDeviceId(db, targetBranch, defaultDeviceId);

          const preview = executeRegisteredAction(
            'accounting.ledgerPreview',
            {
              target_action: body['target_action'],
              payload: payloadObj,
              branch_id: targetBranch,
            },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId,
              enforcePluginEntitlements: true,
              branchId: targetBranch,
            },
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, preview });
          return;
        }
        const queryBranch = reqUrl.searchParams.get('branch_id')?.trim() || null;
        const branchId = queryBranch
          ? assertBranchExists(db, queryBranch)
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

        if (method === 'GET' && pathname === '/api/accounting/backoffice-expenses') {
          const data = executeRegisteredAction(
            'accounting.backofficeExpense.list',
            { branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(data as Record<string, unknown>) });
          return;
        }
        if (method === 'POST' && pathname === '/api/accounting/backoffice-expenses') {
          const body = await reqCtx.readJsonBody(req);
          const data = executeRegisteredAction(
            'accounting.backofficeExpense.create',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, expense: data });
          return;
        }
        if (method === 'POST' && pathname.startsWith('/api/accounting/backoffice-expenses/')) {
          const body = await reqCtx.readJsonBody(req);
          const parts = pathname.slice('/api/accounting/backoffice-expenses/'.length).split('/');
          const expenseId = decodeURIComponent(parts[0] ?? '').trim();
          const op = parts[1];
          if (op !== 'submit' && op !== 'cancel' && op !== 'amend') {
            reqCtx.sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
            return;
          }
          const actionName =
            op === 'submit'
              ? 'accounting.backofficeExpense.submit'
              : op === 'cancel'
                ? 'accounting.backofficeExpense.cancel'
                : 'accounting.backofficeExpense.amend';
          const data = executeRegisteredAction(
            actionName,
            { ...body, backoffice_expense_id: expenseId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, expense: data });
          return;
        }

        if (method === 'GET' && pathname === '/api/accounting/supplier-bills') {
          const data = executeRegisteredAction(
            'accounting.supplierBill.list',
            {
              branch_id: branchId,
              supplier_id: reqUrl.searchParams.get('supplier_id') ?? undefined,
            },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(data as Record<string, unknown>) });
          return;
        }
        if (method === 'POST' && pathname === '/api/accounting/supplier-bills') {
          const body = await reqCtx.readJsonBody(req);
          const data = executeRegisteredAction(
            'accounting.supplierBill.create',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, supplier_bill: data });
          return;
        }
        if (method === 'POST' && pathname.startsWith('/api/accounting/supplier-bills/')) {
          const body = await reqCtx.readJsonBody(req);
          const parts = pathname.slice('/api/accounting/supplier-bills/'.length).split('/');
          const billId = decodeURIComponent(parts[0] ?? '').trim();
          const op = parts[1];
          if (op !== 'submit' && op !== 'cancel' && op !== 'amend') {
            reqCtx.sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
            return;
          }
          const actionName =
            op === 'submit'
              ? 'accounting.supplierBill.submit'
              : op === 'cancel'
                ? 'accounting.supplierBill.cancel'
                : 'accounting.supplierBill.amend';
          const data = executeRegisteredAction(
            actionName,
            { ...body, supplier_bill_id: billId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, supplier_bill: data });
          return;
        }

        if (method === 'GET' && pathname === '/api/accounting/fixed-assets') {
          const data = executeRegisteredAction(
            'accounting.fixedAsset.list',
            { branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(data as Record<string, unknown>) });
          return;
        }
        if (method === 'POST' && pathname === '/api/accounting/fixed-assets') {
          const body = await reqCtx.readJsonBody(req);
          const data = executeRegisteredAction(
            'accounting.fixedAsset.register',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 201, { ok: true, fixed_asset: data });
          return;
        }
        if (
          method === 'POST' &&
          pathname.startsWith('/api/accounting/fixed-assets/') &&
          pathname.endsWith('/dispose')
        ) {
          const assetId = decodeURIComponent(
            pathname.slice('/api/accounting/fixed-assets/'.length, -'/dispose'.length),
          ).trim();
          const body = await reqCtx.readJsonBody(req);
          const data = executeRegisteredAction(
            'accounting.fixedAsset.dispose',
            { ...body, fixed_asset_id: assetId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, fixed_asset: data });
          return;
        }

        if (method === 'GET' && pathname === '/api/accounting/branch-cutoff') {
          const data = executeRegisteredAction(
            'accounting.branchCutoff.get',
            { branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(data as Record<string, unknown>) });
          return;
        }
        if ((method === 'POST' || method === 'PUT') && pathname === '/api/accounting/branch-cutoff') {
          const body = await reqCtx.readJsonBody(req);
          const data = executeRegisteredAction(
            'accounting.branchCutoff.set',
            { ...body, branch_id: branchId },
            execCtx,
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, ...(data as Record<string, unknown>) });
          return;
        }

        if (pathname === '/api/accounting/overview') {
          const now = new Date();
          const todayStr = now.toISOString().slice(0, 10);
          const monthStartStr = `${todayStr.slice(0, 7)}-01`;
          const fromDate = reqUrl.searchParams.get('from_date') ?? monthStartStr;
          const toDate = reqUrl.searchParams.get('to_date') ?? todayStr;
          const yearParam = Number.parseInt(reqUrl.searchParams.get('year') ?? todayStr.slice(0, 4), 10);
          const monthParam = Number.parseInt(reqUrl.searchParams.get('month') ?? todayStr.slice(5, 7), 10);
          const year = Number.isInteger(yearParam) && yearParam >= 2020 ? yearParam : now.getUTCFullYear();
          const month =
            Number.isInteger(monthParam) && monthParam >= 1 && monthParam <= 12
              ? monthParam
              : now.getUTCMonth() + 1;

          const overview = executeRegisteredAction(
            'accounting.overview.read',
            { branch_id: branchId, from_date: fromDate, to_date: toDate, year, month },
            { db, actorType: 'user', actorId: session.userId, deviceId, enforcePluginEntitlements: true, branchId },
          ).data as Record<string, unknown>;

          reqCtx.sendJson(res, 200, {
            ok: true,
            ...overview,
          });
          return;
        }

        // GET /api/accounting/export
        const todayStr = new Date().toISOString().slice(0, 10);
        const fromDate = reqUrl.searchParams.get('from_date') ?? `${todayStr.slice(0, 7)}-01`;
        const toDate = reqUrl.searchParams.get('to_date') ?? todayStr;
        const formatRaw = reqUrl.searchParams.get('format') ?? 'xlsx';
        const format = formatRaw === 'csv' ? 'csv' : 'xlsx';
        const tmpFile = path.join(os.tmpdir(), `nexcore-export-${crypto.randomUUID()}.${format}`);

        try {
          const exportRes = executeRegisteredAction(
            'accounting.reports.dailyExport',
            {
              branch_id: branchId,
              from_date: fromDate,
              to_date: toDate,
              format,
              output_path: tmpFile,
            },
            { db, actorType: 'user', actorId: session.userId, deviceId, enforcePluginEntitlements: true, branchId },
          ).data as { file_path: string };

          const bytes = fs.readFileSync(exportRes.file_path);
          const safeBranch = reqCtx.sanitizeFilenameSegment(branchId);
          const safeFrom = reqCtx.sanitizeFilenameSegment(fromDate);
          const safeTo = reqCtx.sanitizeFilenameSegment(toDate);
          res.writeHead(200, {
            'Content-Type':
              format === 'xlsx'
                ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="nexcore-ledger-${safeBranch}-${safeFrom}_${safeTo}.${format}"`,
            'Cache-Control': 'no-store',
          });
          res.end(bytes);
        } finally {
          if (fs.existsSync(tmpFile)) {
            fs.rmSync(tmpFile, { force: true });
          }
        }
      },
    });

    ctx.effect(unreg);
  },
};
