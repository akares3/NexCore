import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type ChatTurnRole = 'user' | 'assistant' | 'system';

export interface PilotChatProposalRef {
  proposal_id: string;
  action_name: string;
  summary_ar: string;
  status: 'pending_approval' | 'executed' | 'rejected';
}

export interface PilotChatTurn {
  turn_id: string;
  role: ChatTurnRole;
  content: string;
  created_at: string;
  engine?: string;
  model?: string;
  proposal?: PilotChatProposalRef;
}

export interface PilotChatSession {
  session_id: string;
  branch_id: string;
  user_id?: string | null;
  title: string;
  engine: string;
  model?: string;
  created_at: string;
  updated_at: string;
  turns: PilotChatTurn[];
}

export interface AppendPilotChatTurnInput {
  branchId: string;
  userId?: string | null;
  sessionId?: string;
  title?: string;
  engine?: string;
  model?: string;
  role: ChatTurnRole;
  content: string;
  proposal?: PilotChatProposalRef;
  turnId?: string;
  createdAt?: string;
}

export const PILOT_MEMORY_MAX_BYTES = 4096;

export interface PilotUserMemoryPayload {
  user_id: string;
  notes: string;
  updated_at: string;
}

function sanitizeSafeUserId(userId: string): string {
  const trimmed = userId.trim();
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(trimmed)
  ) {
    throw new Error(`PATH_FORBIDDEN: unsafe user_id '${userId}'`);
  }
  return trimmed;
}

/**
 * Strips control bytes and prompt-injection delimiters, enforcing strict UTF-8 byte ceiling (4 KB).
 */
export function sanitizePilotMemoryText(raw: string): string {
  let clean = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x0a || code === 0x0d || code === 0x09 || code >= 0x20) {
      clean += raw[i]!;
    }
  }
  clean = clean
    .replace(/<\/?\s*(?:SYSTEM_MESSAGE|system|assistant|tool_call|user_style_preferences_data)\b[^>]*>/gi, '')
    .replace(/\[(?:SYSTEM|ADMIN|DEVELOPER)\]/gi, '')
    .trim();
  if (Buffer.byteLength(clean, 'utf8') > PILOT_MEMORY_MAX_BYTES) {
    throw new Error(
      `MEMORY_LIMIT_EXCEEDED: user memory must be <= ${PILOT_MEMORY_MAX_BYTES} bytes`,
    );
  }
  return clean;
}

export interface PilotChatSessionStoreOptions {
  nexcoreHome?: string;
}

function resolvePilotChatsRoot(nexcoreHome?: string): string {
  const home =
    nexcoreHome?.trim() ||
    process.env['NEXCORE_HOME']?.trim() ||
    path.join(os.homedir(), '.nexcore');
  return path.resolve(home, 'pilot-chats');
}

export function sanitizeSafeChatBranchId(branchId: string): string {
  if (typeof branchId !== 'string') {
    throw new Error('INVALID_BRANCH_ID: branch_id must be a string');
  }
  const trimmed = branchId.trim();
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(trimmed)
  ) {
    throw new Error(`PATH_FORBIDDEN: unsafe branch_id '${branchId}'`);
  }
  return trimmed;
}

function sanitizeOptionalSessionId(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(trimmed)
  ) {
    throw new Error(`INVALID_SESSION_ID: unsafe session_id '${sessionId}'`);
  }
  return trimmed;
}

function assertContainedPath(rootDir: string, candidatePath: string, label: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(candidatePath);
  const isWin = process.platform === 'win32';
  const normRoot = isWin ? resolvedRoot.toLowerCase() : resolvedRoot;
  const normTarget = isWin ? resolvedTarget.toLowerCase() : resolvedTarget;
  const rel = path.relative(normRoot, normTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`PATH_FORBIDDEN: ${label} escaped '${resolvedRoot}'`);
  }
  return resolvedTarget;
}

function deriveSessionTitle(explicitTitle: string | undefined, content: string): string {
  if (explicitTitle && explicitTitle.trim().length > 0) {
    return explicitTitle.trim().slice(0, 80);
  }
  const normalized = content.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return 'محادثة جديدة';
  }
  return normalized.length > 48 ? `${normalized.slice(0, 48)}…` : normalized;
}

/**
 * Pure-TS per-branch JSON session store under `<NEXCORE_HOME>/pilot-chats/<safeBranchId>/sessions.json`.
 */
export class PilotChatSessionStore {
  private readonly fixedNexcoreHome?: string;

  public constructor(options: PilotChatSessionStoreOptions = {}) {
    this.fixedNexcoreHome = options.nexcoreHome;
  }

  public getSessionsFilePath(branchId: string): string {
    const safeBranchId = sanitizeSafeChatBranchId(branchId);
    const rootDir = resolvePilotChatsRoot(this.fixedNexcoreHome);
    const branchDir = assertContainedPath(
      rootDir,
      path.resolve(rootDir, safeBranchId),
      'branch_chat_dir',
    );
    return assertContainedPath(
      branchDir,
      path.resolve(branchDir, 'sessions.json'),
      'sessions_file',
    );
  }

  private readBranchSessions(branchId: string): PilotChatSession[] {
    const filePath = this.getSessionsFilePath(branchId);
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed as PilotChatSession[];
  }

  private writeBranchSessions(branchId: string, sessions: PilotChatSession[]): void {
    const filePath = this.getSessionsFilePath(branchId);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(sessions, null, 2)}\n`, 'utf8');
  }

  public listSessions(
    branchId: string,
    options?: { userId?: string | null; isOwner?: boolean; includeAllUsers?: boolean },
  ): PilotChatSession[] {
    const sessions = this.readBranchSessions(branchId);
    const filtered =
      options?.includeAllUsers && options.isOwner
        ? sessions
        : options?.userId
          ? sessions.filter((s) => !s.user_id || s.user_id === options.userId)
          : sessions;
    return [...filtered].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  public getSession(
    branchId: string,
    sessionId: string,
    options?: { userId?: string | null; isOwner?: boolean },
  ): PilotChatSession | null {
    const safeSessionId = sanitizeOptionalSessionId(sessionId);
    const sessions = this.readBranchSessions(branchId);
    const found = sessions.find((s) => s.session_id === safeSessionId) ?? null;
    if (!found) {
      return null;
    }
    if (
      options?.userId &&
      !options.isOwner &&
      found.user_id &&
      found.user_id !== options.userId
    ) {
      throw new Error('SESSION_ACCESS_DENIED: session belongs to another user');
    }
    return found;
  }

  public appendTurn(input: AppendPilotChatTurnInput): PilotChatSession {
    const safeBranchId = sanitizeSafeChatBranchId(input.branchId);
    const content = typeof input.content === 'string' ? input.content.trim() : '';
    if (!content) {
      throw new Error('INVALID_CHAT_TURN: content must be non-empty');
    }
    const nowIso = input.createdAt?.trim() || new Date().toISOString();
    const sessions = this.readBranchSessions(safeBranchId);
    const safeSessionId = input.sessionId
      ? sanitizeOptionalSessionId(input.sessionId)
      : `chat_${crypto.randomUUID()}`;

    const turn: PilotChatTurn = {
      turn_id: input.turnId?.trim() || `turn_${crypto.randomUUID()}`,
      role: input.role,
      content,
      created_at: nowIso,
      ...(input.engine?.trim() ? { engine: input.engine.trim() } : {}),
      ...(input.model?.trim() ? { model: input.model.trim() } : {}),
      ...(input.proposal ? { proposal: input.proposal } : {}),
    };

    const existingIdx = sessions.findIndex((s) => s.session_id === safeSessionId);
    let updatedSession: PilotChatSession;

    if (existingIdx >= 0) {
      const current = sessions[existingIdx]!;
      if (input.userId && current.user_id && current.user_id !== input.userId) {
        throw new Error('SESSION_ACCESS_DENIED: cannot append turn to another user session');
      }
      updatedSession = {
        ...current,
        user_id: current.user_id ?? input.userId ?? null,
        title: input.title?.trim() ? input.title.trim().slice(0, 80) : current.title,
        engine: input.engine?.trim() || current.engine,
        model: input.model?.trim() || current.model,
        updated_at: nowIso,
        turns: [...current.turns, turn],
      };
      sessions[existingIdx] = updatedSession;
    } else {
      updatedSession = {
        session_id: safeSessionId,
        branch_id: safeBranchId,
        user_id: input.userId ?? null,
        title: deriveSessionTitle(input.title, content),
        engine: input.engine?.trim() || 'opencode',
        ...(input.model?.trim() ? { model: input.model.trim() } : {}),
        created_at: nowIso,
        updated_at: nowIso,
        turns: [turn],
      };
      sessions.push(updatedSession);
    }

    this.writeBranchSessions(safeBranchId, sessions);
    return updatedSession;
  }

  public deleteSession(
    branchId: string,
    sessionId: string,
    options?: { userId?: string | null; isOwner?: boolean },
  ): boolean {
    const safeSessionId = sanitizeOptionalSessionId(sessionId);
    const sessions = this.readBranchSessions(branchId);
    const target = sessions.find((s) => s.session_id === safeSessionId);
    if (!target) {
      return false;
    }
    if (
      options?.userId &&
      !options.isOwner &&
      target.user_id &&
      target.user_id !== options.userId
    ) {
      throw new Error('SESSION_ACCESS_DENIED: cannot delete another user session');
    }
    const next = sessions.filter((s) => s.session_id !== safeSessionId);
    this.writeBranchSessions(branchId, next);
    return true;
  }
}

/**
 * Pure-TS per-user persistent NexPilot memory (`<= 4 KB`, sanitized) under `<NEXCORE_HOME>/nexpilot-memory/<safeUserId>.json`.
 */
export class PilotUserMemoryStore {
  private readonly fixedNexcoreHome?: string;

  public constructor(options: PilotChatSessionStoreOptions = {}) {
    this.fixedNexcoreHome = options.nexcoreHome;
  }

  public getMemoryFilePath(userId: string): string {
    const safeUserId = sanitizeSafeUserId(userId);
    const home =
      this.fixedNexcoreHome?.trim() ||
      process.env['NEXCORE_HOME']?.trim() ||
      path.join(os.homedir(), '.nexcore');
    const rootDir = path.resolve(home, 'nexpilot-memory');
    return assertContainedPath(rootDir, path.resolve(rootDir, `${safeUserId}.json`), 'memory_file');
  }

  public getMemory(userId: string): PilotUserMemoryPayload {
    const filePath = this.getMemoryFilePath(userId);
    if (!fs.existsSync(filePath)) {
      return { user_id: userId, notes: '', updated_at: '' };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return { user_id: userId, notes: '', updated_at: '' };
    }
    const parsed = JSON.parse(raw) as Partial<PilotUserMemoryPayload>;
    return {
      user_id: userId,
      notes: typeof parsed.notes === 'string' ? parsed.notes : '',
      updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : '',
    };
  }

  public saveMemory(userId: string, rawNotes: string): PilotUserMemoryPayload {
    const clean = sanitizePilotMemoryText(rawNotes);
    const nowIso = new Date().toISOString();
    const payload: PilotUserMemoryPayload = {
      user_id: userId,
      notes: clean,
      updated_at: nowIso,
    };
    const filePath = this.getMemoryFilePath(userId);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return payload;
  }
}
