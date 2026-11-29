import type { NexPilotProviderRegistry, PluginCreatorRequest } from '@nexcore/nexpilot';
import {
  approveAndExecuteProposal,
  createDryRunProposal,
  listProposals,
  rejectProposal,
  type RuntimePluginDefinition,
} from '@nexcore/plugin-harness';
import type { PluginRouteRegistry } from './route-context.js';

export const nexpilotServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexpilot',
  inject: ['http.routes'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexpilot',
      matches: (method, pathname) =>
        (method === 'GET' && (pathname === '/api/nexpilot/agents' || pathname === '/api/proposals')) ||
        (method === 'POST' &&
          (pathname === '/api/nexpilot/agents/connect' ||
            pathname === '/api/nexpilot/agents/disconnect' ||
            pathname === '/api/nexpilot/creator/preview' ||
            pathname === '/api/nexpilot/creator/build' ||
            pathname === '/api/proposals/create' ||
            pathname === '/api/proposals/approve' ||
            pathname === '/api/proposals/reject')),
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
          agentScanner,
          autoConnector,
          pluginCreator,
          enforceDeveloperPin,
          allowLegacyTestBypass,
        } = reqCtx;

        const filterVisibleConnections = (
          conns: ReturnType<typeof autoConnector.listConnections>,
        ) =>
          session.roleCode === 'owner'
            ? conns
            : conns.filter(
                (c) => !c.all_branches && (!session.branchId || c.branch_id === session.branchId),
              );

        if (method === 'GET' && pathname === '/api/nexpilot/agents') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const probe = reqUrl.searchParams.get('probe') === '1';
          const agents = agentScanner.scanAll({ probeVersion: probe });
          const connections = filterVisibleConnections(autoConnector.listConnections(db));
          const providerRegistry =
            reqCtx.runtime.resolveProvider<NexPilotProviderRegistry>('nexpilotProvider');
          reqCtx.sendJson(res, 200, {
            ok: true,
            agents,
            connections,
            provider_count: providerRegistry.list().length,
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/agents/connect') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const body = await reqCtx.readJsonBody(req);
          const agentIdRaw = typeof body['agent_id'] === 'string' ? body['agent_id'].trim() : '';
          if (
            agentIdRaw !== 'claude' &&
            agentIdRaw !== 'codex' &&
            agentIdRaw !== 'gemini' &&
            agentIdRaw !== 'opencode' &&
            agentIdRaw !== 'agy'
          ) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'Unsupported agent_id for auto-connect' });
            return;
          }
          const allBranches = body['all_branches'] === true;
          if (allBranches && session.roleCode !== 'owner') {
            reqCtx.sendJson(res, 403, {
              ok: false,
              error: 'OWNER_ROLE_REQUIRED_FOR_ALL_BRANCHES',
            });
            return;
          }
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? body['branch_id'].trim()
              : defaultBranchId,
          );
          if (session.roleCode !== 'owner' && session.branchId && branchId !== session.branchId) {
            reqCtx.sendJson(res, 403, {
              ok: false,
              error: 'CROSS_BRANCH_CONNECT_DENIED',
            });
            return;
          }
          const existingConn = autoConnector.getConnection(db, agentIdRaw);
          if (
            session.roleCode !== 'owner' &&
            existingConn &&
            (existingConn.all_branches || (session.branchId && existingConn.branch_id !== session.branchId))
          ) {
            reqCtx.sendJson(res, 403, {
              ok: false,
              error: 'CROSS_BRANCH_CONNECT_DENIED',
            });
            return;
          }
          const deviceId =
            typeof body['device_id'] === 'string' && body['device_id'].trim()
              ? body['device_id'].trim()
              : reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId);

          const connection = autoConnector.connectAgent(db, {
            agentId: agentIdRaw,
            branchId,
            allBranches,
            issuerUserId: session.userId,
            deviceId,
          });
          reqCtx.sendJson(res, 200, {
            ok: true,
            connection,
            connections: filterVisibleConnections(autoConnector.listConnections(db)),
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/agents/disconnect') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const body = await reqCtx.readJsonBody(req);
          const agentIdRaw = typeof body['agent_id'] === 'string' ? body['agent_id'].trim() : '';
          if (
            agentIdRaw !== 'claude' &&
            agentIdRaw !== 'codex' &&
            agentIdRaw !== 'gemini' &&
            agentIdRaw !== 'opencode' &&
            agentIdRaw !== 'agy'
          ) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'Unsupported agent_id' });
            return;
          }
          const existingConn = autoConnector.getConnection(db, agentIdRaw);
          if (
            session.roleCode !== 'owner' &&
            existingConn &&
            (existingConn.all_branches || (session.branchId && existingConn.branch_id !== session.branchId))
          ) {
            reqCtx.sendJson(res, 403, {
              ok: false,
              error: 'CROSS_BRANCH_DISCONNECT_DENIED',
            });
            return;
          }
          const deviceId = reqCtx.resolveBranchDeviceId(db, defaultBranchId, defaultDeviceId);
          const result = autoConnector.disconnectAgent(db, {
            agentId: agentIdRaw,
            actorUserId: session.userId,
            deviceId,
            reason:
              typeof body['reason'] === 'string' && body['reason'].trim()
                ? body['reason'].trim()
                : 'nexpilot_ui_disconnect',
          });
          reqCtx.sendJson(res, 200, {
            ok: true,
            result,
            connections: filterVisibleConnections(autoConnector.listConnections(db)),
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/creator/preview') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const body = await reqCtx.readJsonBody(req);
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? body['branch_id'].trim()
              : session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const requestObj =
            typeof body['request'] === 'object' && body['request'] !== null
              ? (body['request'] as PluginCreatorRequest)
              : (body as unknown as PluginCreatorRequest);
          const recommendation = pluginCreator.checkDuplicatesAndRecommend(db, branchId, requestObj);
          const card = pluginCreator.buildCreationCard(requestObj);
          reqCtx.sendJson(res, 200, { ok: true, recommendation, card });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/creator/build') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const body = await reqCtx.readJsonBody(req);
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? body['branch_id'].trim()
              : session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const developerPin =
            typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
          const requestObj =
            typeof body['request'] === 'object' && body['request'] !== null
              ? (body['request'] as PluginCreatorRequest)
              : (body as unknown as PluginCreatorRequest);
          try {
            const built = await pluginCreator.createAndInstallPlugin(db, {
              branchId,
              developerPin,
              request: requestObj,
              actorId: session.userId,
              overwrite: body['overwrite'] === true,
              allowTestBypass: allowLegacyTestBypass || !enforceDeveloperPin,
            });
            reqCtx.sendJson(res, 200, {
              ok: true,
              created: built.card,
              installed_path: built.installedPath,
              boundary_scan: built.boundaryScan,
              self_checks: built.selfChecks,
              catalog: built.catalog,
              plugins: harness.listPlugins(db, branchId),
              ui_slots: harness.getActiveUiSlots(db, branchId),
            });
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            const isForbiddenErr =
              msg.includes('DEVELOPER_PIN') ||
              msg.includes('LOCKED_OUT') ||
              msg.includes('BOUNDARY_VIOLATION_DETECTED') ||
              msg.includes('BUILTIN_PLUGIN_ID_RESERVED') ||
              msg.includes('MANIFEST_OVERWRITE_FORBIDDEN');
            reqCtx.sendJson(res, isForbiddenErr ? 403 : 400, {
              ok: false,
              error: msg,
            });
          }
          return;
        }

        if (method === 'GET' && pathname === '/api/proposals') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          reqCtx.sendJson(res, 200, { ok: true, proposals: listProposals(db, { branchId }) });
          return;
        }

        if (method === 'POST' && pathname === '/api/proposals/create') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const body = await reqCtx.readJsonBody(req);
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            typeof body['branch_id'] === 'string' && body['branch_id'].trim().length > 0
              ? body['branch_id'].trim()
              : session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const actionName =
            typeof body['action_name'] === 'string' ? body['action_name'].trim() : '';
          const summaryAr =
            typeof body['summary_ar'] === 'string' ? body['summary_ar'].trim() : '';
          if (!actionName || !summaryAr) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'action_name and summary_ar are required' });
            return;
          }
          const payload =
            typeof body['payload'] === 'object' && body['payload'] !== null
              ? (body['payload'] as Record<string, unknown>)
              : {};
          const proposedByAgentId =
            typeof body['proposed_by_agent_id'] === 'string' && body['proposed_by_agent_id'].trim()
              ? body['proposed_by_agent_id'].trim()
              : 'nexpilot_ui_agent';

          const proposal = createDryRunProposal(db, {
            branchId,
            actionName,
            payload,
            proposedByAgentId,
            summaryAr,
            actorType: 'user',
            actorId: session.userId,
          });
          reqCtx.sendJson(res, 200, { ok: true, proposal });
          return;
        }

        if (method === 'POST' && pathname === '/api/proposals/approve') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const body = await reqCtx.readJsonBody(req);
          const proposalId =
            typeof body['proposal_id'] === 'string' ? body['proposal_id'].trim() : '';
          const propRow = proposalId
            ? (db
                .prepare('SELECT branch_id FROM settings WHERE key = ?')
                .get(`nexpilot_proposal:${proposalId}`) as { branch_id: string } | undefined)
            : undefined;
          if (propRow) {
            reqCtx.assertBranchAccess(session, propRow.branch_id);
          }
          const requestedApproverId =
            typeof body['approver_user_id'] === 'string' && body['approver_user_id'].trim().length > 0
              ? body['approver_user_id'].trim()
              : session.userId;
          const approverPin =
            typeof body['approver_pin'] === 'string' ? body['approver_pin'].trim() : '';
          if (!proposalId || !approverPin) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'APPROVER_PIN_REQUIRED' });
            return;
          }
          const deviceId =
            typeof body['device_id'] === 'string' && body['device_id'].trim().length > 0
              ? body['device_id'].trim()
              : reqCtx.resolveBranchDeviceId(
                  db,
                  propRow?.branch_id ?? session.branchId ?? defaultBranchId,
                  defaultDeviceId,
                );
          const reason =
            typeof body['reason'] === 'string' && body['reason'].trim().length > 0
              ? body['reason'].trim()
              : undefined;

          const updated = approveAndExecuteProposal(db, {
            proposalId,
            approverUserId: requestedApproverId,
            approverPin,
            deviceId,
            reason,
          });
          reqCtx.sendJson(res, 200, { ok: true, proposal: updated });
          return;
        }

        // POST /api/proposals/reject
        reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
        const body = await reqCtx.readJsonBody(req);
        const proposalId =
          typeof body['proposal_id'] === 'string' ? body['proposal_id'].trim() : '';
        const rejectPropRow = proposalId
          ? (db
              .prepare('SELECT branch_id FROM settings WHERE key = ?')
              .get(`nexpilot_proposal:${proposalId}`) as { branch_id: string } | undefined)
          : undefined;
        if (rejectPropRow) {
          reqCtx.assertBranchAccess(session, rejectPropRow.branch_id);
        }
        const reason =
          typeof body['reason'] === 'string' && body['reason'].trim().length > 0
            ? body['reason'].trim()
            : 'تم الرفض من المالك';

        const updated = rejectProposal(db, {
          proposalId,
          reviewerUserId: session.userId,
          reason,
        });
        reqCtx.sendJson(res, 200, { ok: true, proposal: updated });
      },
    });

    ctx.effect(unreg);
  },
};
