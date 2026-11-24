import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  coreMcpTokenIssueAction,
  coreMcpTokenListAction,
  coreMcpTokenRevokeAction,
  createMcpHttpServer,
  startMcpStdioServer,
  type JsonRpcResponseObject,
} from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  LocalAgentScanner,
  createDefaultProviderRegistry,
  hasUnsafeWindowsShimArg,
  resolveNpmCmdShimToNodeScript,
  sanitizeSubprocessEnv,
} from '../src/index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 9 / P9-T05: Windows CLI Scanner, Subprocess Env Sanitizer, JSON-RPC 2.0 MCP & Branch Tokens', () => {
  it('scans Windows shims safely, strips all kernel secrets from subprocess env, and registers Phase 12 model slot', async () => {
    const homeDir = 'C:\\Users\\Founder';
    const appDataDir = 'C:\\Users\\Founder\\AppData\\Roaming';
    const existingFiles = new Set<string>([
      path.join(appDataDir, 'npm', 'claude.cmd'),
      path.join(homeDir, '.claude', '.credentials.json'),
      path.join(appDataDir, 'npm', 'gemini.cmd'),
      'C:\\Program Files\\Ollama\\ollama.exe',
    ]);

    const rawProcessEnv: NodeJS.ProcessEnv = {
      PATH: `C:\\Program Files\\Ollama;C:\\Windows\\System32`,
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      SystemRoot: 'C:\\Windows',
      APPDATA: appDataDir,
      NEXCORE_DEV_PIN_HASH: 'argon2id$secret_hash',
      NEXCORE_DB_PATH: 'C:\\NexCore\\prod.sqlite',
      NEXCORE_PHASE_SIGNOFF_SECRET: 'hmac-top-secret',
      NEXCORE_MCP_TOKEN: 'nxm_live_token',
      DATABASE_URL: 'file:secret.db',
      OPENAI_API_KEY: 'sk-test-allowed-only-when-explicit',
    };

    const sanitizedDefault = sanitizeSubprocessEnv(rawProcessEnv);
    expect(sanitizedDefault['PATH']).toBe(rawProcessEnv['PATH']);
    expect(sanitizedDefault['ComSpec']).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(sanitizedDefault['NEXCORE_DEV_PIN_HASH']).toBeUndefined();
    expect(sanitizedDefault['NEXCORE_DB_PATH']).toBeUndefined();
    expect(sanitizedDefault['NEXCORE_PHASE_SIGNOFF_SECRET']).toBeUndefined();
    expect(sanitizedDefault['NEXCORE_MCP_TOKEN']).toBeUndefined();
    expect(sanitizedDefault['DATABASE_URL']).toBeUndefined();

    const scanner = new LocalAgentScanner({
      platform: 'win32',
      env: rawProcessEnv,
      homeDir,
      appDataDir,
      pathExists: (target) => existingFiles.has(path.normalize(target)),
      runCommand: (_exe, args, opt) => {
        // Ensure every subprocess invocation receives ZERO NexCore secrets
        expect(opt.env['NEXCORE_DEV_PIN_HASH']).toBeUndefined();
        expect(opt.env['NEXCORE_DB_PATH']).toBeUndefined();
        if (args.includes('--version')) {
          return { ok: true, stdout: '1.2.3\n', stderr: '', exitCode: 0 };
        }
        return { ok: true, stdout: 'ok', stderr: '', exitCode: 0 };
      },
    });

    const scanned = scanner.scanAll();
    const claude = scanned.find((a) => a.id === 'claude');
    const gemini = scanned.find((a) => a.id === 'gemini');
    const codex = scanned.find((a) => a.id === 'codex');
    const ollama = scanned.find((a) => a.id === 'ollama');

    expect(claude?.installed).toBe(true);
    expect(claude?.isWindowsShim).toBe(true);
    expect(claude?.status).toBe('ready');
    expect(claude?.version).toBe('1.2.3');

    expect(gemini?.installed).toBe(true);
    expect(gemini?.isWindowsShim).toBe(true);
    expect(gemini?.status).toBe('needs_login');

    expect(codex?.installed).toBe(false);
    expect(codex?.status).toBe('not_installed');

    expect(ollama?.installed).toBe(true);
    expect(ollama?.isWindowsShim).toBe(false);
    expect(ollama?.status).toBe('ready');

    // Phase 12 reserved local-trained-model adapter slot
    const registry = createDefaultProviderRegistry(scanner);
    const localModel = registry.get('local-trained-model');
    expect(localModel).toBeDefined();
    expect(localModel?.kind).toBe('local_trained_model');
    expect(localModel?.detect().installed).toBe(false);
    expect(localModel?.checkAuthStatus().status).toBe('not_installed');

    // P1-5: Windows .cmd shim safe Node script resolution, metachar rejection & stdin prompt delivery
    const shimTarget = path.resolve(path.join(appDataDir, 'npm', 'node_modules', 'pkg', 'cli.js'));
    const resolvedShim = resolveNpmCmdShimToNodeScript(
      path.join(appDataDir, 'npm', 'claude.cmd'),
      () => `@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%dp0%\\node_modules\\pkg\\cli.js" %*\r\n)\r\n`,
      (p) => path.normalize(p) === path.normalize(shimTarget),
    );
    expect(resolvedShim).toEqual({
      nodeExe: process.execPath,
      scriptPath: shimTarget,
    });
    expect(hasUnsafeWindowsShimArg('hello & calc.exe')).toBe(true);
    expect(hasUnsafeWindowsShimArg('safe_arg_123')).toBe(false);

    let capturedArgs: readonly string[] = [];
    let capturedStdin: string | undefined;
    const turnScanner = new LocalAgentScanner({
      platform: 'win32',
      env: rawProcessEnv,
      homeDir,
      appDataDir,
      pathExists: (target) => existingFiles.has(path.normalize(target)),
      runCommand: (_exe, args, opt) => {
        capturedArgs = args;
        capturedStdin = opt.stdinText;
        return { ok: true, stdout: 'clean-reply', stderr: '', exitCode: 0 };
      },
    });
    const claudeAdapter = createDefaultProviderRegistry(turnScanner).get('claude');
    const turnRes = await claudeAdapter?.runTurn({
      prompt: 'summarize & calc.exe | dir %TEMP%',
    });
    expect(turnRes?.ok).toBe(true);
    expect(capturedArgs).toEqual(['-p']);
    expect(capturedStdin).toBe('summarize & calc.exe | dir %TEMP%');
  });

  it('speaks JSON-RPC 2.0 over both Stdio (newline + Content-Length) and HTTP /mcp with branch-scoped revocable tokens', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p9-t05-'));
    tempDirs.push(dir);
    const db = openDatabase({ dbPath: path.join(dir, 'mcp-jsonrpc.sqlite') });

    try {
      applySchemaAndSeeds(db);

      // Seed a second branch ('branch_nasr') to test strict branch isolation
      db.prepare(
        `INSERT INTO branches (id, organization_id, code, name, is_local_server, is_active, created_at)
         VALUES ('branch_nasr', 'org_default', 'BR-NASR', 'فرع مدينة نصر', 0, 1, '2026-01-01T00:00:00Z')`,
      ).run();

      // Issue 1) Single-branch token restricted to branch_br1
      const singleTokenRes = coreMcpTokenIssueAction.execute(
        {
          branch_id: 'branch_br1',
          ttl_hours: 12,
          issued_by_user_id: 'user_owner_default',
          all_branches: false,
          label: 'branch-1-reader',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      const tokenBr1 = singleTokenRes.data.token;
      expect(singleTokenRes.data.all_branches).toBe(false);

      // Issue 2) Multi-branch token with all_branches = true
      const allBranchesRes = coreMcpTokenIssueAction.execute(
        {
          branch_id: 'branch_br1',
          ttl_hours: 12,
          issued_by_user_id: 'user_owner_default',
          all_branches: true,
          label: 'hq-reader',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      const tokenAll = allBranchesRes.data.token;
      expect(allBranchesRes.data.all_branches).toBe(true);

      // List tokens without exposing hashes
      const listed = coreMcpTokenListAction.execute(
        {},
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(listed.data.tokens.length).toBeGreaterThanOrEqual(2);

      // 1. Test Stdio Transport (both newline-delimited JSON and Content-Length framing)
      const stdioIn = new PassThrough();
      const stdioOut = new PassThrough();
      const receivedResponses: JsonRpcResponseObject[] = [];

      stdioOut.on('data', (chunk: Buffer) => {
        const lines = chunk
          .toString('utf8')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.length > 0);
        for (const line of lines) {
          receivedResponses.push(JSON.parse(line) as JsonRpcResponseObject);
        }
      });

      const stdioServer = startMcpStdioServer({
        db,
        token: tokenBr1,
        input: stdioIn,
        output: stdioOut,
      });

      // a) initialize (newline-delimited)
      stdioIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
      // b) notifications/initialized (must produce NO response)
      stdioIn.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      // c) ping (Content-Length LSP style framing)
      const pingPayload = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' });
      stdioIn.write(`Content-Length: ${Buffer.byteLength(pingPayload, 'utf8')}\r\n\r\n${pingPayload}`);
      // d) tools/list
      stdioIn.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })}\n`);
      // e) tools/call on allowed branch_br1 -> succeeds
      stdioIn.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'core.audit.list', arguments: { branch_id: 'branch_br1', limit: 5 } },
        })}\n`,
      );
      // f) tools/call targeting branch_nasr with single-branch token -> BRANCH_SCOPE_DENIED!
      stdioIn.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'core.audit.list', arguments: { branch_id: 'branch_nasr', limit: 5 } },
        })}\n`,
      );

      await new Promise((r) => setTimeout(r, 40));

      expect(receivedResponses).toHaveLength(5);
      const initResp = receivedResponses.find((r) => r.id === 1);
      expect((initResp?.result as { serverInfo?: { name: string } })?.serverInfo?.name).toBe('nexcore-mcp');

      const pingResp = receivedResponses.find((r) => r.id === 2);
      expect(pingResp?.result).toEqual({});

      const listResp = receivedResponses.find((r) => r.id === 3);
      const tools = (listResp?.result as { tools: Array<{ name: string }> }).tools;
      expect(tools.some((t) => t.name === 'core.audit.list')).toBe(true);
      expect(tools.some((t) => t.name === 'nexpilot.proposal.propose')).toBe(true);
      expect(tools.some((t) => t.name === 'nexpilot.proposal.create')).toBe(true);
      expect(tools.some((t) => t.name === 'nexpilot.proposal.list')).toBe(true);

      const okCallResp = receivedResponses.find((r) => r.id === 4);
      expect(okCallResp?.error).toBeUndefined();
      expect((okCallResp?.result as { isError: boolean })?.isError).toBe(false);

      const deniedBranchResp = receivedResponses.find((r) => r.id === 5);
      expect(deniedBranchResp?.error?.code).toBe(-32003);
      expect(deniedBranchResp?.error?.message).toContain('BRANCH_SCOPE_DENIED');

      stdioServer.close();

      // 2. Test HTTP JSON-RPC 2.0 (/mcp) + Multi-Branch Token + Revocation
      const httpServer = createMcpHttpServer({
        host: '127.0.0.1',
        port: 0,
        token: 'static-emergency-token',
        db,
      });

      await new Promise<void>((resolve) => {
        httpServer.listen(0, '127.0.0.1', () => resolve());
      });

      try {
        const addr = httpServer.address();
        if (!addr || typeof addr === 'string') throw new Error('Expected port');
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        // tokenAll can query branch_nasr cleanly via POST /mcp
        const allBranchHttp = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenAll}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'h1',
            method: 'tools/call',
            params: { name: 'core.audit.list', arguments: { branch_id: 'branch_nasr', limit: 2 } },
          }),
        });
        expect(allBranchHttp.status).toBe(200);
        const allBranchJson = (await allBranchHttp.json()) as JsonRpcResponseObject;
        expect(allBranchJson.error).toBeUndefined();

        // tokenBr1 CANNOT query branch_nasr over HTTP /mcp
        const wrongBranchHttp = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenBr1}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'h2',
            method: 'tools/call',
            params: { name: 'core.audit.list', arguments: { branch_id: 'branch_nasr', limit: 2 } },
          }),
        });
        expect(wrongBranchHttp.status).toBe(200);
        const wrongBranchJson = (await wrongBranchHttp.json()) as JsonRpcResponseObject;
        expect(wrongBranchJson.error?.message).toContain('BRANCH_SCOPE_DENIED');

        // P1-4: empty/null branch_id MUST still normalize to token's bound branchId & restrict nexpilot.proposal.list
        const emptyBranchRes = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenBr1}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'h_empty',
            method: 'tools/call',
            params: { name: 'core.audit.list', arguments: { branch_id: '', limit: 10 } },
          }),
        });
        expect(emptyBranchRes.status).toBe(200);
        const emptyBranchJson = (await emptyBranchRes.json()) as JsonRpcResponseObject;
        expect(emptyBranchJson.error).toBeUndefined();

        const createdBr1Prop = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenBr1}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'h_prop_create',
            method: 'tools/call',
            params: {
              name: 'nexpilot.proposal.create',
              arguments: {
                branch_id: '',
                action_name: 'core.branch.create',
                summary_ar: 'اقتراح فرع 1',
                payload: {
                  organization_id: 'org_default',
                  code: 'BR_MCP_SCOPED',
                  name: 'فرع تجريبي',
                  is_local_server: 0,
                },
              },
            },
          }),
        });
        expect(createdBr1Prop.status).toBe(200);
        expect(((await createdBr1Prop.json()) as JsonRpcResponseObject).error).toBeUndefined();

        // Seed a second proposal belonging to branch_nasr directly
        db.prepare(
          `INSERT INTO settings (key, branch_id, value_json, updated_at)
           VALUES ('nexpilot_proposal:prop_nasr_other', 'branch_nasr', ?, '2026-01-01T00:00:00Z')`,
        ).run(
          JSON.stringify({
            proposal_id: 'prop_nasr_other',
            branch_id: 'branch_nasr',
            status: 'pending_approval',
          }),
        );

        const listProposalsRes = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenBr1}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'h_prop_list',
            method: 'tools/call',
            params: { name: 'nexpilot.proposal.list', arguments: { branch_id: null } },
          }),
        });
        expect(listProposalsRes.status).toBe(200);
        const listPropRpc = (await listProposalsRes.json()) as JsonRpcResponseObject;
        expect(listPropRpc.error).toBeUndefined();
        const listedProposals = (
          listPropRpc.result as {
            structuredContent: { proposals: Array<{ proposal_id: string; branch_id: string }> };
          }
        ).structuredContent.proposals;
        expect(listedProposals.length).toBeGreaterThanOrEqual(1);
        expect(listedProposals.every((p) => p.branch_id === 'branch_br1')).toBe(true);
        expect(listedProposals.some((p) => p.proposal_id === 'prop_nasr_other')).toBe(false);

        // P1-4: Oversized > 1 MiB MCP body MUST be rejected with HTTP 413
        const bigBodyRes = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenBr1}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'h_big',
            method: 'ping',
            params: { pad: 'x'.repeat(1024 * 1024 + 256) },
          }),
        });
        expect(bigBodyRes.status).toBe(413);

        // Revoke tokenBr1 -> HTTP /mcp immediately returns 401
        coreMcpTokenRevokeAction.execute(
          { token_id: singleTokenRes.data.token_id, reason: 'agent_disconnected' },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        );

        const revokedHttp = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenBr1}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 'h3', method: 'ping' }),
        });
        expect(revokedHttp.status).toBe(401);
      } finally {
        await new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
        });
      }
    } finally {
      db.close();
    }
  });
});
