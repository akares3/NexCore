import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeRegisteredAction } from '@nexcore/core';
import type { ReportDesignProposalRequest } from '@nexcore/nexpilot';
import {
  CUSTOM_REPORT_DATASETS,
  type CustomReportBlueprint,
  type RuntimePluginDefinition,
} from '@nexcore/plugin-harness';
import type { PluginRouteRegistry } from './route-context.js';

const REPORT_ID_TO_ACTION: Readonly<Record<string, string>> = {
  balance_sheet: 'reports.builtin.balanceSheet',
  gl_detail: 'reports.builtin.glDetail',
  ar_ap_aging: 'reports.builtin.aging',
  gross_profit: 'reports.builtin.grossProfit',
  stock_ledger: 'reports.builtin.stockLedger',
  pos_register: 'reports.builtin.posRegister',
};

export const nexreportsServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexreports',
  inject: ['http.routes', 'nexcore.plugin.nexbooks'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexreports',
      matches: (method, pathname) =>
        (method === 'GET' &&
          (pathname === '/api/reports/catalog' || pathname === '/api/reports/datasets')) ||
        (method === 'POST' &&
          (pathname === '/api/reports/run' ||
            pathname === '/api/reports/export' ||
            pathname === '/api/reports/custom/preview' ||
            pathname === '/api/reports/custom' ||
            pathname === '/api/nexpilot/reports/generate')) ||
        ((method === 'PUT' || method === 'DELETE') &&
          pathname.startsWith('/api/reports/custom/')),
      async handle(reqCtx) {
        const {
          method,
          pathname,
          req,
          res,
          reqUrl,
          db,
          session,
          defaultBranchId,
          defaultDeviceId,
          harness,
          reportCreator,
          reportsDir,
          enforceDeveloperPin,
          allowLegacyTestBypass,
        } = reqCtx;

        reqCtx.requireRole(session.roleCode, ['owner', 'accountant', 'manager']);

        if (method === 'GET' && pathname === '/api/reports/datasets') {
          reqCtx.sendJson(res, 200, {
            ok: true,
            datasets: Object.values(CUSTOM_REPORT_DATASETS),
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/reports/catalog') {
          const requestedBranch = reqUrl.searchParams.get('branch_id')?.trim();
          const effectiveBranch =
            requestedBranch === 'all' && (session.roleCode === 'owner' || session.roleCode === 'accountant')
              ? 'all'
              : reqCtx.resolveEffectiveBranchId(
                  db,
                  requestedBranch ?? session.branchId ?? defaultBranchId,
                );
          if (effectiveBranch !== 'all') {
            reqCtx.assertBranchAccess(session, effectiveBranch);
          }
          const guardBranch = effectiveBranch === 'all' ? defaultBranchId : effectiveBranch;
          const catalogRes = executeRegisteredAction(
            'reports.catalog.list',
            { branch_id: effectiveBranch, reports_dir: reportsDir },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, guardBranch, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId: guardBranch,
            },
          ).data as { branch_id: string; reports: unknown[] };

          reqCtx.sendJson(res, 200, { ok: true, ...catalogRes });
          return;
        }

        const body =
          method === 'DELETE' ? ({} as Record<string, unknown>) : await reqCtx.readJsonBody(req);

        const resolveTargetBranch = (filters: Record<string, unknown>): string => {
          const rawBranch =
            typeof filters['branch_id'] === 'string' && filters['branch_id'].trim()
              ? filters['branch_id'].trim()
              : typeof body['branch_id'] === 'string' && body['branch_id'].trim()
                ? body['branch_id'].trim()
                : undefined;
          if (rawBranch === 'all') {
            if (session.roleCode === 'manager') {
              reqCtx.assertBranchAccess(session, '__cross_branch__');
            }
            return 'all';
          }
          const eff = reqCtx.resolveEffectiveBranchId(
            db,
            rawBranch ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, eff);
          return eff;
        };

        if (method === 'POST' && pathname === '/api/reports/run') {
          const reportId = typeof body['report_id'] === 'string' ? body['report_id'].trim() : '';
          if (!reportId) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'report_id is required' });
            return;
          }
          const filters =
            typeof body['filters'] === 'object' && body['filters'] !== null && !Array.isArray(body['filters'])
              ? { ...(body['filters'] as Record<string, unknown>) }
              : {};
          const effectiveBranch = resolveTargetBranch(filters);
          filters['branch_id'] = effectiveBranch;
          const guardBranch = effectiveBranch === 'all' ? defaultBranchId : effectiveBranch;
          const deviceId = reqCtx.resolveBranchDeviceId(db, guardBranch, defaultDeviceId);

          const builtinAction = REPORT_ID_TO_ACTION[reportId];
          const reportResult = builtinAction
            ? executeRegisteredAction(builtinAction, filters, {
                db,
                actorType: 'user',
                actorId: session.userId,
                deviceId,
                enforcePluginEntitlements: true,
                branchId: guardBranch,
              }).data
            : executeRegisteredAction(
                'reports.custom.run',
                {
                  report_id: reportId,
                  filters,
                  reports_dir: reportsDir,
                },
                {
                  db,
                  actorType: 'user',
                  actorId: session.userId,
                  deviceId,
                  enforcePluginEntitlements: true,
                  branchId: guardBranch,
                },
              ).data;

          reqCtx.sendJson(res, 200, { ok: true, report: reportResult });
          return;
        }

        if (method === 'POST' && pathname === '/api/reports/export') {
          const reportId = typeof body['report_id'] === 'string' ? body['report_id'].trim() : '';
          const format = body['format'] === 'csv' ? 'csv' : 'xlsx';
          if (!reportId) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'report_id is required' });
            return;
          }
          const filters =
            typeof body['filters'] === 'object' && body['filters'] !== null && !Array.isArray(body['filters'])
              ? { ...(body['filters'] as Record<string, unknown>) }
              : {};
          const effectiveBranch = resolveTargetBranch(filters);
          filters['branch_id'] = effectiveBranch;
          const guardBranch = effectiveBranch === 'all' ? defaultBranchId : effectiveBranch;
          const tmpFile = path.join(os.tmpdir(), `nexcore-rep-${crypto.randomUUID()}.${format}`);

          try {
            const exportRes = executeRegisteredAction(
              'reports.export.generate',
              {
                report_id: reportId,
                format,
                filters,
                reports_dir: reportsDir,
                output_path: tmpFile,
              },
              {
                db,
                actorType: 'user',
                actorId: session.userId,
                deviceId: reqCtx.resolveBranchDeviceId(db, guardBranch, defaultDeviceId),
                enforcePluginEntitlements: true,
                branchId: guardBranch,
              },
            ).data as { file_path: string };

            const bytes = fs.readFileSync(exportRes.file_path);
            const safeRep = reqCtx.sanitizeFilenameSegment(reportId);
            const safeBranch = reqCtx.sanitizeFilenameSegment(effectiveBranch);
            res.writeHead(200, {
              'Content-Type':
                format === 'xlsx'
                  ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                  : 'text/csv; charset=utf-8',
              'Content-Disposition': `attachment; filename="nexreport-${safeRep}-${safeBranch}.${format}"`,
              'Cache-Control': 'no-store',
            });
            res.end(bytes);
          } finally {
            if (fs.existsSync(tmpFile)) {
              fs.rmSync(tmpFile, { force: true });
            }
          }
          return;
        }

        if (method === 'POST' && pathname === '/api/reports/custom/preview') {
          const filters =
            typeof body['filters'] === 'object' && body['filters'] !== null && !Array.isArray(body['filters'])
              ? { ...(body['filters'] as Record<string, unknown>) }
              : {};
          const effectiveBranch = resolveTargetBranch(filters);
          filters['branch_id'] = effectiveBranch;
          const guardBranch = effectiveBranch === 'all' ? defaultBranchId : effectiveBranch;
          const result = executeRegisteredAction(
            'reports.custom.run',
            {
              blueprint: body['blueprint'],
              filters,
              reports_dir: reportsDir,
            },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, guardBranch, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId: guardBranch,
            },
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, report: result });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/reports/generate') {
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? body['branch_id'].trim()
              : session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          if (!harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexpilot')) {
            reqCtx.sendJson(res, 403, {
              ok: false,
              code: 'PLUGIN_DISABLED',
              plugin_id: 'nexcore.plugin.nexpilot',
              branch_id: branchId,
              error: `PLUGIN_DISABLED: plugin 'NexPilot' (nexcore.plugin.nexpilot) is disabled for branch '${branchId}'`,
            });
            return;
          }

          const reqPayload =
            typeof body['request'] === 'object' && body['request'] !== null && !Array.isArray(body['request'])
              ? (body['request'] as ReportDesignProposalRequest)
              : (body as unknown as ReportDesignProposalRequest);
          const proposal = reportCreator.designBlueprintProposal(reqPayload);

          let saved: CustomReportBlueprint | null = null;
          if (body['save'] === true) {
            const developerPin =
              typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
            saved = await reportCreator.saveReportWithDeveloperPin({
              blueprint: proposal.blueprint,
              branchId,
              actorId: session.userId,
              developerPin,
              allowTestBypass: allowLegacyTestBypass || !enforceDeveloperPin,
            });
          }

          reqCtx.sendJson(res, 200, {
            ok: true,
            proposal,
            saved,
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/reports/custom') {
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? body['branch_id'].trim()
              : session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const developerPin =
            typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
          const saved = await reportCreator.saveReportWithDeveloperPin({
            blueprint: body['blueprint'] ?? body,
            branchId,
            actorId: session.userId,
            developerPin,
            allowTestBypass: allowLegacyTestBypass || !enforceDeveloperPin,
          });
          reqCtx.sendJson(res, 200, { ok: true, report: saved });
          return;
        }

        if (method === 'PUT' && pathname.startsWith('/api/reports/custom/')) {
          const reportId = decodeURIComponent(pathname.slice('/api/reports/custom/'.length)).trim();
          if (!reportId) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'report_id is required' });
            return;
          }
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? body['branch_id'].trim()
              : session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const developerPin =
            typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
          const rawBp =
            typeof body['blueprint'] === 'object' && body['blueprint'] !== null && !Array.isArray(body['blueprint'])
              ? { ...(body['blueprint'] as Record<string, unknown>), id: reportId }
              : { ...body, id: reportId };
          const saved = await reportCreator.saveReportWithDeveloperPin({
            blueprint: rawBp,
            branchId,
            actorId: session.userId,
            developerPin,
            allowTestBypass: allowLegacyTestBypass || !enforceDeveloperPin,
          });
          reqCtx.sendJson(res, 200, { ok: true, report: saved });
          return;
        }

        if (method === 'DELETE' && pathname.startsWith('/api/reports/custom/')) {
          const reportId = decodeURIComponent(pathname.slice('/api/reports/custom/'.length)).trim();
          if (!reportId) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'report_id is required' });
            return;
          }
          const bodyOrQuery: Record<string, unknown> = await reqCtx
            .readJsonBody(req)
            .catch(() => ({}));
          const developerPin =
            (typeof bodyOrQuery['developer_pin'] === 'string'
              ? bodyOrQuery['developer_pin'].trim()
              : reqUrl.searchParams.get('developer_pin')?.trim()) || undefined;
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            session.branchId ?? defaultBranchId,
          );
          const deleted = await reportCreator.deleteReportWithDeveloperPin({
            reportId,
            branchId,
            actorId: session.userId,
            developerPin,
            allowTestBypass: allowLegacyTestBypass || !enforceDeveloperPin,
          });
          reqCtx.sendJson(res, deleted ? 200 : 404, {
            ok: deleted,
            report_id: reportId,
          });
        }
      },
    });

    ctx.effect(unreg);
  },
};
