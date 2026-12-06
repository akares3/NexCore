import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { defineAction, type ActionTransactionContext } from '@nexcore/core';
import {
  PilotChatSessionStore,
  PilotUserMemoryStore,
  sanitizeSafeChatBranchId,
  type ChatTurnRole,
  type PilotChatProposalRef,
  type PilotChatSession,
  type PilotUserMemoryPayload,
} from '../chat-session-store.js';
import {
  PilotQuickPromptStore,
  type PilotQuickPrompt,
  type QuickPromptCategory,
} from '../quick-prompts.js';

function asObject(raw: unknown, actionName: string): Record<string, unknown> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function requireStr(obj: Record<string, unknown>, key: string, actionName: string): string {
  const val = obj[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new Error(`${actionName}.${key} must be a non-empty string`);
  }
  return val.trim();
}

function optionalStr(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') {
    throw new Error(`${key} must be a string`);
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function assertBranchScopeForUser(
  ctx: ActionTransactionContext,
  branchId: string,
): { userId: string | null; isOwner: boolean } {
  const effectiveUserId =
    ctx.actorType === 'ai_agent' ? (ctx.subjectUserId ?? ctx.actorId) : ctx.actorId;
  if (ctx.actorType === 'system' || !effectiveUserId) {
    return { userId: effectiveUserId ?? null, isOwner: ctx.actorType === 'system' };
  }
  const row = ctx.db
    .prepare(
      `SELECT r.code AS role_code, u.branch_id
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND u.is_active = 1`,
    )
    .get(effectiveUserId) as { role_code: string; branch_id: string | null } | undefined;

  if (!row) {
    throw new Error('RBAC_DENIED: active user required for NexPilot chat');
  }
  if (row.role_code === 'manager' && row.branch_id && row.branch_id !== branchId) {
    throw new Error(
      `BRANCH_ACCESS_DENIED: manager '${effectiveUserId}' cannot access NexPilot chats for branch '${branchId}'`,
    );
  }
  return { userId: effectiveUserId, isOwner: row.role_code === 'owner' };
}

function resolveDefaultBranchId(db: DatabaseSync): string {
  const row = db
    .prepare('SELECT id FROM branches WHERE is_active = 1 ORDER BY rowid ASC LIMIT 1')
    .get() as { id: string } | undefined;
  return row?.id ?? 'branch_br1';
}

export interface ChatListSessionsInput {
  branch_id?: string;
}

export interface ChatListSessionsOutput {
  branch_id: string;
  sessions: PilotChatSession[];
}

export const nexpilotChatListSessionsAction = defineAction<
  ChatListSessionsInput,
  ChatListSessionsOutput
>({
  name: 'nexpilot.chat.listSessions',
  module: 'pilot',
  permissionCode: 'accounting.reports.read',
  additionalPermissionCodes: ['pos.order.read', 'core.audit.read', 'core.rbac.override'],
  description: 'Lists local NexPilot chat sessions isolated strictly to the requested branch.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'nexpilot_chat_session',
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.chat.listSessions');
    const branchId = optionalStr(obj, 'branch_id');
    if (branchId) {
      sanitizeSafeChatBranchId(branchId);
    }
    return { branch_id: branchId };
  },
  getEntityId(input) {
    return input.branch_id ?? 'default';
  },
  handler(ctx, input) {
    const branchId = sanitizeSafeChatBranchId(
      input.branch_id ?? resolveDefaultBranchId(ctx.db),
    );
    const scope = assertBranchScopeForUser(ctx, branchId);
    const store = new PilotChatSessionStore();
    return {
      branch_id: branchId,
      sessions: store.listSessions(branchId, {
        userId: scope.userId,
        isOwner: scope.isOwner,
      }),
    };
  },
});

export interface ChatGetSessionInput {
  branch_id: string;
  session_id: string;
}

export interface ChatGetSessionOutput {
  branch_id: string;
  session: PilotChatSession | null;
}

export const nexpilotChatGetSessionAction = defineAction<
  ChatGetSessionInput,
  ChatGetSessionOutput
>({
  name: 'nexpilot.chat.getSession',
  module: 'pilot',
  permissionCode: 'accounting.reports.read',
  additionalPermissionCodes: ['pos.order.read', 'core.audit.read', 'core.rbac.override'],
  description: 'Reads a single branch-scoped NexPilot chat session.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'nexpilot_chat_session',
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.chat.getSession');
    const branchId = sanitizeSafeChatBranchId(
      requireStr(obj, 'branch_id', 'nexpilot.chat.getSession'),
    );
    const sessionId = requireStr(obj, 'session_id', 'nexpilot.chat.getSession');
    return { branch_id: branchId, session_id: sessionId };
  },
  getEntityId(input) {
    return `${input.branch_id}:${input.session_id}`;
  },
  handler(ctx, input) {
    const scope = assertBranchScopeForUser(ctx, input.branch_id);
    const store = new PilotChatSessionStore();
    return {
      branch_id: input.branch_id,
      session: store.getSession(input.branch_id, input.session_id, {
        userId: scope.userId,
        isOwner: scope.isOwner,
      }),
    };
  },
});

export interface ChatAppendTurnInput {
  branch_id: string;
  session_id?: string;
  title?: string;
  engine?: string;
  model?: string;
  role: ChatTurnRole;
  content: string;
  proposal?: PilotChatProposalRef;
}

export const nexpilotChatAppendTurnAction = defineAction<
  ChatAppendTurnInput,
  PilotChatSession
>({
  name: 'nexpilot.chat.appendTurn',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  additionalPermissionCodes: ['pos.order.read', 'accounting.reports.read', 'core.module.manage'],
  description: 'Appends a user or assistant turn to a branch-scoped NexPilot chat session.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_chat_session',
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.chat.appendTurn');
    const branchId = sanitizeSafeChatBranchId(
      requireStr(obj, 'branch_id', 'nexpilot.chat.appendTurn'),
    );
    const roleRaw = requireStr(obj, 'role', 'nexpilot.chat.appendTurn');
    if (roleRaw !== 'user' && roleRaw !== 'assistant' && roleRaw !== 'system') {
      throw new Error("nexpilot.chat.appendTurn.role must be 'user', 'assistant', or 'system'");
    }
    const content = requireStr(obj, 'content', 'nexpilot.chat.appendTurn');
    const proposalRaw = obj['proposal'];
    let proposal: PilotChatProposalRef | undefined;
    if (proposalRaw && typeof proposalRaw === 'object' && !Array.isArray(proposalRaw)) {
      const p = proposalRaw as Record<string, unknown>;
      const proposalId = typeof p['proposal_id'] === 'string' ? p['proposal_id'].trim() : '';
      const actionName = typeof p['action_name'] === 'string' ? p['action_name'].trim() : '';
      const summaryAr = typeof p['summary_ar'] === 'string' ? p['summary_ar'].trim() : '';
      const statusRaw = p['status'];
      const status =
        statusRaw === 'executed' || statusRaw === 'rejected' ? statusRaw : 'pending_approval';
      if (proposalId && actionName) {
        proposal = {
          proposal_id: proposalId,
          action_name: actionName,
          summary_ar: summaryAr || actionName,
          status,
        };
      }
    }
    return {
      branch_id: branchId,
      session_id: optionalStr(obj, 'session_id'),
      title: optionalStr(obj, 'title'),
      engine: optionalStr(obj, 'engine'),
      model: optionalStr(obj, 'model'),
      role: roleRaw,
      content,
      proposal,
    };
  },
  getEntityId(input, output) {
    return output?.session_id ?? input.session_id ?? input.branch_id;
  },
  handler(ctx, input) {
    const scope = assertBranchScopeForUser(ctx, input.branch_id);
    if (ctx.dryRun) {
      const nowIso = new Date().toISOString();
      return {
        session_id: input.session_id ?? `chat_${crypto.randomUUID()}`,
        branch_id: input.branch_id,
        user_id: scope.userId,
        title: input.title ?? input.content.slice(0, 48),
        engine: input.engine ?? 'opencode',
        ...(input.model ? { model: input.model } : {}),
        created_at: nowIso,
        updated_at: nowIso,
        turns: [
          {
            turn_id: `turn_${crypto.randomUUID()}`,
            role: input.role,
            content: input.content,
            created_at: nowIso,
            ...(input.engine ? { engine: input.engine } : {}),
            ...(input.model ? { model: input.model } : {}),
            ...(input.proposal ? { proposal: input.proposal } : {}),
          },
        ],
      };
    }

    const store = new PilotChatSessionStore();
    return store.appendTurn({
      branchId: input.branch_id,
      userId: scope.userId,
      sessionId: input.session_id,
      title: input.title,
      engine: input.engine,
      model: input.model,
      role: input.role,
      content: input.content,
      proposal: input.proposal,
    });
  },
});

export interface ChatDeleteSessionInput {
  branch_id: string;
  session_id: string;
}

export interface ChatDeleteSessionOutput {
  branch_id: string;
  session_id: string;
  deleted: boolean;
}

export const nexpilotChatDeleteSessionAction = defineAction<
  ChatDeleteSessionInput,
  ChatDeleteSessionOutput
>({
  name: 'nexpilot.chat.deleteSession',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  additionalPermissionCodes: ['pos.order.read', 'accounting.reports.read', 'core.module.manage'],
  description: 'Deletes a branch-scoped NexPilot chat session.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_chat_session',
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.chat.deleteSession');
    return {
      branch_id: sanitizeSafeChatBranchId(
        requireStr(obj, 'branch_id', 'nexpilot.chat.deleteSession'),
      ),
      session_id: requireStr(obj, 'session_id', 'nexpilot.chat.deleteSession'),
    };
  },
  getEntityId(input) {
    return `${input.branch_id}:${input.session_id}`;
  },
  handler(ctx, input) {
    const scope = assertBranchScopeForUser(ctx, input.branch_id);
    const store = new PilotChatSessionStore();
    if (ctx.dryRun) {
      return {
        branch_id: input.branch_id,
        session_id: input.session_id,
        deleted:
          store.getSession(input.branch_id, input.session_id, {
            userId: scope.userId,
            isOwner: scope.isOwner,
          }) !== null,
      };
    }
    return {
      branch_id: input.branch_id,
      session_id: input.session_id,
      deleted: store.deleteSession(input.branch_id, input.session_id, {
        userId: scope.userId,
        isOwner: scope.isOwner,
      }),
    };
  },
});

export interface QuickPromptListInput {
  include_hidden?: boolean;
}

export interface QuickPromptListOutput {
  prompts: PilotQuickPrompt[];
}

export const nexpilotQuickPromptListAction = defineAction<
  QuickPromptListInput,
  QuickPromptListOutput
>({
  name: 'nexpilot.quickPrompt.list',
  module: 'pilot',
  permissionCode: 'accounting.reports.read',
  additionalPermissionCodes: ['core.audit.read', 'core.rbac.override'],
  description: 'Lists customizable NexPilot chat quick prompts (seeded with 4 business defaults).',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'nexpilot_quick_prompt',
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.quickPrompt.list');
    return {
      include_hidden: obj['include_hidden'] === true,
    };
  },
  getEntityId() {
    return 'quick_prompts';
  },
  handler(_ctx, input) {
    const store = new PilotQuickPromptStore();
    return {
      prompts: store.listQuickPrompts({ includeHidden: input.include_hidden }),
    };
  },
});

export interface QuickPromptUpsertInput {
  id?: string;
  title_ar: string;
  title_en?: string;
  prompt_text: string;
  category?: QuickPromptCategory;
  is_hidden?: boolean;
  order?: number;
}

export const nexpilotQuickPromptUpsertAction = defineAction<
  QuickPromptUpsertInput,
  PilotQuickPrompt
>({
  name: 'nexpilot.quickPrompt.upsert',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  additionalPermissionCodes: ['core.module.manage'],
  description: 'Creates, edits, or toggles visibility of a customizable NexPilot quick prompt.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_quick_prompt',
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.quickPrompt.upsert');
    const titleAr = requireStr(obj, 'title_ar', 'nexpilot.quickPrompt.upsert');
    const promptText = requireStr(obj, 'prompt_text', 'nexpilot.quickPrompt.upsert');
    const rawCat = optionalStr(obj, 'category');
    const category: QuickPromptCategory | undefined =
      rawCat === 'sales' ||
      rawCat === 'inventory' ||
      rawCat === 'waste' ||
      rawCat === 'crm' ||
      rawCat === 'custom'
        ? rawCat
        : undefined;
    const rawOrder = obj['order'];
    const order =
      typeof rawOrder === 'number' && Number.isFinite(rawOrder) ? Math.trunc(rawOrder) : undefined;
    return {
      id: optionalStr(obj, 'id'),
      title_ar: titleAr,
      title_en: optionalStr(obj, 'title_en'),
      prompt_text: promptText,
      category,
      is_hidden: typeof obj['is_hidden'] === 'boolean' ? obj['is_hidden'] : undefined,
      order,
    };
  },
  getEntityId(input, output) {
    return output?.id ?? input.id ?? 'new_quick_prompt';
  },
  handler(ctx, input) {
    if (ctx.dryRun) {
      const nowIso = new Date().toISOString();
      return {
        id: input.id ?? `qp_${crypto.randomUUID().slice(0, 12)}`,
        title_ar: input.title_ar,
        title_en: input.title_en ?? input.title_ar,
        prompt_text: input.prompt_text,
        category: input.category ?? 'custom',
        is_default: false,
        is_hidden: input.is_hidden ?? false,
        order: input.order ?? 100,
        created_at: nowIso,
        updated_at: nowIso,
      };
    }
    const store = new PilotQuickPromptStore();
    return store.upsertQuickPrompt(input);
  },
});

export interface QuickPromptDeleteInput {
  id: string;
}

export interface QuickPromptDeleteOutput {
  id: string;
  deleted: boolean;
}

export const nexpilotQuickPromptDeleteAction = defineAction<
  QuickPromptDeleteInput,
  QuickPromptDeleteOutput
>({
  name: 'nexpilot.quickPrompt.delete',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  additionalPermissionCodes: ['core.module.manage'],
  description: 'Deletes a customizable NexPilot quick prompt by ID.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_quick_prompt',
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.quickPrompt.delete');
    return {
      id: requireStr(obj, 'id', 'nexpilot.quickPrompt.delete'),
    };
  },
  getEntityId(input) {
    return input.id;
  },
  handler(ctx, input) {
    const store = new PilotQuickPromptStore();
    if (ctx.dryRun) {
      const exists = store.listQuickPrompts({ includeHidden: true }).some((p) => p.id === input.id);
      return { id: input.id, deleted: exists };
    }
    return {
      id: input.id,
      deleted: store.deleteQuickPrompt(input.id),
    };
  },
});

export interface PilotMemoryGetInput {
  user_id?: string;
  branch_id?: string;
}

export const nexpilotMemoryGetAction = defineAction<PilotMemoryGetInput, PilotUserMemoryPayload>({
  name: 'nexpilot.memory.get',
  module: 'pilot',
  permissionCode: 'accounting.reports.read',
  additionalPermissionCodes: ['pos.order.read', 'core.audit.read', 'core.rbac.override'],
  description: 'Reads the current authenticated user sanitized NexPilot memory (<= 4 KB).',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'nexpilot_memory',
  inputSchema: {
    type: 'object',
    properties: {
      user_id: { type: 'string', description: 'Optional user ID (must match caller unless Owner).' },
      branch_id: { type: 'string', description: 'Optional branch ID scope for chat/memory isolation.' },
    },
    additionalProperties: false,
  },
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.memory.get');
    const branchId = optionalStr(obj, 'branch_id');
    if (branchId) {
      sanitizeSafeChatBranchId(branchId);
    }
    return { user_id: optionalStr(obj, 'user_id'), branch_id: branchId };
  },
  getEntityId: (input) => input.user_id ?? 'self',
  handler(ctx, input) {
    const callerId =
      ctx.actorType === 'ai_agent' ? (ctx.subjectUserId ?? ctx.actorId) : ctx.actorId;
    const targetId = input.user_id ?? callerId ?? 'user_owner_default';
    if (ctx.actorType !== 'system' && callerId && targetId !== callerId) {
      const roleRow = ctx.db
        .prepare('SELECT r.code AS role_code FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?')
        .get(callerId) as { role_code: string } | undefined;
      if (roleRow?.role_code !== 'owner') {
        throw new Error('RBAC_DENIED: users can only read their own NexPilot memory');
      }
    }
    const branchId = sanitizeSafeChatBranchId(input.branch_id ?? resolveDefaultBranchId(ctx.db));
    assertBranchScopeForUser(ctx, branchId);
    const store = new PilotUserMemoryStore();
    return store.getMemory(targetId, branchId);
  },
});

export interface PilotMemorySaveInput {
  user_id?: string;
  branch_id?: string;
  notes: string;
}

export const nexpilotMemorySaveAction = defineAction<PilotMemorySaveInput, PilotUserMemoryPayload>({
  name: 'nexpilot.memory.save',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  additionalPermissionCodes: ['pos.order.read', 'accounting.reports.read'],
  description:
    'Saves sanitized personal NexPilot memory for the caller (<= 4 KB UTF-8, prompt tags and financial amounts stripped).',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_memory',
  inputSchema: {
    type: 'object',
    properties: {
      user_id: { type: 'string', description: 'Optional user ID (must match caller unless Owner).' },
      branch_id: { type: 'string', description: 'Optional branch ID scope for chat/memory isolation.' },
      notes: { type: 'string', description: 'Personal context notes (max 4 KB UTF-8).' },
    },
    required: ['notes'],
    additionalProperties: false,
  },
  validate(raw) {
    const obj = asObject(raw, 'nexpilot.memory.save');
    const branchId = optionalStr(obj, 'branch_id');
    if (branchId) {
      sanitizeSafeChatBranchId(branchId);
    }
    const notes = typeof obj['notes'] === 'string' ? obj['notes'] : '';
    return {
      user_id: optionalStr(obj, 'user_id'),
      branch_id: branchId,
      notes,
    };
  },
  getEntityId: (input) => input.user_id ?? 'self',
  handler(ctx, input) {
    const callerId =
      ctx.actorType === 'ai_agent' ? (ctx.subjectUserId ?? ctx.actorId) : ctx.actorId;
    const targetId = input.user_id ?? callerId ?? 'user_owner_default';
    if (ctx.actorType !== 'system' && callerId && targetId !== callerId) {
      const roleRow = ctx.db
        .prepare('SELECT r.code AS role_code FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?')
        .get(callerId) as { role_code: string } | undefined;
      if (roleRow?.role_code !== 'owner') {
        throw new Error('RBAC_DENIED: users can only update their own NexPilot memory');
      }
    }
    const branchId = sanitizeSafeChatBranchId(input.branch_id ?? resolveDefaultBranchId(ctx.db));
    assertBranchScopeForUser(ctx, branchId);
    const store = new PilotUserMemoryStore();
    if (ctx.dryRun) {
      return {
        user_id: targetId,
        notes: input.notes,
        updated_at: new Date().toISOString(),
      };
    }
    return store.saveMemory(targetId, input.notes, branchId);
  },
});
