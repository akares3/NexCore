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

interface TokenAuthResult {
  authorized: boolean;
  source: 'static' | 'mcp_token' | 'none';
}

function timingSafeTokenMatch(provided: string, expectedToken: string): boolean {
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function authenticateBearerHeader(
  headerValue: string | undefined,
  staticToken: string,
  db?: DatabaseSync,
): TokenAuthResult {
  if (!headerValue) {
    return { authorized: false, source: 'none' };
  }
  const prefix = 'Bearer ';
  if (!headerValue.startsWith(prefix)) {
    return { authorized: false, source: 'none' };
  }
  const provided = headerValue.slice(prefix.length);
  if (!provided) {
    return { authorized: false, source: 'none' };
  }

  if (staticToken && timingSafeTokenMatch(provided, staticToken)) {
    return { authorized: true, source: 'static' };
  }

  if (db) {
    const tokenHash = sha256Hex(provided);
    const nowIso = new Date().toISOString();
    const row = db
      .prepare(
        `SELECT id, expires_at, revoked_at
         FROM mcp_tokens
         WHERE token_hash = ?`,
      )
      .get(tokenHash) as
      | { id: string; expires_at: string; revoked_at: string | null }
      | undefined;

    if (row && row.revoked_at === null && row.expires_at > nowIso) {
      return { authorized: true, source: 'mcp_token' };
    }
  }

  return { authorized: false, source: 'none' };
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
 * Creates the authenticated localhost HTTP MCP server backed by registered defineAction tools.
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

    if (reqUrl.pathname === '/tools/list' && (req.method === 'GET' || req.method === 'POST')) {
      sendJson(res, 200, {
        ok: true,
        tools: listRegisteredActions(),
      });
      return;
    }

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
          const idempotencyKey =
            typeof body['idempotency_key'] === 'string' ? body['idempotency_key'] : undefined;
          const dryRun = typeof body['dry_run'] === 'boolean' ? body['dry_run'] : false;
          const result = executeRegisteredAction(name, body['arguments'] ?? {}, {
            db,
            actorType: 'ai_agent',
            idempotencyKey,
            dryRun,
          });
          sendJson(res, 200, result);
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          const status = message.startsWith('RBAC_DENIED:') ? 403 : 400;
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
