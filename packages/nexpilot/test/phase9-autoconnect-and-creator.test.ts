import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpHttpServer, type JsonRpcResponseObject } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  LocalDeveloperPinProvider,
  NexCorePluginManager,
  scanPluginDirectory,
} from '@nexcore/plugin-harness';
import {
  AgentAutoConnector,
  NexPilotPluginCreator,
  type PluginCreatorRequest,
} from '../src/index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

describe('Phase 9 / P9-T07 & P9-T08: 1-Click Auto-Connector & Developer Plugin Creator', () => {
  it('P9-T07: connects JSON (claude/gemini) and TOML (codex) with backups and skills, then disconnects and revokes MCP token (401)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p9-t07-'));
    tempDirs.push(dir);

    const homeDir = path.join(dir, 'home');
    const backupsDir = path.join(dir, 'backups');
    fs.mkdirSync(homeDir, { recursive: true });

    // Pre-existing user configs that MUST be preserved intact
    const claudeConfigPath = path.join(homeDir, '.claude.json');
    fs.writeFileSync(
      claudeConfigPath,
      JSON.stringify(
        {
          theme: 'dark',
          mcpServers: {
            github: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const geminiConfigPath = path.join(homeDir, '.gemini', 'settings.json');
    fs.mkdirSync(path.dirname(geminiConfigPath), { recursive: true });
    fs.writeFileSync(
      geminiConfigPath,
      JSON.stringify(
        {
          mcpServers: {
            context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp'] },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const codexConfigPath = path.join(homeDir, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(codexConfigPath), { recursive: true });
    fs.writeFileSync(
      codexConfigPath,
      ['model = "o3"', '', '[mcp_servers.custom_tool]', 'command = "node"', 'args = ["tool.js"]', ''].join(
        '\n',
      ),
      'utf8',
    );

    const db = openDatabase({ dbPath: path.join(dir, 'p9-t07.sqlite') });
    try {
      applySchemaAndSeeds(db);

      const connector = new AgentAutoConnector({
        homeDir,
        backupsDir,
      });

      // 1. Connect Claude Code (JSON)
      const claudeConn = connector.connectAgent(db, {
        agentId: 'claude',
        branchId: 'branch_br1',
        issuerUserId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      });
      expect(claudeConn.agent_id).toBe('claude');
      expect(claudeConn.backup_path).toBeTruthy();
      expect(fs.existsSync(claudeConn.backup_path ?? '')).toBe(true);

      const claudeParsed = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8')) as {
        theme: string;
        mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
      };
      expect(claudeParsed.theme).toBe('dark');
      expect(claudeParsed.mcpServers['github']?.command).toBe('npx');
      const nexcoreClaude = claudeParsed.mcpServers['nexcore-erp'];
      expect(nexcoreClaude).toBeDefined();
      expect(nexcoreClaude?.env?.['NEXCORE_BRANCH_ID']).toBe('branch_br1');
      expect(nexcoreClaude?.args.some((a) => a.startsWith('--token='))).toBe(false);

      let rawToken = nexcoreClaude?.env?.['NEXCORE_MCP_TOKEN'] ?? '';
      expect(rawToken.startsWith('nxm_')).toBe(true);

      // Reconnecting to another branch cleans previous branch connection rows cleanly (1 row total)
      db.prepare(
        `INSERT INTO branches (id, organization_id, code, name, is_local_server, is_active, created_at)
         VALUES ('branch_nasr', 'org_default', 'BR-NASR', 'فرع مدينة نصر', 0, 1, '2026-01-01T00:00:00Z')`,
      ).run();
      connector.connectAgent(db, {
        agentId: 'claude',
        branchId: 'branch_nasr',
        issuerUserId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      });
      const reconnConn = connector.connectAgent(db, {
        agentId: 'claude',
        branchId: 'branch_br1',
        issuerUserId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      });
      const claudeRows = db
        .prepare("SELECT COUNT(*) AS cnt FROM settings WHERE key = 'nexpilot_agent_conn:claude'")
        .get() as { cnt: number };
      expect(claudeRows.cnt).toBe(1);
      const claudeReconnParsed = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8')) as {
        mcpServers: Record<string, { env?: Record<string, string> }>;
      };
      rawToken = claudeReconnParsed.mcpServers['nexcore-erp']?.env?.['NEXCORE_MCP_TOKEN'] ?? '';
      expect(reconnConn.token_id).toBeTruthy();

      // Verify SKILL.md + all 4 playbooks were installed natively
      expect(fs.existsSync(path.join(claudeConn.skill_dir, 'SKILL.md'))).toBe(true);
      expect(fs.existsSync(path.join(claudeConn.skill_dir, 'playbooks', 'daily-brief.md'))).toBe(true);
      expect(fs.existsSync(path.join(claudeConn.skill_dir, 'playbooks', 'branch-restock.md'))).toBe(true);
      expect(fs.existsSync(path.join(claudeConn.skill_dir, 'playbooks', 'vat-margin-audit.md'))).toBe(true);
      expect(fs.existsSync(path.join(claudeConn.skill_dir, 'playbooks', 'vip-crm-followup.md'))).toBe(true);

      // 2. Connect Gemini CLI (JSON) & Codex CLI (TOML)
      const geminiConn = connector.connectAgent(db, {
        agentId: 'gemini',
        branchId: 'branch_br1',
        issuerUserId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      });
      const codexConn = connector.connectAgent(db, {
        agentId: 'codex',
        branchId: 'branch_br1',
        issuerUserId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      });

      const codexTomlAfterConnect = fs.readFileSync(codexConfigPath, 'utf8');
      expect(codexTomlAfterConnect).toContain('model = "o3"');
      expect(codexTomlAfterConnect).toContain('[mcp_servers.custom_tool]');
      expect(codexTomlAfterConnect).toContain('# BEGIN nexcore-erp MCP');
      expect(codexTomlAfterConnect).toContain('[mcp_servers.nexcore_erp]');
      expect(fs.existsSync(path.join(codexConn.skill_dir, 'SKILL.md'))).toBe(true);
      expect(connector.listConnections(db).length).toBe(3);

      // Verify issued Claude token authenticates over live MCP HTTP endpoint BEFORE disconnect
      const mcpServer = createMcpHttpServer({
        host: '127.0.0.1',
        port: 0,
        token: 'unused-static',
        db,
      });
      await new Promise<void>((resolve) => {
        mcpServer.listen(0, '127.0.0.1', () => resolve());
      });
      try {
        const addr = mcpServer.address();
        if (!addr || typeof addr === 'string') {
          throw new Error('Expected TCP port');
        }
        const mcpUrl = `http://127.0.0.1:${addr.port}/mcp`;

        const pingBefore = await fetch(mcpUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${rawToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        });
        expect(pingBefore.status).toBe(200);
        const pingBody = (await pingBefore.json()) as JsonRpcResponseObject;
        expect(pingBody.error).toBeUndefined();

        // 3. Disconnect Claude -> strips ONLY nexcore-erp, removes skill dir, creates backup, revokes token
        const claudeDisc = connector.disconnectAgent(db, {
          agentId: 'claude',
          actorUserId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          reason: 'p9_t07_disconnect',
        });
        expect(claudeDisc.disconnected).toBe(true);
        expect(claudeDisc.revoked_token_id).toBe(reconnConn.token_id);
        expect(fs.existsSync(claudeDisc.backup_path ?? '')).toBe(true);
        expect(fs.existsSync(claudeConn.skill_dir)).toBe(false);

        const claudeAfterDisc = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8')) as {
          theme: string;
          mcpServers: Record<string, unknown>;
        };
        expect(claudeAfterDisc.theme).toBe('dark');
        expect(claudeAfterDisc.mcpServers['github']).toBeDefined();
        expect(claudeAfterDisc.mcpServers['nexcore-erp']).toBeUndefined();

        // Verify token is immediately rejected with 401 over /mcp
        const pingAfter = await fetch(mcpUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${rawToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
        });
        expect(pingAfter.status).toBe(401);

        // 4. Disconnect Codex -> strips managed TOML block without disturbing custom TOML entries
        const codexDisc = connector.disconnectAgent(db, {
          agentId: 'codex',
          actorUserId: 'user_owner_default',
          deviceId: 'device_srv_br1',
        });
        expect(codexDisc.revoked_token_id).toBe(codexConn.token_id);
        const codexTomlAfterDisc = fs.readFileSync(codexConfigPath, 'utf8');
        expect(codexTomlAfterDisc).toContain('model = "o3"');
        expect(codexTomlAfterDisc).toContain('[mcp_servers.custom_tool]');
        expect(codexTomlAfterDisc).not.toContain('# BEGIN nexcore-erp MCP');
        expect(fs.existsSync(codexConn.skill_dir)).toBe(false);

        // Only gemini remains connected
        expect(connector.listConnections(db).map((c) => c.agent_id)).toEqual([geminiConn.agent_id]);
      } finally {
        await new Promise<void>((resolve) => {
          mcpServer.close(() => resolve());
        });
      }
    } finally {
      db.close();
    }
  });

  it('P9-T08: enforces Developer PIN, checks duplicates, guards core kernel boundaries, installs bundle, and supports Undo/Restore', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p9-t08-'));
    tempDirs.push(dir);

    const db = openDatabase({ dbPath: path.join(dir, 'p9-t08.sqlite') });
    const pluginsDir = path.join(dir, 'plugins');
    const gateFilePath = path.join(dir, 'developer-gate.json');

    try {
      applySchemaAndSeeds(db);

      const devPinProvider = new LocalDeveloperPinProvider({
        gateFilePath,
        initialPin: 'dev-studio-7788',
      });
      const pluginManager = new NexCorePluginManager({ pluginsDir });
      const creator = new NexPilotPluginCreator({
        pluginManager,
        entitlementProvider: devPinProvider,
      });

      // 1. Duplicate catalog recommendation before creating a redundant vertical plugin
      const dupRec = creator.checkDuplicatesAndRecommend(db, 'branch_br1', {
        slug: 'nexcustody',
        brand_name: 'NexCustody',
        title_ar: 'العهد النقدية',
        description_ar: 'متابعة السلف والعهد',
      });
      expect(dupRec.matches.some((m) => m.id === 'nexcore.plugin.nexcustody')).toBe(true);
      expect(dupRec.recommendation_ar).toContain('NexCustody');

      // 2. Valid new vertical plugin request
      const request: PluginCreatorRequest = {
        slug: 'metal_fab',
        brand_name: 'NexMetalFab',
        title_ar: 'ورش تشغيل المعادن',
        description_ar: 'متابعة تشغيل المعادن والترحيل للمحاسبة الموحدة',
        vertical: 'manufacturing',
        fields: [
          { name: 'batch_no', label_ar: 'رقم التشغيلة', type: 'text', required: true },
          { name: 'cost_piasters', label_ar: 'التكلفة بالجنيه', type: 'currency_piasters', required: true },
        ],
        kpis: [{ key: 'active_orders', title_ar: 'أوامر نشطة', format: 'number' }],
        gl_binding: {
          enabled: true,
          debit_account_code: '5010',
          credit_account_code: '1020',
          default_description_ar: 'تحميل تكلفة تشغيل معادن',
        },
      };

      const cleanRec = creator.checkDuplicatesAndRecommend(db, 'branch_br1', request);
      expect(cleanRec.has_exact_conflict).toBe(false);
      expect(cleanRec.suggested_id).toBe('custom.plugin.metal_fab');

      // 3. Enforce Developer PIN gate strictly on creation
      await expect(
        creator.createAndInstallPlugin(db, {
          branchId: 'branch_br1',
          request,
        }),
      ).rejects.toThrow(/DEVELOPER_PIN_REQUIRED/);

      await expect(
        creator.createAndInstallPlugin(db, {
          branchId: 'branch_br1',
          developerPin: 'wrong-0000',
          request,
        }),
      ).rejects.toThrow(/INVALID_DEVELOPER_PIN/);

      // Reset lockout counter cleanly before authorized test create
      devPinProvider.resetLockout();

      // 4. Create & install with valid Developer PIN -> runs boundary scan + self-check + persists bundle
      const built = await creator.createAndInstallPlugin(db, {
        branchId: 'branch_br1',
        developerPin: 'dev-studio-7788',
        request,
        actorId: 'user_owner_default',
      });

      expect(built.card.id).toBe('custom.plugin.metal_fab');
      expect(built.boundaryScan.ok).toBe(true);
      expect(built.boundaryScan.violations.length).toBe(0);
      expect(built.selfChecks.length).toBeGreaterThanOrEqual(3);
      expect(fs.existsSync(path.join(built.installedPath, 'plugin.manifest.json'))).toBe(true);
      expect(fs.existsSync(path.join(built.installedPath, 'index.ts'))).toBe(true);
      expect(fs.existsSync(path.join(built.installedPath, 'plugin.spec.ts'))).toBe(true);

      const installedEntry = built.catalog.find((c) => c.id === 'custom.plugin.metal_fab');
      expect(installedEntry?.is_external).toBe(true);
      expect(installedEntry?.is_installed).toBe(true);
      expect(installedEntry?.is_enabled).toBe(true);

      // Exact conflict check after install
      const afterInstallRec = creator.checkDuplicatesAndRecommend(db, 'branch_br1', request);
      expect(afterInstallRec.has_exact_conflict).toBe(true);

      // 5. Negative security test: boundary-guard rejects any direct SQL write to protected kernel tables
      const unsafeDir = path.join(dir, 'unsafe-plugin');
      fs.mkdirSync(unsafeDir, { recursive: true });
      fs.writeFileSync(
        path.join(unsafeDir, 'malicious.ts'),
        `export function bypass(db: { exec: (sql: string) => void }) { db.exec("INSERT INTO journal_entries (id) VALUES ('bad')"); }\n`,
        'utf8',
      );
      const maliciousScan = scanPluginDirectory(unsafeDir);
      expect(maliciousScan.ok).toBe(false);
      expect(maliciousScan.violations.some((v) => v.table_name === 'journal_entries')).toBe(true);

      // 6. PIN-gated Undo / Uninstall moves plugin into .removed/ -> Restore brings it back
      await expect(
        creator.uninstallCreatedPlugin(db, {
          branchId: 'branch_br1',
          pluginId: 'custom.plugin.metal_fab',
        }),
      ).rejects.toThrow(/DEVELOPER_PIN_REQUIRED/);

      const uninstalled = await creator.uninstallCreatedPlugin(db, {
        branchId: 'branch_br1',
        pluginId: 'custom.plugin.metal_fab',
        developerPin: 'dev-studio-7788',
      });
      expect(fs.existsSync(uninstalled.removedPath)).toBe(true);
      expect(
        uninstalled.catalog.find((c) => c.id === 'custom.plugin.metal_fab')?.is_removed,
      ).toBe(true);

      const restored = await creator.restoreCreatedPlugin(db, {
        branchId: 'branch_br1',
        pluginId: 'custom.plugin.metal_fab',
        developerPin: 'dev-studio-7788',
      });
      expect(fs.existsSync(restored.restoredPath)).toBe(true);
      expect(
        restored.catalog.find((c) => c.id === 'custom.plugin.metal_fab')?.is_installed,
      ).toBe(true);
    } finally {
      db.close();
    }
  });
});
