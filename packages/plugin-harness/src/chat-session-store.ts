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
  title: string;
  engine: string;
  model?: string;
  created_at: string;
  updated_at: string;
  turns: PilotChatTurn[];
}

export interface AppendPilotChatTurnInput {
  branchId: string;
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

  public listSessions(branchId: string): PilotChatSession[] {
    const sessions = this.readBranchSessions(branchId);
    return [...sessions].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  public getSession(branchId: string, sessionId: string): PilotChatSession | null {
    const safeSessionId = sanitizeOptionalSessionId(sessionId);
    const sessions = this.readBranchSessions(branchId);
    return sessions.find((s) => s.session_id === safeSessionId) ?? null;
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
      updatedSession = {
        ...current,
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

  public deleteSession(branchId: string, sessionId: string): boolean {
    const safeSessionId = sanitizeOptionalSessionId(sessionId);
    const sessions = this.readBranchSessions(branchId);
    const next = sessions.filter((s) => s.session_id !== safeSessionId);
    if (next.length === sessions.length) {
      return false;
    }
    this.writeBranchSessions(branchId, next);
    return true;
  }
}
