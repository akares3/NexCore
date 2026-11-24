import crypto from 'node:crypto';
import http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { executeRegisteredAction, listRegisteredActions } from './define-action.js';
import { sha256Hex } from './security.js';

export interface McpServeOptions {
  host: string;
  port: number;
  token: string;
  db?: DatabaseSync;
  watchParentPid?: boolean;
}

export interface McpStdioOptions {
  db: DatabaseSync;
  token?: string;
  branchId?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  watchParentPid?: boolean;
  onExit?: (code: number) => void;
}

export interface McpTokenAuthResult {
  authorized: boolean;
  source: 'static' | 'mcp_token' | 'local_stdio' | 'none';
  tokenId?: string;
  branchId?: string;
  allBranches?: boolean;
  issuedByUserId?: string;
}

export interface JsonRpcRequestObject {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponseObject {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

class McpGuardError extends Error {
  public readonly httpStatus: number;
  public readonly rpcCode: number;
  public readonly errorCode: string;

  public constructor(
    errorCode: string,
    message: string,
    httpStatus = 403,
    rpcCode = -32003,
  ) {
    super(`${errorCode}: ${message}`);
    this.name = 'McpGuardError';
    this.errorCode = errorCode;
    this.httpStatus = httpStatus;
    this.rpcCode = rpcCode;
  }
}

function timingSafeTokenMatch(provided: string, expectedToken: string): boolean {
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Authenticates a raw MCP bearer token value against static admin token or revocable DB mcp_tokens.
 */
export function authenticateMcpToken(
  provided: string | undefined,
  staticToken: string,
  db?: DatabaseSync,
): McpTokenAuthResult {
  if (!provided) {
    return { authorized: false, source: 'none' };
  }

  if (staticToken && timingSafeTokenMatch(provided, staticToken)) {
    return {
      authorized: true,
      source: 'static',
      allBranches: true,
    };
  }

  if (db) {
    const tokenHash = sha256Hex(provided);
    const nowIso = new Date().toISOString();
    const row = db
      .prepare(
        `SELECT id, branch_id, issued_by_user_id, expires_at, revoked_at
         FROM mcp_tokens
         WHERE token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          id: string;
          branch_id: string;
          issued_by_user_id: string;
          expires_at: string;
          revoked_at: string | null;
        }
      | undefined;

    if (row && row.revoked_at === null && row.expires_at > nowIso) {
      let allBranches = false;
      const metaRow = db
        .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
        .get(`mcp_token_meta:${row.id}`, row.branch_id) as { value_json: string } | undefined;
      if (metaRow) {
        try {
          const parsedMeta = JSON.parse(metaRow.value_json) as { all_branches?: boolean };
          allBranches = parsedMeta.all_branches === true;
        } catch {
          allBranches = false;
        }
      }

      return {
        authorized: true,
        source: 'mcp_token',
        tokenId: row.id,
        branchId: row.branch_id,
        allBranches,
        issuedByUserId: row.issued_by_user_id,
      };
    }
  }

  return { authorized: false, source: 'none' };
}

function authenticateBearerHeader(
  headerValue: string | undefined,
  staticToken: string,
  db?: DatabaseSync,
): McpTokenAuthResult {
  if (!headerValue) {
    return { authorized: false, source: 'none' };
  }
  const prefix = 'Bearer ';
  if (!headerValue.startsWith(prefix)) {
    return { authorized: false, source: 'none' };
  }
  const provided = headerValue.slice(prefix.length);
  return authenticateMcpToken(provided, staticToken, db);
}

function assertBranchScope(
  auth: McpTokenAuthResult,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  if (auth.allBranches || !auth.branchId) {
    return rawArgs;
  }

  const branchKeys = ['branch_id', 'from_branch_id', 'to_branch_id'] as const;
  for (const key of branchKeys) {
    const val = rawArgs[key];
    if (typeof val === 'string' && val.trim().length > 0 && val.trim() !== auth.branchId) {
      throw new McpGuardError(
        'BRANCH_SCOPE_DENIED',
        `Token is restricted to branch '${auth.branchId}' and cannot access '${val.trim()}' via '${key}'`,
        403,
        -32003,
      );
    }
  }

  return rawArgs;
}

function createScopedProposalRecord(
  db: DatabaseSync,
  auth: McpTokenAuthResult,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  assertBranchScope(auth, rawArgs);

  const requestedBranch =
    typeof rawArgs['branch_id'] === 'string' && rawArgs['branch_id'].trim().length > 0
      ? rawArgs['branch_id'].trim()
      : (auth.branchId ?? '');
  const actionName =
    typeof rawArgs['action_name'] === 'string' ? rawArgs['action_name'].trim() : '';
  const summaryAr =
    typeof rawArgs['summary_ar'] === 'string' && rawArgs['summary_ar'].trim().length > 0
      ? rawArgs['summary_ar'].trim()
      : `مقترح تعديل عبر ${actionName}`;
  const agentId =
    typeof rawArgs['agent_id'] === 'string' && rawArgs['agent_id'].trim().length > 0
      ? rawArgs['agent_id'].trim()
      : auth.tokenId
        ? `mcp_token:${auth.tokenId}`
        : 'nexpilot_mcp_agent';
  const payload =
    typeof rawArgs['payload'] === 'object' &&
    rawArgs['payload'] !== null &&
    !Array.isArray(rawArgs['payload'])
      ? (rawArgs['payload'] as Record<string, unknown>)
      : {};

  if (!requestedBranch || !actionName) {
    throw new McpGuardError(
      'INVALID_PROPOSAL_INPUT',
      'nexpilot.proposal.propose requires non-empty branch_id and action_name',
      400,
      -32602,
    );
  }

  assertBranchScope(auth, payload);

  const proposalId = `prop_${crypto.randomUUID()}`;
  const dryPreview = executeRegisteredAction(actionName, payload, {
    db,
    actorType: 'system',
    dryRun: true,
    idempotencyKey: `dry_mcp_${proposalId}`,
  });

  const nowIso = new Date().toISOString();
  const proposalRecord: Record<string, unknown> = {
    proposal_id: proposalId,
    branch_id: requestedBranch,
    action_name: actionName,
    payload,
    summary_ar: summaryAr,
    proposed_by_agent_id: agentId,
    dry_run_preview: dryPreview.data,
    execution_idempotency_key: `nexpilot_exec_${proposalId}`,
    status: 'pending_approval',
    created_at: nowIso,
    decided_at: null,
    decided_by_user_id: null,
    decision_reason: null,
    executed_audit_id: null,
    execution_result: null,
  };

  const auditId = `aud_${crypto.randomUUID()}`;
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(
      `INSERT INTO settings (key, branch_id, value_json, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run(`nexpilot_proposal:${proposalId}`, requestedBranch, JSON.stringify(proposalRecord), nowIso);

    db.prepare(
      `INSERT INTO audit_logs (
        id, timestamp, actor_type, actor_id, device_id,
        action_name, entity_type, entity_id,
        before_json, after_json, reason, idempotency_key, deduplicated_of_audit_id, override_by_user_id
      ) VALUES (?, ?, 'ai_agent', NULL, NULL, 'nexpilot.proposal.create', 'nexpilot_proposal', ?, NULL, ?, ?, ?, NULL, NULL)`,
    ).run(
      auditId,
      nowIso,
      proposalId,
      JSON.stringify(proposalRecord),
      `MCP Dry-Run proposal created by ${agentId}`,
      `mcp_prop_${proposalId}`,
    );
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return proposalRecord;
}

function buildMcpToolList(): Array<{
  name: string;
  description: string;
  isWrite: boolean;
  inputSchema: { type: 'object'; additionalProperties: boolean };
}> {
  const registered = listRegisteredActions().map((meta) => ({
    name: meta.name,
    description: meta.isWrite
      ? `[READ-ONLY/DRY-RUN PROPOSAL REQUIRED] ${meta.description}`
      : meta.description,
    isWrite: meta.isWrite,
    inputSchema: { type: 'object' as const, additionalProperties: true },
  }));

  if (!registered.some((t) => t.name === 'nexpilot.proposal.propose')) {
    registered.push({
      name: 'nexpilot.proposal.propose',
      description:
        'Validates a proposed write action via dry-run ROLLBACK and stores a pending approval draft for Owner/Manager PIN authorization.',
      isWrite: false,
      inputSchema: { type: 'object' as const, additionalProperties: true },
    });
  }

  return registered;
}

/**
 * Handles a single standard JSON-RPC 2.0 MCP message (initialize, ping, tools/list, tools/call).
 * Returns null for JSON-RPC notifications (such as notifications/initialized).
 */
export function handleMcpJsonRpcRequest(
  rawMessage: unknown,
  ctx: {
    db?: DatabaseSync;
    auth: McpTokenAuthResult;
  },
): JsonRpcResponseObject | null {
  if (typeof rawMessage !== 'object' || rawMessage === null || Array.isArray(rawMessage)) {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request: expected JSON object' },
    };
  }

  const msg = rawMessage as Record<string, unknown>;
  const id =
    typeof msg['id'] === 'string' || typeof msg['id'] === 'number' || msg['id'] === null
      ? msg['id']
      : undefined;
  const method = typeof msg['method'] === 'string' ? msg['method'] : '';

  if (msg['jsonrpc'] !== '2.0' || !method) {
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code: -32600, message: 'Invalid Request: jsonrpc 2.0 and method required' },
    };
  }

  if (method.startsWith('notifications/')) {
    return null;
  }

  if (id === undefined) {
    // Non-notification methods should carry an id, default null cleanly
    return null;
  }

  if (!ctx.auth.authorized) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32001, message: 'UNAUTHORIZED: Invalid, expired, or revoked MCP token' },
    };
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: 'nexcore-mcp',
          version: '2.5.0',
        },
        scope: {
          source: ctx.auth.source,
          branch_id: ctx.auth.branchId ?? null,
          all_branches: Boolean(ctx.auth.allBranches),
        },
      },
    };
  }

  if (method === 'ping') {
    return {
      jsonrpc: '2.0',
      id,
      result: {},
    };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: buildMcpToolList(),
      },
    };
  }

  if (method === 'tools/call') {
    if (!ctx.db) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: 'Database unavailable' },
      };
    }

    const params =
      typeof msg['params'] === 'object' && msg['params'] !== null && !Array.isArray(msg['params'])
        ? (msg['params'] as Record<string, unknown>)
        : {};
    const name = typeof params['name'] === 'string' ? params['name'].trim() : '';
    if (!name) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'Invalid params: tools/call requires tool name' },
      };
    }

    const rawArgs =
      typeof params['arguments'] === 'object' &&
      params['arguments'] !== null &&
      !Array.isArray(params['arguments'])
        ? (params['arguments'] as Record<string, unknown>)
        : {};

    try {
      assertBranchScope(ctx.auth, rawArgs);

      if (name === 'nexpilot.proposal.propose') {
        const proposalRecord = createScopedProposalRecord(ctx.db, ctx.auth, rawArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(proposalRecord) }],
            structuredContent: proposalRecord,
            isError: false,
          },
        };
      }

      const dryRun = params['dry_run'] === true;
      const idempotencyKey =
        typeof params['idempotency_key'] === 'string' ? params['idempotency_key'] : undefined;

      const effectiveArgs =
        !ctx.auth.allBranches &&
        ctx.auth.branchId &&
        rawArgs['branch_id'] === undefined &&
        name !== 'system.ping'
          ? { ...rawArgs, branch_id: ctx.auth.branchId }
          : rawArgs;

      const execResult = executeRegisteredAction(name, effectiveArgs, {
        db: ctx.db,
        actorType: 'ai_agent',
        dryRun,
        idempotencyKey,
      });

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(execResult) }],
          structuredContent: execResult,
          isError: false,
        },
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof McpGuardError) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: err.rpcCode,
            message,
            data: { httpStatus: err.httpStatus, error: err.errorCode },
          },
        };
      }
      if (message.startsWith('RBAC_DENIED:')) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32003,
            message,
            data: { httpStatus: 403, error: 'RBAC_DENIED' },
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message,
          data: { httpStatus: 400 },
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

/**
 * Stateful parser for both newline-delimited JSON-RPC 2.0 and Content-Length HTTP-style MCP framing
 * (clean-room TypeScript adaptation inspired by codegraph MIT).
 */
export function createJsonRpcStreamFramer(onMessage: (parsed: unknown) => void, onParseError?: (err: Error) => void): {
  push: (chunk: Buffer | string) => void;
} {
  let buffer = Buffer.alloc(0);

  return {
    push(chunk: Buffer | string): void {
      const incoming = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      buffer = Buffer.concat([buffer, incoming]);

      while (buffer.length > 0) {
        const strStart = buffer.toString('utf8', 0, Math.min(buffer.length, 64));

        // 1. Check Content-Length framing (LSP / framed stdio)
        if (/^Content-Length:/i.test(strStart.trimStart())) {
          const headerEndCrlf = buffer.indexOf('\r\n\r\n');
          const headerEndLf = buffer.indexOf('\n\n');
          let headerEnd = -1;
          let separatorLen = 0;
          if (headerEndCrlf !== -1 && (headerEndLf === -1 || headerEndCrlf < headerEndLf)) {
            headerEnd = headerEndCrlf;
            separatorLen = 4;
          } else if (headerEndLf !== -1) {
            headerEnd = headerEndLf;
            separatorLen = 2;
          }
          if (headerEnd === -1) {
            return;
          }

          const headerStr = buffer.subarray(0, headerEnd).toString('utf8');
          const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
          if (!match || !match[1]) {
            buffer = buffer.subarray(headerEnd + separatorLen);
            onParseError?.(new Error('Invalid Content-Length header'));
            continue;
          }

          const contentLength = Number.parseInt(match[1], 10);
          const bodyStart = headerEnd + separatorLen;
          if (buffer.length < bodyStart + contentLength) {
            return;
          }

          const bodySlice = buffer.subarray(bodyStart, bodyStart + contentLength).toString('utf8');
          buffer = buffer.subarray(bodyStart + contentLength);
          try {
            onMessage(JSON.parse(bodySlice));
          } catch (err) {
            onParseError?.(err instanceof Error ? err : new Error(String(err)));
          }
          continue;
        }

        // 2. Standard newline-delimited JSON-RPC framing (MCP 2024-11-05)
        const newlineIdx = buffer.indexOf('\n');
        if (newlineIdx === -1) {
          return;
        }

        const line = buffer.subarray(0, newlineIdx).toString('utf8').trim();
        buffer = buffer.subarray(newlineIdx + 1);
        if (!line) {
          continue;
        }

        try {
          onMessage(JSON.parse(line));
        } catch (err) {
          onParseError?.(err instanceof Error ? err : new Error(String(err)));
        }
      }
    },
  };
}

/**
 * Starts the MCP JSON-RPC 2.0 Stdio transport (newline-delimited stdout frames) with Windows parent-PID guard.
 */
export function startMcpStdioServer(options: McpStdioOptions): { close: () => void } {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  let closed = false;

  const resolveAuth = (): McpTokenAuthResult => {
    if (options.token) {
      return authenticateMcpToken(options.token, '', options.db);
    }
    return {
      authorized: true,
      source: 'local_stdio',
      branchId: options.branchId,
      allBranches: !options.branchId,
    };
  };

  const writeResponse = (resp: JsonRpcResponseObject): void => {
    if (closed) return;
    output.write(`${JSON.stringify(resp)}\n`);
  };

  const framer = createJsonRpcStreamFramer(
    (parsed) => {
      if (Array.isArray(parsed)) {
        const responses = parsed
          .map((item) => handleMcpJsonRpcRequest(item, { db: options.db, auth: resolveAuth() }))
          .filter((res): res is JsonRpcResponseObject => res !== null);
        if (responses.length > 0 && !closed) {
          output.write(`${JSON.stringify(responses)}\n`);
        }
        return;
      }

      const response = handleMcpJsonRpcRequest(parsed, {
        db: options.db,
        auth: resolveAuth(),
      });
      if (response) {
        writeResponse(response);
      }
    },
    (err) => {
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` },
      });
    },
  );

  const onData = (chunk: Buffer | string): void => {
    framer.push(chunk);
  };

  input.on('data', onData);

  let ppidTimer: NodeJS.Timeout | null = null;
  if (options.watchParentPid) {
    const parentPid = process.ppid;
    ppidTimer = setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        close();
        options.onExit?.(0);
      }
    }, 50);
    ppidTimer.unref();
  }

  const close = (): void => {
    if (closed) return;
    closed = true;
    input.off('data', onData);
    if (ppidTimer) {
      clearInterval(ppidTimer);
      ppidTimer = null;
    }
  };

  const onEnd = (): void => {
    close();
    options.onExit?.(0);
  };
  input.on('end', onEnd);

  return { close };
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * Creates the authenticated localhost HTTP MCP server supporting BOTH JSON-RPC 2.0 (/mcp)
 * and backward-compatible REST endpoints (/tools/list, /tools/call) with branch isolation.
 */
export function createMcpHttpServer(options: McpServeOptions): http.Server {
  return http.createServer((req, res) => {
    const authHeader = req.headers.authorization;
    const normalizedAuth = typeof authHeader === 'string' ? authHeader : undefined;
    const auth = authenticateBearerHeader(normalizedAuth, options.token, options.db);

    if (!auth.authorized) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    const reqUrl = new URL(req.url ?? '/', `http://${options.host}:${options.port}`);

    // Standard JSON-RPC 2.0 endpoint
    if ((reqUrl.pathname === '/mcp' || reqUrl.pathname === '/') && req.method === 'POST') {
      void readJsonBody(req)
        .then((parsed) => {
          if (Array.isArray(parsed)) {
            const responses = parsed
              .map((item) => handleMcpJsonRpcRequest(item, { db: options.db, auth }))
              .filter((r): r is JsonRpcResponseObject => r !== null);
            if (responses.length === 0) {
              res.writeHead(202);
              res.end();
              return;
            }
            sendJson(res, 200, responses);
            return;
          }

          const response = handleMcpJsonRpcRequest(parsed, { db: options.db, auth });
          if (response === null) {
            res.writeHead(202);
            res.end();
            return;
          }
          sendJson(res, 200, response);
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: `Parse error: ${message}` },
          });
        });
      return;
    }

    // Backward-compatible REST tool listing
    if (reqUrl.pathname === '/tools/list' && (req.method === 'GET' || req.method === 'POST')) {
      sendJson(res, 200, {
        ok: true,
        tools: listRegisteredActions(),
      });
      return;
    }

    // Backward-compatible REST tool invocation with branch-scope & ai_agent read-only enforcement
    if (reqUrl.pathname === '/tools/call' && req.method === 'POST') {
      if (!options.db) {
        sendJson(res, 503, { ok: false, error: 'Database unavailable' });
        return;
      }
      const db = options.db;
      void readJsonBody(req)
        .then((parsed) => {
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
          const body = parsed as Record<string, unknown>;
          const name = body['name'];
          if (typeof name !== 'string' || !name) {
            sendJson(res, 400, { ok: false, error: 'Missing tool name' });
            return;
          }
          const rawArgs =
            typeof body['arguments'] === 'object' &&
            body['arguments'] !== null &&
            !Array.isArray(body['arguments'])
              ? (body['arguments'] as Record<string, unknown>)
              : {};

          assertBranchScope(auth, rawArgs);

          if (name === 'nexpilot.proposal.propose') {
            const proposal = createScopedProposalRecord(db, auth, rawArgs);
            sendJson(res, 200, { ok: true, action: name, proposal });
            return;
          }

          const idempotencyKey =
            typeof body['idempotency_key'] === 'string' ? body['idempotency_key'] : undefined;
          const dryRun = typeof body['dry_run'] === 'boolean' ? body['dry_run'] : false;
          const effectiveArgs =
            !auth.allBranches &&
            auth.branchId &&
            rawArgs['branch_id'] === undefined &&
            name !== 'system.ping'
              ? { ...rawArgs, branch_id: auth.branchId }
              : rawArgs;

          const result = executeRegisteredAction(name, effectiveArgs, {
            db,
            actorType: 'ai_agent',
            idempotencyKey,
            dryRun,
          });
          sendJson(res, 200, result);
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          const status =
            err instanceof McpGuardError
              ? err.httpStatus
              : message.startsWith('RBAC_DENIED:')
                ? 403
                : 400;
          sendJson(res, status, { ok: false, error: message });
        });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  });
}

/**
 * Starts the MCP HTTP server and monitors parent PID liveness so Windows background kills
 * do not leave orphaned node processes holding ports or file locks.
 */
export function startMcpServer(options: McpServeOptions): Promise<http.Server> {
  const server = createMcpHttpServer(options);

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(options.port, options.host, () => {
      if (options.watchParentPid) {
        const parentPid = process.ppid;
        const timer = setInterval(() => {
          try {
            process.kill(parentPid, 0);
          } catch {
            clearInterval(timer);
            server.closeAllConnections?.();
            server.close(() => {
              process.exit(0);
            });
          }
        }, 50);
        timer.unref();
      }
      resolve(server);
    });
  });
}
