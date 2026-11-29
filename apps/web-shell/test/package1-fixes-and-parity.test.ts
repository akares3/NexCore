import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMcpHttpServer,
  executeRegisteredAction,
  type JsonRpcResponseObject,
} from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { AgentAutoConnector, LocalAgentScanner } from '@nexcore/nexpilot';
import { LocalDeveloperPinProvider, NexCorePluginHarness } from '@nexcore/plugin-harness';
import { isAwesomeBarShortcut, selectInitialFocusTarget } from '@nexcore/ui';
import '@nexcore/inventory';
import '@nexcore/accounting';
import '@nexcore/pos';
import { startWebShellServer } from '../src/server.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

describe('Package 1 — Focus Trap, Arabic Ctrl+K, Plugin Dependencies, Antigravity Connect & MCP Parity', () => {
  it('1.1 & 1.2: smart focus targets first editable input (not X close button) and Ctrl+K works on Arabic keyboard', () => {
    const closeBtn = {
      tagName: 'BUTTON',
      hasAttribute: (name: string) => name === 'data-dialog-close',
      getAttribute: (name: string) => (name === 'data-dialog-close' ? 'true' : null),
    };
    const textInput = {
      tagName: 'INPUT',
      hasAttribute: () => false,
      getAttribute: (name: string) => (name === 'type' ? 'text' : null),
    };
    const fakeContainer = {
      querySelector: () => null,
      querySelectorAll: (selector: string) =>
        selector.includes('button') ? [closeBtn, textInput] : [textInput],
    };

    const chosen = selectInitialFocusTarget(fakeContainer, true);
    expect(chosen).toBe(textInput);

    // Arabic layout sends code='KeyK' with key='ن'
    expect(isAwesomeBarShortcut({ ctrlKey: true, metaKey: false, code: 'KeyK', key: 'ن' })).toBe(
      true,
    );
    expect(isAwesomeBarShortcut({ ctrlKey: true, metaKey: false, code: 'KeyK', key: 'k' })).toBe(
      true,
    );
    expect(isAwesomeBarShortcut({ ctrlKey: false, metaKey: true, code: 'KeyK', key: 'K' })).toBe(
      true,
    );
    expect(isAwesomeBarShortcut({ ctrlKey: true, metaKey: false, code: 'KeyJ', key: 'ت' })).toBe(
      false,
    );
    expect(isAwesomeBarShortcut({ ctrlKey: false, metaKey: false, code: 'KeyK', key: 'k' })).toBe(
      false,
    );
  });

  it(
    '1.3: NexPulse works without NexStock (service businesses) and 1-click cascade disable requires Developer PIN',
    { timeout: 60000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-pkg1-plugins-'));
      tempDirs.push(dir);
      const dbPath = path.join(dir, 'plugins.sqlite');
      const db = openDatabase({ dbPath });
      const actor = { actorId: 'user_owner_default', deviceId: 'device_srv_br1' };

      try {
        applySchemaAndSeeds(db);
        const ownerUser = executeRegisteredAction(
          'core.user.create',
          {
            organization_id: 'org_default',
            name: 'Owner Test',
            role_id: 'role_owner',
            branch_id: 'branch_br1',
            pin_code: '1234',
          },
          { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
        ).data as { id: string };
        const harness = new NexCorePluginHarness();

        // Enable nexbooks & nexpulse without nexstock (service business mode)
        harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexbooks', true, actor);
        harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexkitchen', false, actor);
        harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexcash', false, actor);
        harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexstock', false, actor);
        harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexpulse', true, actor);

        expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexstock')).toBe(false);
        expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexpulse')).toBe(true);

        // Re-enable nexstock -> nexcash -> nexkitchen and verify transitive dependents
        harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexstock', true, actor);
        harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexcash', true, actor);
        harness.setPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexkitchen', true, actor);

        const deps = harness.getActiveDependentPluginIds(
          db,
          'branch_br1',
          'nexcore.plugin.nexcash',
        );
        expect(deps).toContain('nexcore.plugin.nexkitchen');

        const devPin = new LocalDeveloperPinProvider({
          gateFilePath: path.join(dir, 'dev-pin.json'),
          initialPin: '998877',
        });

        const srv = await startWebShellServer({
          db,
          dbPath,
          port: 0,
          host: '127.0.0.1',
          enforceDeveloperPin: true,
          developerPinProvider: devPin,
        });

        try {
          const loginRes = await fetch(`${srv.url}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ user_id: ownerUser.id, pin_code: '1234' }),
          });
          expect(loginRes.status).toBe(200);
          const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';

          // Without cascade_dependents -> 409 with active_dependents and Arabic explanation
          const conflictRes = await fetch(`${srv.url}/api/plugins/toggle`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie },
            body: JSON.stringify({
              plugin_id: 'nexcore.plugin.nexcash',
              enabled: false,
              branch_id: 'branch_br1',
              developer_pin: '998877',
            }),
          });
          expect(conflictRes.status).toBe(409);
          const conflictBody = (await conflictRes.json()) as {
            error?: string;
            active_dependents?: Array<{ id: string }>;
            message_ar?: string;
          };
          expect(conflictBody.error).toContain('PLUGIN_HAS_ACTIVE_DEPENDENTS');
          expect(
            conflictBody.active_dependents?.some((d) => d.id === 'nexcore.plugin.nexkitchen'),
          ).toBe(true);
          expect(conflictBody.message_ar).toContain('الإضافة');

          // With cascade_dependents: true -> disables nexkitchen and nexcash cleanly
          const cascadeRes = await fetch(`${srv.url}/api/plugins/toggle`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie },
            body: JSON.stringify({
              plugin_id: 'nexcore.plugin.nexcash',
              enabled: false,
              cascade_dependents: true,
              branch_id: 'branch_br1',
              developer_pin: '998877',
            }),
          });
          expect(cascadeRes.status).toBe(200);
          const cascadeBody = (await cascadeRes.json()) as {
            ok: boolean;
            disabled_plugin_ids: string[];
          };
          expect(cascadeBody.ok).toBe(true);
          expect(cascadeBody.disabled_plugin_ids).toContain('nexcore.plugin.nexkitchen');
          expect(cascadeBody.disabled_plugin_ids).toContain('nexcore.plugin.nexcash');
        } finally {
          await srv.close();
        }
      } finally {
        db.close();
      }
    },
  );

  it('1.4: Antigravity CLI uses .gemini/config, safely cleans legacy .gemini/antigravity with .bak, and passes NEXCORE_DB to all 5 agents', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-pkg1-agy-'));
    tempDirs.push(dir);
    const homeDir = path.join(dir, 'home');
    const backupsDir = path.join(dir, 'backups');
    const dbPath = path.join(dir, 'active-erp.sqlite');

    // Seed legacy .gemini/antigravity config & skill to verify safe .bak cleanup
    const legacyMcpPath = path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json');
    const legacySkillDir = path.join(homeDir, '.gemini', 'antigravity', 'skills', 'nexcore-erp');
    fs.mkdirSync(legacySkillDir, { recursive: true });
    fs.writeFileSync(path.join(legacySkillDir, 'SKILL.md'), '# old', 'utf8');
    fs.writeFileSync(
      legacyMcpPath,
      JSON.stringify(
        {
          mcpServers: {
            other: { command: 'echo', args: ['ok'] },
            'nexcore-erp': { command: 'node', args: ['old.js'] },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    const agyStatePath = path.join(homeDir, '.gemini', 'antigravity', 'antigravity_state.pbtxt');
    fs.writeFileSync(agyStatePath, 'signed_in: true\n', 'utf8');

    const db = openDatabase({ dbPath });
    try {
      applySchemaAndSeeds(db);
      const connector = new AgentAutoConnector({
        homeDir,
        backupsDir,
        nexcoreDbPath: dbPath,
      });

      const agyConn = connector.connectAgent(db, {
        agentId: 'agy',
        branchId: 'branch_br1',
        issuerUserId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      });

      expect(agyConn.config_path).toBe(path.join(homeDir, '.gemini', 'config', 'mcp_config.json'));
      expect(agyConn.skill_dir).toBe(
        path.join(homeDir, '.gemini', 'config', 'skills', 'nexcore-erp'),
      );
      expect(fs.existsSync(agyConn.config_path)).toBe(true);
      expect(fs.existsSync(path.join(agyConn.skill_dir, 'SKILL.md'))).toBe(true);

      const newAgyJson = JSON.parse(fs.readFileSync(agyConn.config_path, 'utf8')) as {
        mcpServers: Record<string, { env?: Record<string, string> }>;
      };
      expect(newAgyJson.mcpServers['nexcore-erp']?.env?.['NEXCORE_DB']).toBe(path.resolve(dbPath));

      // Legacy config had backup created in backupsDir and nexcore-erp removed while preserving 'other'
      const backupFiles = fs.readdirSync(backupsDir);
      expect(backupFiles.some((f) => f.includes('agy-legacy') && f.endsWith('.bak'))).toBe(true);
      const legacyAfter = JSON.parse(fs.readFileSync(legacyMcpPath, 'utf8')) as {
        mcpServers: Record<string, unknown>;
      };
      expect(legacyAfter.mcpServers['nexcore-erp']).toBeUndefined();
      expect(legacyAfter.mcpServers['other']).toBeDefined();
      expect(fs.existsSync(legacySkillDir)).toBe(false);

      // Verify NEXCORE_DB propagated to claude, codex (TOML), gemini, opencode too
      for (const agentId of ['claude', 'codex', 'gemini', 'opencode'] as const) {
        const conn = connector.connectAgent(db, {
          agentId,
          branchId: 'branch_br1',
          issuerUserId: 'user_owner_default',
          deviceId: 'device_srv_br1',
        });
        const raw = fs.readFileSync(conn.config_path, 'utf8');
        expect(raw).toContain('NEXCORE_DB');
      }

      // Scanner recognizes Antigravity readiness via antigravity_state.pbtxt + %LOCALAPPDATA%\agy\bin
      const localAppData = path.join(dir, 'AppData', 'Local');
      const fakeAgyExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
      const scanner = new LocalAgentScanner({
        platform: 'win32',
        homeDir,
        appDataDir: path.join(dir, 'AppData', 'Roaming'),
        env: {
          PATH: '',
          LOCALAPPDATA: localAppData,
          APPDATA: path.join(dir, 'AppData', 'Roaming'),
        },
        pathExists: (target: string) =>
          path.normalize(target) === path.normalize(fakeAgyExe) || fs.existsSync(target),
        runCommand: () => ({ ok: true, stdout: '2.0.0\n', stderr: '', exitCode: 0 }),
      });
      const agyScan = scanner.scanAll().find((a) => a.id === 'agy');
      expect(agyScan?.installed).toBe(true);
      expect(agyScan?.status).toBe('ready');
    } finally {
      db.close();
    }
  });

  it('1.5: branchMatrix enforces branch scope & real low-stock, MCP logs mcp_token:<id>, and all 5 new read tools work cleanly', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-pkg1-mcp-'));
    tempDirs.push(dir);
    const db = openDatabase({ dbPath: path.join(dir, 'mcp-audit.sqlite') });

    try {
      applySchemaAndSeeds(db);

      // Add a second branch + warehouse + item stocked ONLY in branch_maadi
      db.prepare(
        `INSERT INTO branches (id, organization_id, code, name, is_local_server, is_active, created_at)
         VALUES ('branch_maadi', 'org_default', 'BR-MAADI', 'فرع المعادي', 0, 1, '2026-01-01T00:00:00Z')`,
      ).run();
      db.prepare(
        `INSERT INTO warehouses (id, branch_id, name, is_default_prep_warehouse, is_active, created_at)
         VALUES ('wh_maadi', 'branch_maadi', 'مخزن المعادي', 1, 1, '2026-01-01T00:00:00Z')`,
      ).run();

      const cat = executeRegisteredAction(
        'inventory.category.create',
        { name: 'مخبوزات' },
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      ).data as { id: string };
      const item = executeRegisteredAction(
        'inventory.item.create',
        {
          category_id: cat.id,
          sku: 'CHEESE-01',
          name: 'تشيز كيك لوتس',
          item_type: 'ready_item',
          base_unit: 'piece',
          selling_price_piasters: 9500,
          reorder_level_base_units: 5,
        },
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      ).data as { id: string };

      // Stock 18 pieces in wh_maadi ONLY (0 movements in wh_main_br1)
      executeRegisteredAction(
        'inventory.stock.opening',
        {
          warehouse_id: 'wh_maadi',
          item_id: item.id,
          qty_base_units: 18,
          unit_cost_milli_piasters: 45_000,
        },
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      );

      // Global check: wh_main_br1 has NO stock history -> MUST NOT trigger false low-stock alarm
      const globalMatrix = executeRegisteredAction(
        'inventory.stock.branchMatrix',
        {},
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      ).data as {
        warehouses: Array<{ id: string; branch_id: string }>;
        items: Array<{
          item_id: string;
          is_low_stock: boolean;
          low_stock_warehouse_ids: string[];
        }>;
      };
      const lotusGlobal = globalMatrix.items.find((i) => i.item_id === item.id);
      expect(lotusGlobal?.is_low_stock).toBe(false);
      expect(lotusGlobal?.low_stock_warehouse_ids).toEqual([]);

      // Branch-scoped check: branch_maadi sees ONLY wh_maadi
      const maadiMatrix = executeRegisteredAction(
        'inventory.stock.branchMatrix',
        { branch_id: 'branch_maadi' },
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      ).data as { warehouses: Array<{ warehouse_id: string; branch_id: string }> };
      expect(maadiMatrix.warehouses.map((w) => w.warehouse_id)).toEqual(['wh_maadi']);

      // Seed customer, supplier, shift
      executeRegisteredAction(
        'crm.customer.upsert',
        { name: 'عميل VIP تجريبي', phone: '01099887766' },
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      );
      executeRegisteredAction(
        'inventory.supplier.create',
        { name: 'مورد خامات القهوة', phone: '01122334455' },
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      );
      const taxPolicy = db
        .prepare("SELECT id FROM branch_tax_policies WHERE branch_id = 'branch_br1' LIMIT 1")
        .get() as { id: string };
      executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_owner_default',
          tax_policy_id: taxPolicy.id,
          opening_float_piasters: 50000,
        },
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      );

      // Issue scoped MCP token for branch_br1
      const tokenOut = executeRegisteredAction(
        'core.mcpToken.issue',
        {
          label: 'Audit Token',
          branch_id: 'branch_br1',
          ttl_hours: 24,
          issued_by_user_id: 'user_owner_default',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { token_id: string; token: string };

      // Service account must NEVER be able to login via PIN
      expect(() =>
        executeRegisteredAction(
          'core.auth.verifyPin',
          { user_id: `mcp_token:${tokenOut.token_id}`, pin: '1234' },
          { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
        ),
      ).toThrow();

      // Call MCP JSON-RPC over HTTP and verify tools + actor_id attribution + Blind Close
      const mcpServer = createMcpHttpServer({
        db,
        host: '127.0.0.1',
        port: 0,
        token: 'unused-static-fallback',
      });
      await new Promise<void>((resolve) => mcpServer.listen(0, '127.0.0.1', () => resolve()));
      const addr = mcpServer.address() as AddressInfo;
      const mcpUrl = `http://127.0.0.1:${addr.port}/mcp`;

      try {
        const rpc = async (id: number, method: string, params?: Record<string, unknown>) => {
          const res = await fetch(mcpUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${tokenOut.token}`,
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          });
          return (await res.json()) as JsonRpcResponseObject;
        };

        const listRes = await rpc(1, 'tools/list');
        const toolNames = (
          (listRes.result as { tools: Array<{ name: string }> }).tools ?? []
        ).map((t) => t.name);
        expect(toolNames).toContain('crm.customer.list');
        expect(toolNames).toContain('pos.order.list');
        expect(toolNames).toContain('pos.shift.list');
        expect(toolNames).toContain('inventory.supplier.list');
        expect(toolNames).toContain('inventory.purchase.list');

        // Verify pos.shift.list masks expected_cash_piasters on open shift (Blind Close)
        const shiftCall = await rpc(2, 'tools/call', {
          name: 'pos.shift.list',
          arguments: {},
        });
        const shiftData = (
          shiftCall.result as {
            structuredContent: {
              data: {
                open_shift: {
                  expected_cash_piasters: unknown;
                  sales_total_piasters: unknown;
                } | null;
              };
            };
          }
        ).structuredContent.data;
        expect(shiftData.open_shift).not.toBeNull();
        expect(shiftData.open_shift?.expected_cash_piasters).toBeNull();
        expect(shiftData.open_shift?.sales_total_piasters).toBeNull();

        // Verify crm.customer.list & inventory.supplier.list return real records
        const crmCall = await rpc(3, 'tools/call', { name: 'crm.customer.list', arguments: {} });
        const crmData = (
          crmCall.result as {
            structuredContent: {
              data: { total_count: number; customers: Array<{ name: string }> };
            };
          }
        ).structuredContent.data;
        expect(crmData.total_count).toBeGreaterThanOrEqual(1);
        expect(crmData.customers[0]?.name).toBe('عميل VIP تجريبي');

        const supCall = await rpc(4, 'tools/call', {
          name: 'inventory.supplier.list',
          arguments: {},
        });
        const supData = (
          supCall.result as { structuredContent: { data: { count: number } } }
        ).structuredContent.data;
        expect(supData.count).toBeGreaterThanOrEqual(1);

        // Verify inventory.stock.branchMatrix over MCP enforces branch_br1 scope (cannot see wh_maadi)
        const matCall = await rpc(5, 'tools/call', {
          name: 'inventory.stock.branchMatrix',
          arguments: { branch_id: 'branch_maadi' },
        });
        expect(matCall.error).toBeDefined();

        const ownMatCall = await rpc(6, 'tools/call', {
          name: 'inventory.stock.branchMatrix',
          arguments: {},
        });
        const ownMatData = (
          ownMatCall.result as {
            structuredContent: { data: { warehouses: Array<{ branch_id: string }> } };
          }
        ).structuredContent.data;
        expect(ownMatData.warehouses.every((w) => w.branch_id === 'branch_br1')).toBe(true);

        // Verify audit_logs.actor_id recorded real mcp_token:<id> (NEVER null)
        const auditCall = await rpc(7, 'tools/call', {
          name: 'core.audit.list',
          arguments: { actor_type: 'ai_agent', limit: 20, offset: 0 },
        });
        const auditData = (
          auditCall.result as {
            structuredContent: {
              data: {
                total_count: number;
                entries: Array<{ actor_id: string | null; action_name: string }>;
              };
            };
          }
        ).structuredContent.data;
        expect(auditData.total_count).toBeGreaterThanOrEqual(4);
        expect(auditData.entries.every((r) => r.actor_id === `mcp_token:${tokenOut.token_id}`)).toBe(
          true,
        );
      } finally {
        await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
      }
    } finally {
      db.close();
    }
  });
});
