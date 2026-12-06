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
 * Strips control bytes, prompt-injection delimiters, and numeric financial amounts,
 * enforcing a strict UTF-8 byte ceiling (4 KB).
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
    .replace(/(?:[$€£]\s*|(?:\b(?:EGP|USD|SAR|AED|EUR|LE)\b|ج\.م\.?|جنيه(?:ات)?|جنية)\s*)\d[\d,]*(?:\.\d+)?/gi, '')
    .replace(/\d[\d,]*(?:\.\d+)?\s*(?:EGP|USD|SAR|AED|EUR|LE|L\.E\.?|piasters?|ج\.م\.?|جنيه(?:ات)?|جنية|قرش|قروش)(?=$|[\s.,;:!?()[\]{}<>،؛])/gi, '')
    .replace(/(?<![A-Za-z0-9_])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![A-Za-z0-9_])/g, '')
    .replace(/(?<![A-Za-z0-9_])\d+\.\d{2}(?![A-Za-z0-9_])/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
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
 * Pure-TS per-`(branchId, userId)` JSON session store under `<NEXCORE_HOME>/pilot-chats/<safeBranchId>/<safeUserId>/sessions.json`.
 */
export class PilotChatSessionStore {
  private readonly fixedNexcoreHome?: string;

  public constructor(options: PilotChatSessionStoreOptions = {}) {
    this.fixedNexcoreHome = options.nexcoreHome;
  }

  public getSessionsFilePath(branchId: string, userId?: string | null): string {
    const safeBranchId = sanitizeSafeChatBranchId(branchId);
    const rootDir = resolvePilotChatsRoot(this.fixedNexcoreHome);
    const branchDir = assertContainedPath(
      rootDir,
      path.resolve(rootDir, safeBranchId),
      'branch_chat_dir',
    );
    if (typeof userId === 'string' && userId.trim().length > 0) {
      const safeUserId = sanitizeSafeUserId(userId);
      const userDir = assertContainedPath(
        branchDir,
        path.resolve(branchDir, safeUserId),
        'user_chat_dir',
      );
      return assertContainedPath(
        userDir,
        path.resolve(userDir, 'sessions.json'),
        'sessions_file',
      );
    }
    return assertContainedPath(
      branchDir,
      path.resolve(branchDir, 'sessions.json'),
      'sessions_file',
    );
  }

  private readSessionsFromFile(filePath: string): PilotChatSession[] {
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

  private writeSessionsToFile(filePath: string, sessions: PilotChatSession[]): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(sessions, null, 2)}\n`, 'utf8');
  }

  private listAllBranchSessionFiles(branchId: string): Array<{ filePath: string; ownerUserId: string | null }> {
    const legacyPath = this.getSessionsFilePath(branchId);
    const branchDir = path.dirname(legacyPath);
    const files: Array<{ filePath: string; ownerUserId: string | null }> = [];
    if (fs.existsSync(legacyPath)) {
      files.push({ filePath: legacyPath, ownerUserId: null });
    }
    if (fs.existsSync(branchDir)) {
      const entries = fs.readdirSync(branchDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const userSessionsPath = path.join(branchDir, entry.name, 'sessions.json');
        if (fs.existsSync(userSessionsPath)) {
          files.push({ filePath: userSessionsPath, ownerUserId: entry.name });
        }
      }
    }
    return files;
  }

  public listSessions(
    branchId: string,
    options?: { userId?: string | null; isOwner?: boolean; includeAllUsers?: boolean },
  ): PilotChatSession[] {
    const byId = new Map<string, PilotChatSession>();
    if (options?.includeAllUsers && options.isOwner) {
      for (const entry of this.listAllBranchSessionFiles(branchId)) {
        for (const s of this.readSessionsFromFile(entry.filePath)) {
          byId.set(s.session_id, s);
        }
      }
    } else if (options?.userId) {
      const userSessions = this.readSessionsFromFile(this.getSessionsFilePath(branchId, options.userId));
      const legacySessions = this.readSessionsFromFile(this.getSessionsFilePath(branchId));
      for (const s of legacySessions) {
        if (!s.user_id || s.user_id === options.userId) {
          byId.set(s.session_id, s);
        }
      }
      for (const s of userSessions) {
        if (!s.user_id || s.user_id === options.userId) {
          byId.set(s.session_id, s);
        }
      }
    } else {
      for (const s of this.readSessionsFromFile(this.getSessionsFilePath(branchId))) {
        byId.set(s.session_id, s);
      }
    }
    return [...byId.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  public getSession(
    branchId: string,
    sessionId: string,
    options?: { userId?: string | null; isOwner?: boolean },
  ): PilotChatSession | null {
    const safeSessionId = sanitizeOptionalSessionId(sessionId);
    for (const entry of this.listAllBranchSessionFiles(branchId)) {
      const found = this.readSessionsFromFile(entry.filePath).find((s) => s.session_id === safeSessionId);
      if (!found) continue;
      const effectiveOwner = found.user_id ?? entry.ownerUserId;
      if (options?.userId && !options.isOwner && effectiveOwner && effectiveOwner !== options.userId) {
        throw new Error('SESSION_ACCESS_DENIED: session belongs to another user');
      }
      return found;
    }
    return null;
  }

  public appendTurn(input: AppendPilotChatTurnInput): PilotChatSession {
    const safeBranchId = sanitizeSafeChatBranchId(input.branchId);
    const content = typeof input.content === 'string' ? input.content.trim() : '';
    if (!content) {
      throw new Error('INVALID_CHAT_TURN: content must be non-empty');
    }
    const nowIso = input.createdAt?.trim() || new Date().toISOString();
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

    // Guard against cross-user append across existing session files
    for (const entry of this.listAllBranchSessionFiles(safeBranchId)) {
      const existing = this.readSessionsFromFile(entry.filePath).find((s) => s.session_id === safeSessionId);
      if (existing) {
        const effectiveOwner = existing.user_id ?? entry.ownerUserId;
        if (input.userId && effectiveOwner && effectiveOwner !== input.userId) {
          throw new Error('SESSION_ACCESS_DENIED: cannot append turn to another user session');
        }
      }
    }

    const targetPath = this.getSessionsFilePath(safeBranchId, input.userId);
    const sessions = this.readSessionsFromFile(targetPath);
    const existingIdx = sessions.findIndex((s) => s.session_id === safeSessionId);
    let updatedSession: PilotChatSession;

    if (existingIdx >= 0) {
      const current = sessions[existingIdx]!;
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

    this.writeSessionsToFile(targetPath, sessions);
    return updatedSession;
  }

  public deleteSession(
    branchId: string,
    sessionId: string,
    options?: { userId?: string | null; isOwner?: boolean },
  ): boolean {
    const safeSessionId = sanitizeOptionalSessionId(sessionId);
    for (const entry of this.listAllBranchSessionFiles(branchId)) {
      const sessions = this.readSessionsFromFile(entry.filePath);
      const target = sessions.find((s) => s.session_id === safeSessionId);
      if (!target) continue;
      const effectiveOwner = target.user_id ?? entry.ownerUserId;
      if (options?.userId && !options.isOwner && effectiveOwner && effectiveOwner !== options.userId) {
        throw new Error('SESSION_ACCESS_DENIED: cannot delete another user session');
      }
      const next = sessions.filter((s) => s.session_id !== safeSessionId);
      this.writeSessionsToFile(entry.filePath, next);
      return true;
    }
    return false;
  }
}

/**
 * Pure-TS per-`(branchId, userId)` persistent NexPilot memory (`<= 4 KB`, sanitized) under
 * `<NEXCORE_HOME>/pilot-chats/<safeBranchId>/<safeUserId>/memory.json`.
 */
export class PilotUserMemoryStore {
  private readonly fixedNexcoreHome?: string;

  public constructor(options: PilotChatSessionStoreOptions = {}) {
    this.fixedNexcoreHome = options.nexcoreHome;
  }

  public getMemoryFilePath(userId: string, branchId = 'GLOBAL'): string {
    const safeBranchId = sanitizeSafeChatBranchId(branchId);
    const safeUserId = sanitizeSafeUserId(userId);
    const rootDir = resolvePilotChatsRoot(this.fixedNexcoreHome);
    const branchDir = assertContainedPath(
      rootDir,
      path.resolve(rootDir, safeBranchId),
      'branch_chat_dir',
    );
    const userDir = assertContainedPath(
      branchDir,
      path.resolve(branchDir, safeUserId),
      'user_chat_dir',
    );
    return assertContainedPath(userDir, path.resolve(userDir, 'memory.json'), 'memory_file');
  }

  public getMemory(userId: string, branchId = 'GLOBAL'): PilotUserMemoryPayload {
    const filePath = this.getMemoryFilePath(userId, branchId);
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

  public saveMemory(userId: string, rawNotes: string, branchId = 'GLOBAL'): PilotUserMemoryPayload {
    const clean = sanitizePilotMemoryText(rawNotes);
    const nowIso = new Date().toISOString();
    const payload: PilotUserMemoryPayload = {
      user_id: userId,
      notes: clean,
      updated_at: nowIso,
    };
    const filePath = this.getMemoryFilePath(userId, branchId);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return payload;
  }
}
