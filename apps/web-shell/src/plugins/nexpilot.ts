import crypto from 'node:crypto';
import { executeRegisteredAction, hasDelegatedCapability } from '@nexcore/core';
import { isV26SchemaApplied } from '@nexcore/database';
import {
  SUPPORTED_CHAT_ENGINES,
  inspectAntigravityWindowsTempCache,
  type ChatTurnHistoryItem,
  type NexPilotProviderRegistry,
  type PluginCreatorRequest,
} from '@nexcore/nexpilot';
import {
  approveAndExecuteProposal,
  createDryRunProposal,
  listProposals,
  rejectProposal,
  resolveUserNexPilotPolicy,
  type PilotChatSession,
  type RuntimePluginDefinition,
} from '@nexcore/plugin-harness';
import type { BootstrapEnrichContext, PluginRouteRegistry } from './route-context.js';

function canAccessProposalQueue(
  db: Parameters<typeof hasDelegatedCapability>[0],
  session: { roleCode: string; userId: string },
): boolean {
  return (
    session.roleCode === 'owner' ||
    session.roleCode === 'manager' ||
    hasDelegatedCapability(db, session.userId, 'nexpilot.proposal.approve')
  );
}

function listProposalApproverUserIds(
  db: Parameters<typeof hasDelegatedCapability>[0],
  branchId: string,
): string[] {
  const baseRows = db
    .prepare(
      `SELECT u.id
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.is_active = 1
         AND (
           r.code = 'owner'
           OR (r.code = 'manager' AND (u.branch_id IS NULL OR u.branch_id = ?))
         )`,
    )
    .all(branchId) as Array<{ id: string }>;
  const ids = new Set<string>(baseRows.map((r) => r.id));
  if (isV26SchemaApplied(db)) {
    const delegatedRows = db
      .prepare(
        `SELECT DISTINCT u.id
         FROM user_delegated_permissions d
         JOIN users u ON u.id = d.user_id
         WHERE u.is_active = 1
           AND (u.branch_id IS NULL OR u.branch_id = ?)
           AND d.permission_code = 'nexpilot.proposal.approve'
           AND d.revoked_at IS NULL`,
      )
      .all(branchId) as Array<{ id: string }>;
    for (const row of delegatedRows) {
      ids.add(row.id);
    }
  }
  return Array.from(ids);
}

export const nexpilotServerPlugin: RuntimePluginDefinition = {
  id: 'nexcore.plugin.nexpilot',
  inject: ['http.routes'],
  setup(ctx) {
    const routes = ctx.get<PluginRouteRegistry>('http.routes');

    const unregBootstrap = ctx.on<[BootstrapEnrichContext]>('bootstrap.enrich', (enrichCtx) => {
      const enabled = enrichCtx.harness.isPluginEnabled(
        enrichCtx.db,
        enrichCtx.branchId,
        'nexcore.plugin.nexpilot',
      );
      enrichCtx.payload['proposals'] = enabled
        ? listProposals(enrichCtx.db, { branchId: enrichCtx.branchId })
        : [];
      enrichCtx.payload['proposal_approver_user_ids'] = enabled
        ? listProposalApproverUserIds(enrichCtx.db, enrichCtx.branchId)
        : [];
    });
    ctx.effect(unregBootstrap);

    const unreg = routes.register({
      pluginId: 'nexcore.plugin.nexpilot',
      matches: (method, pathname) =>
        (method === 'GET' &&
          (pathname === '/api/nexpilot/agents' ||
            pathname === '/api/proposals' ||
            pathname === '/api/nexpilot/chat/sessions' ||
            /^\/api\/nexpilot\/chat\/sessions\/[^/]+$/.test(pathname) ||
            pathname === '/api/nexpilot/chat/models' ||
            pathname === '/api/nexpilot/quick-prompts' ||
            pathname === '/api/nexpilot/policy' ||
            pathname === '/api/nexpilot/direct-api' ||
            pathname === '/api/nexpilot/memory')) ||
        (method === 'POST' &&
          (pathname === '/api/nexpilot/agents/connect' ||
            pathname === '/api/nexpilot/agents/disconnect' ||
            pathname === '/api/nexpilot/creator/preview' ||
            pathname === '/api/nexpilot/creator/build' ||
            pathname === '/api/proposals/create' ||
            pathname === '/api/proposals/approve' ||
            pathname === '/api/proposals/reject' ||
            pathname === '/api/nexpilot/chat/stream' ||
            pathname === '/api/nexpilot/quick-prompts' ||
            pathname === '/api/nexpilot/policy/user' ||
            pathname === '/api/nexpilot/direct-api' ||
            pathname === '/api/nexpilot/memory')) ||
        (method === 'DELETE' &&
          (/^\/api\/nexpilot\/chat\/sessions\/[^/]+$/.test(pathname) ||
            /^\/api\/nexpilot\/quick-prompts\/[^/]+$/.test(pathname))),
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

        if (method === 'GET' && pathname === '/api/nexpilot/policy') {
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          const data = executeRegisteredAction(
            'nexpilot.policy.get',
            {},
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data as Record<string, unknown>;
          reqCtx.sendJson(res, 200, { ok: true, ...data });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/policy/user') {
          reqCtx.requireRole(session.roleCode, ['owner']);
          const body = await reqCtx.readJsonBody(req);
          const branchId = reqCtx.resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
          const userPolicy = executeRegisteredAction(
            'nexpilot.policy.setUserAccess',
            body,
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, policy: userPolicy });
          return;
        }

        if (method === 'GET' && pathname === '/api/nexpilot/direct-api') {
          const branchId = reqCtx.resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
          const cfg = executeRegisteredAction(
            'nexpilot.directApi.getConfig',
            {},
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, config: cfg });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/direct-api') {
          reqCtx.requireRole(session.roleCode, ['owner']);
          const body = await reqCtx.readJsonBody(req);
          const branchId = reqCtx.resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
          const cfg = executeRegisteredAction(
            'nexpilot.directApi.saveConfig',
            body,
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, config: cfg });
          return;
        }

        if (method === 'GET' && pathname === '/api/nexpilot/memory') {
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const targetUserId = reqUrl.searchParams.get('user_id')?.trim();
          const mem = executeRegisteredAction(
            'nexpilot.memory.get',
            {
              ...(targetUserId ? { user_id: targetUserId } : {}),
              branch_id: branchId,
            },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, memory: mem });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/memory') {
          const body = await reqCtx.readJsonBody(req);
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            typeof body['branch_id'] === 'string' && body['branch_id'].trim()
              ? body['branch_id'].trim()
              : session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const mem = executeRegisteredAction(
            'nexpilot.memory.save',
            { ...body, branch_id: branchId },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data;
          reqCtx.sendJson(res, 200, { ok: true, memory: mem });
          return;
        }

        const ensurePilotUserDelegated = (): boolean => {
          const policy = resolveUserNexPilotPolicy(db, session.userId);
          if (policy.role_code !== 'owner' && !policy.allow_cli_agent && !policy.allow_direct_api) {
            reqCtx.sendJson(res, 403, {
              ok: false,
              error: 'NEXPILOT_ACCESS_DENIED: المالك فقط يملك صلاحية NexPilot افتراضياً، فعّل الصلاحية للمستخدم أولاً',
            });
            return false;
          }
          return true;
        };

        if (method === 'GET' && pathname === '/api/nexpilot/chat/models') {
          if (!ensurePilotUserDelegated()) return;
          const chatOrchestrator = reqCtx.getChatOrchestrator();
          const providerRegistry =
            reqCtx.runtime.resolveProvider<NexPilotProviderRegistry>('nexpilotProvider');
          const engines = await Promise.all(
            SUPPORTED_CHAT_ENGINES.map(async (engineId) => {
              const adapter = chatOrchestrator.getAdapter(engineId);
              const detection = adapter.detect();
              const auth = adapter.checkAuthStatus();
              const models = await chatOrchestrator.listModels(engineId);
              return {
                engine_id: engineId,
                display_name: adapter.displayName,
                display_name_ar: adapter.displayNameAr,
                kind: adapter.kind,
                installed: detection.installed,
                status: auth.status,
                details_ar: auth.detailsAr,
                models,
              };
            }),
          );
          const antigravityTempCache = inspectAntigravityWindowsTempCache();
          reqCtx.sendJson(res, 200, {
            ok: true,
            engines,
            models: engines.flatMap((e) => e.models),
            provider_count: providerRegistry.list().length,
            antigravity_temp_cache: antigravityTempCache,
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/nexpilot/chat/sessions') {
          if (!ensurePilotUserDelegated()) return;
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const data = executeRegisteredAction(
            'nexpilot.chat.listSessions',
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
          reqCtx.sendJson(res, 200, { ok: true, ...data });
          return;
        }

        const chatSessionMatch = /^\/api\/nexpilot\/chat\/sessions\/([^/]+)$/.exec(pathname);
        if (method === 'GET' && chatSessionMatch && chatSessionMatch[1]) {
          if (!ensurePilotUserDelegated()) return;
          const sessionId = decodeURIComponent(chatSessionMatch[1]).trim();
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const data = executeRegisteredAction(
            'nexpilot.chat.getSession',
            { branch_id: branchId, session_id: sessionId },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data as Record<string, unknown>;
          reqCtx.sendJson(res, 200, { ok: true, ...data });
          return;
        }

        if (method === 'DELETE' && chatSessionMatch && chatSessionMatch[1]) {
          if (!ensurePilotUserDelegated()) return;
          const sessionId = decodeURIComponent(chatSessionMatch[1]).trim();
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const data = executeRegisteredAction(
            'nexpilot.chat.deleteSession',
            { branch_id: branchId, session_id: sessionId },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data as Record<string, unknown>;
          reqCtx.sendJson(res, 200, { ok: true, ...data });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/chat/stream') {
          if (!ensurePilotUserDelegated()) return;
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
          const prompt =
            typeof body['prompt'] === 'string' && body['prompt'].trim()
              ? body['prompt'].trim()
              : typeof body['message'] === 'string' && body['message'].trim()
                ? body['message'].trim()
                : '';
          if (!prompt) {
            reqCtx.sendJson(res, 400, { ok: false, error: 'prompt is required' });
            return;
          }
          const engineId =
            typeof body['engine_id'] === 'string' && body['engine_id'].trim()
              ? body['engine_id'].trim()
              : typeof body['engine'] === 'string' && body['engine'].trim()
                ? body['engine'].trim()
                : 'opencode';
          const model =
            typeof body['model'] === 'string' && body['model'].trim()
              ? body['model'].trim()
              : undefined;
          // Client-supplied `system_prompt` is intentionally ignored (server-only persona prompt).
          const title =
            typeof body['title'] === 'string' && body['title'].trim()
              ? body['title'].trim()
              : undefined;
          const sessionId =
            typeof body['session_id'] === 'string' && body['session_id'].trim()
              ? body['session_id'].trim()
              : `chat_${crypto.randomUUID()}`;
          const deviceId = reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId);

          let history: ChatTurnHistoryItem[] = [];
          if (typeof body['session_id'] === 'string' && body['session_id'].trim()) {
            const existing = executeRegisteredAction(
              'nexpilot.chat.getSession',
              { branch_id: branchId, session_id: sessionId },
              {
                db,
                actorType: 'user',
                actorId: session.userId,
                deviceId,
                enforcePluginEntitlements: true,
                branchId,
              },
            ).data as { session: PilotChatSession | null };
            if (existing.session) {
              history = existing.session.turns
                .filter(
                  (t): t is typeof t & { role: 'user' | 'assistant' } =>
                    t.role === 'user' || t.role === 'assistant',
                )
                .map((t) => ({ role: t.role, content: t.content }));
            }
          }

          const chatOrchestrator = reqCtx.getChatOrchestrator();
          if (!chatOrchestrator.canAcceptTurn()) {
            reqCtx.sendJson(res, 429, {
              ok: false,
              code: 'QUEUE_FULL',
              error: 'QUEUE_FULL: طابور المساعد ممتلئ حالياً (5 طلبات منتظرة)، حاول بعد لحظات',
            });
            return;
          }

          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          });

          const writeSse = (payload: Record<string, unknown>): void => {
            if (!res.writableEnded) {
              res.write(`data: ${JSON.stringify(payload)}\n\n`);
            }
          };

          const abortController = new AbortController();
          const onReqClose = (): void => {
            if (!res.writableEnded) {
              abortController.abort();
            }
          };
          req.on('close', onReqClose);

          try {
            const turnResult = await chatOrchestrator.runChatTurn({
              db,
              branchId,
              sessionId,
              engineId,
              prompt,
              actorUserId: session.userId,
              allowFallback: body['allow_fallback'] === true,
              model,
              history,
              signal: abortController.signal,
              onChunk: (chunk) => {
                if (chunk.type === 'delta') {
                  writeSse({ type: 'delta', text: chunk.text ?? '' });
                } else if (chunk.type === 'proposal') {
                  let parsedProposal: unknown = null;
                  if (chunk.text) {
                    try {
                      parsedProposal = JSON.parse(chunk.text);
                    } catch {
                      parsedProposal = chunk.text;
                    }
                  }
                  writeSse({ type: 'proposal', proposal: parsedProposal });
                } else if (chunk.type === 'error') {
                  writeSse({
                    type: 'error',
                    error: chunk.error ?? 'CHAT_ERROR',
                    ...(chunk.text ? { text: chunk.text } : {}),
                  });
                }
              },
              recorder: (persistInput) => {
                executeRegisteredAction(
                  'nexpilot.chat.appendTurn',
                  {
                    branch_id: persistInput.branchId,
                    session_id: persistInput.sessionId,
                    ...(title ? { title } : {}),
                    engine: persistInput.engineId,
                    ...(persistInput.model ? { model: persistInput.model } : {}),
                    role: 'user',
                    content: persistInput.userMessage,
                  },
                  {
                    db,
                    actorType: 'user',
                    actorId: session.userId,
                    deviceId,
                    enforcePluginEntitlements: true,
                    branchId: persistInput.branchId,
                    idempotencyKey: `chat_user_${crypto.randomUUID()}`,
                  },
                );

                const assistantContent =
                  persistInput.assistantMessage.trim() ||
                  persistInput.error ||
                  'تعذر الحصول على رد من المحرك.';
                const firstProposal = persistInput.proposals[0];
                executeRegisteredAction(
                  'nexpilot.chat.appendTurn',
                  {
                    branch_id: persistInput.branchId,
                    session_id: persistInput.sessionId,
                    engine: persistInput.engineId,
                    ...(persistInput.model ? { model: persistInput.model } : {}),
                    role: 'assistant',
                    content: assistantContent,
                    ...(firstProposal
                      ? {
                          proposal: {
                            proposal_id: firstProposal.proposal_id,
                            action_name: firstProposal.action_name,
                            summary_ar: firstProposal.summary_ar,
                            status: firstProposal.status,
                          },
                        }
                      : {}),
                  },
                  {
                    db,
                    actorType: 'user',
                    actorId: session.userId,
                    deviceId,
                    enforcePluginEntitlements: true,
                    branchId: persistInput.branchId,
                    idempotencyKey: `chat_assistant_${crypto.randomUUID()}`,
                  },
                );
              },
            });

            writeSse({
              type: 'done',
              session_id: sessionId,
              branch_id: branchId,
              ok: turnResult.ok,
              offline_engine: turnResult.offline_engine,
              engine_id: turnResult.engine_id,
              ...(turnResult.model ? { model: turnResult.model } : {}),
              assistant_text: turnResult.assistant_text,
              proposals: turnResult.proposals,
              proposal_errors: turnResult.proposal_errors,
              context_sources: turnResult.context_sources,
              ...(turnResult.error ? { error: turnResult.error } : {}),
              latency_ms: turnResult.latency_ms,
            });
          } finally {
            req.off('close', onReqClose);
            if (!res.writableEnded) {
              res.end();
            }
          }
          return;
        }

        if (method === 'GET' && pathname === '/api/nexpilot/quick-prompts') {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const includeHidden =
            reqUrl.searchParams.get('include_hidden') === 'true' ||
            reqUrl.searchParams.get('include_hidden') === '1';
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const data = executeRegisteredAction(
            'nexpilot.quickPrompt.list',
            { include_hidden: includeHidden },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data as Record<string, unknown>;
          reqCtx.sendJson(res, 200, { ok: true, ...data });
          return;
        }

        if (method === 'POST' && pathname === '/api/nexpilot/quick-prompts') {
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
          const prompt = executeRegisteredAction('nexpilot.quickPrompt.upsert', body, {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
            enforcePluginEntitlements: true,
            branchId,
          }).data;
          reqCtx.sendJson(res, 200, { ok: true, prompt });
          return;
        }

        const quickPromptMatch = /^\/api\/nexpilot\/quick-prompts\/([^/]+)$/.exec(pathname);
        if (method === 'DELETE' && quickPromptMatch && quickPromptMatch[1]) {
          reqCtx.requireRole(session.roleCode, ['owner', 'manager']);
          const promptId = decodeURIComponent(quickPromptMatch[1]).trim();
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          const data = executeRegisteredAction(
            'nexpilot.quickPrompt.delete',
            { id: promptId },
            {
              db,
              actorType: 'user',
              actorId: session.userId,
              deviceId: reqCtx.resolveBranchDeviceId(db, branchId, defaultDeviceId),
              enforcePluginEntitlements: true,
              branchId,
            },
          ).data as Record<string, unknown>;
          reqCtx.sendJson(res, 200, { ok: true, ...data });
          return;
        }

        if (method === 'GET' && pathname === '/api/nexpilot/agents') {
          if (!ensurePilotUserDelegated()) return;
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
          const userPolicy = resolveUserNexPilotPolicy(db, session.userId);
          if (userPolicy.role_code !== 'owner' && !userPolicy.allow_cli_agent) {
            reqCtx.sendJson(res, 403, {
              ok: false,
              error: 'NEXPILOT_CLI_AGENT_DISABLED: المالك لم يفعّل ربط CLI Agent لهذا المستخدم',
            });
            return;
          }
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
            ...(userPolicy.role_code !== 'owner' && userPolicy.allow_cli_agent
              ? { delegatedByOwnerUserId: userPolicy.updated_by ?? 'user_owner_default' }
              : {}),
            authSessionId: session.sid,
            deviceId,
            deploymentMode: body['deployment_mode'] === 'terminal' ? 'terminal' : 'hub',
            hubBaseUrl:
              typeof body['hub_base_url'] === 'string' && body['hub_base_url'].trim()
                ? body['hub_base_url'].trim()
                : undefined,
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
          if (!canAccessProposalQueue(db, session)) {
            reqCtx.sendJson(res, 403, { ok: false, error: 'APPROVER_ROLE_FORBIDDEN' });
            return;
          }
          const branchId = reqCtx.resolveEffectiveBranchId(
            db,
            reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
          );
          reqCtx.assertBranchAccess(session, branchId);
          reqCtx.sendJson(res, 200, { ok: true, proposals: listProposals(db, { branchId }) });
          return;
        }

        if (method === 'POST' && pathname === '/api/proposals/create') {
          if (!canAccessProposalQueue(db, session)) {
            reqCtx.sendJson(res, 403, { ok: false, error: 'APPROVER_ROLE_FORBIDDEN' });
            return;
          }
          const userPolicy = resolveUserNexPilotPolicy(db, session.userId);
          if (userPolicy.role_code !== 'owner' && userPolicy.access_level !== 'read_and_propose') {
            reqCtx.sendJson(res, 403, {
              ok: false,
              code: 'NEXPILOT_PROPOSAL_ACCESS_DENIED',
              error: 'RBAC_DENIED: NEXPILOT_PROPOSAL_ACCESS_DENIED — صلاحية هذا المستخدم مضبوطة على قراءة فقط',
            });
            return;
          }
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
          if (!canAccessProposalQueue(db, session)) {
            reqCtx.sendJson(res, 403, { ok: false, error: 'APPROVER_ROLE_FORBIDDEN' });
            return;
          }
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
        if (!canAccessProposalQueue(db, session)) {
          reqCtx.sendJson(res, 403, { ok: false, error: 'REVIEWER_ROLE_FORBIDDEN' });
          return;
        }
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
