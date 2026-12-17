import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  handleMcpJsonRpcRequest,
  hashPinOrPassword,
  listRegisteredActions,
  type McpTokenAuthResult,
} from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import {
  DEFAULT_CAPABILITY_SEAMS,
  NexCorePluginHarness,
  resolvePluginIdForAction,
} from '@nexcore/plugin-harness';
import { seedCairoDemoDatabase } from '../src/demo-seed.js';
import { startWebShellServer, type RunningWebShellServer } from '../src/server.js';
import { clientPluginCatalog } from '../client/src/plugins/descriptors.js';
import type { BootstrapData } from '../client/src/lib/types.js';

const tempDirs: string[] = [];
const activeServers: RunningWebShellServer[] = [];
const openDbs: Array<ReturnType<typeof openDatabase>> = [];

function createTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return path.join(dir, 'runtime.sqlite');
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.close();
    }
  }
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    if (db) {
      try {
        db.close();
      } catch {
        // already closed
      }
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

async function loginAsOwner(baseUrl: string, pin = '1234'): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: 'user_owner_default', pin_code: pin }),
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie');
  expect(cookie).toBeTruthy();
  return (cookie ?? '').split(';')[0] ?? '';
}

describe('Pre-Phase 10 Pillar 2: Everything-is-a-Plugin Runtime, 403 Lock, 5 Seams, Hooks, Client Registry & Presets', () => {
  it('boots NexCorePluginRuntime with 7 official server plugins, resolves all 5 Capability Seams, and enforces 403 PLUGIN_DISABLED on Server & MCP while keeping NexBooks GL readable', { timeout: 60000 }, async () => {
    const dbPath = createTempDbPath('nexcore-p2-runtime-');
    const db = openDatabase({ dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    db.prepare('UPDATE users SET pin_code_hash = ? WHERE id = ?').run(
      hashPinOrPassword('1234'),
      'user_owner_default',
    );

    const server = await startWebShellServer({
      db,
      dbPath,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    // 1. Verify NexCorePluginRuntime loaded all 7 official plugins
    const loaded = server.runtime.listLoadedPlugins();
    expect(loaded).toEqual(
      expect.arrayContaining([
        'nexcore.plugin.nexbooks',
        'nexcore.plugin.nexstock',
        'nexcore.plugin.nexcash',
        'nexcore.plugin.nexcrm',
        'nexcore.plugin.nexkitchen',
        'nexcore.plugin.nexpulse',
        'nexcore.plugin.nexpilot',
      ]),
    );

    // 2. Verify all 5 Capability Seams resolve real providers via runtime.resolveProvider(...)
    for (const seam of DEFAULT_CAPABILITY_SEAMS) {
      expect(server.runtime.resolveProvider(seam.name)).toBeTruthy();
    }

    const cookie = await loginAsOwner(server.url, '1234');
    const headers = { Cookie: cookie, 'Content-Type': 'application/json' };

    // 3. Disable NexCash on branch_br1 -> HTTP routes & /api/action & MCP MUST return 403 PLUGIN_DISABLED
    const toggleOff = await fetch(`${server.url}/api/plugins/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br1',
        plugin_id: 'nexcore.plugin.nexcash',
        enabled: false,
        cascade_dependents: true,
      }),
    });
    expect(toggleOff.status).toBe(200);

    // Server route for NexCash (/api/orders) blocked with 403 PLUGIN_DISABLED
    const ordersRes = await fetch(`${server.url}/api/orders?branch_id=branch_br1`, { headers });
    expect(ordersRes.status).toBe(403);
    const ordersJson = (await ordersRes.json()) as { ok: boolean; code?: string; plugin_id?: string };
    expect(ordersJson.ok).toBe(false);
    expect(ordersJson.code).toBe('PLUGIN_DISABLED');
    expect(ordersJson.plugin_id).toBe('nexcore.plugin.nexcash');

    // /api/action targeting pos.order.list blocked with 403 PLUGIN_DISABLED
    const actionRes = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'pos.order.list',
        payload: { branch_id: 'branch_br1' },
      }),
    });
    expect(actionRes.status).toBe(403);
    const actionJson = (await actionRes.json()) as { code?: string; error?: string };
    expect(actionJson.code).toBe('PLUGIN_DISABLED');

    // MCP tools/call (read) AND nexpilot.proposal.propose targeting pos.* blocked with 403 PLUGIN_DISABLED
    const mcpAuth: McpTokenAuthResult = { authorized: true, source: 'static', allBranches: true };
    const mcpRead = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'pos.order.list', arguments: { branch_id: 'branch_br1' } },
      },
      { db, auth: mcpAuth },
    );
    expect(mcpRead?.error?.code).toBe(-32003);
    expect((mcpRead?.error?.data as { httpStatus?: number; error?: string } | undefined)?.httpStatus).toBe(403);
    expect((mcpRead?.error?.data as { error?: string } | undefined)?.error).toBe('PLUGIN_DISABLED');

    const mcpPropose = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'nexpilot.proposal.propose',
          arguments: {
            branch_id: 'branch_br1',
            action_name: 'pos.shift.list',
            summary_ar: 'قراءة الورديات',
            payload: { branch_id: 'branch_br1' },
          },
        },
      },
      { db, auth: mcpAuth },
    );
    expect(mcpPropose?.error?.code).toBe(-32003);
    expect((mcpPropose?.error?.data as { error?: string } | undefined)?.error).toBe('PLUGIN_DISABLED');

    // Historical GL data in NexBooks AND decoupled NexCRM MUST stay 100% accessible!
    const accRes = await fetch(`${server.url}/api/accounting/overview?branch_id=branch_br1`, { headers });
    expect(accRes.status).toBe(200);
    const accJson = (await accRes.json()) as { ok: boolean; balances: { is_balanced: boolean } };
    expect(accJson.ok).toBe(true);
    expect(accJson.balances.is_balanced).toBe(true);

    const crmRes = await fetch(`${server.url}/api/customers?branch_id=branch_br1`, { headers });
    expect(crmRes.status).toBe(200);

    // Disable NexPilot -> /api/proposals AND MCP nexpilot.proposal.list blocked with 403 PLUGIN_DISABLED
    await fetch(`${server.url}/api/plugins/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch_id: 'branch_br1',
        plugin_id: 'nexcore.plugin.nexpilot',
        enabled: false,
      }),
    });
    const propRes = await fetch(`${server.url}/api/proposals?branch_id=branch_br1`, { headers });
    expect(propRes.status).toBe(403);
    const mcpPropList = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'nexpilot.proposal.list', arguments: { branch_id: 'branch_br1' } },
      },
      { db, auth: mcpAuth },
    );
    expect((mcpPropList?.error?.data as { error?: string } | undefined)?.error).toBe('PLUGIN_DISABLED');
  });

  it('fires decoupled runtime hooks (pos.order.completed) for NexCRM only when enabled, and switches all 5 vertical presets cleanly', { timeout: 60000 }, async () => {
    const dbPath = createTempDbPath('nexcore-p2-hooks-');
    const db = openDatabase({ dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    db.prepare('UPDATE users SET pin_code_hash = ? WHERE id = ?').run(
      hashPinOrPassword('1234'),
      'user_owner_default',
    );

    const server = await startWebShellServer({
      db,
      dbPath,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const cookie = await loginAsOwner(server.url, '1234');
    const headers = { Cookie: cookie, 'Content-Type': 'application/json' };

    // Ensure retail preset is active (NexCash + NexCRM enabled, NexKitchen disabled)
    const bootRes = await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, { headers });
    const bootJson = (await bootRes.json()) as {
      data: {
        open_shift: { id: string } | null;
        branches: Array<{ id: string; tax_policy_id: string }>;
        runtime_loaded_plugins: string[];
      };
    };
    expect(bootJson.data.runtime_loaded_plugins).toHaveLength(9);
    expect(bootJson.data.runtime_loaded_plugins).toContain('nexcore.plugin.nexreports');
    expect(bootJson.data.runtime_loaded_plugins).toContain('nexcore.plugin.nexcustody');
    let shiftId = bootJson.data.open_shift?.id;
    if (!shiftId) {
      const taxPolicyId =
        bootJson.data.branches.find((b) => b.id === 'branch_br1')?.tax_policy_id ??
        'tax_policy_br1_v1';
      const openShiftRes = (await (
        await fetch(`${server.url}/api/action`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'pos.shift.open',
            payload: {
              branch_id: 'branch_br1',
              cashier_user_id: 'user_owner_default',
              device_id: 'device_srv_br1',
              tax_policy_id: taxPolicyId,
              opening_float_piasters: 0,
            },
          }),
        })
      ).json()) as { result: { data: { shift_id: string } } };
      shiftId = openShiftRes.result.data.shift_id;
    }
    expect(shiftId).toBeTruthy();

    // Complete an order via /api/action -> emits pos.order.completed -> NexCRM receives hook, NexKitchen does NOT
    const createOrd = (await (
      await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'pos.order.create',
          payload: { branch_id: 'branch_br1', shift_id: shiftId, order_type: 'takeaway' },
        }),
      })
    ).json()) as { result: { data: { order_id: string } } };

    const addRes = (await (
      await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'pos.order.addItems',
          payload: { order_id: createOrd.result.data.order_id, items: [{ item_id: 'item_tee_blk_l', quantity: 1 }] },
        }),
      })
    ).json()) as { result: { data: { total_piasters: number } } };

    const payRes = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'pos.order.payAndComplete',
        payload: {
          order_id: createOrd.result.data.order_id,
          payments: [{ payment_method: 'cash', amount_piasters: addRes.result.data.total_piasters }],
        },
      }),
    });
    expect(payRes.status).toBe(200);
    expect(
      server.hookLog.some(
        (h) => h.event === 'pos.order.completed' && h.pluginId === 'nexcore.plugin.nexcrm',
      ),
    ).toBe(true);
    expect(
      server.hookLog.some(
        (h) => h.event === 'pos.order.completed' && h.pluginId === 'nexcore.plugin.nexkitchen',
      ),
    ).toBe(false);

    // Test flexible vertical presets: fnb -> services -> contracting -> furniture -> retail
    for (const preset of ['fnb', 'services', 'contracting', 'furniture', 'retail'] as const) {
      const presetRes = await fetch(`${server.url}/api/plugins/preset`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ branch_id: 'branch_br1', preset }),
      });
      expect(presetRes.status).toBe(200);
      const presetJson = (await presetRes.json()) as { active_preset: string };
      expect(presetJson.active_preset).toBe(preset);
    }

    // Verify services preset turns OFF nexcash & nexkitchen & nexstock while keeping nexbooks & nexcrm ON
    await fetch(`${server.url}/api/plugins/preset`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ branch_id: 'branch_br1', preset: 'services' }),
    });
    const harness = new NexCorePluginHarness();
    expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexcash')).toBe(false);
    expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexkitchen')).toBe(false);
    expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexstock')).toBe(false);
    expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexbooks')).toBe(true);
    expect(harness.isPluginEnabled(db, 'branch_br1', 'nexcore.plugin.nexcrm')).toBe(true);

    const servicesBoot = (await (
      await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, { headers })
    ).json()) as { data: { active_preset: string } };
    expect(servicesBoot.data.active_preset).toBe('services');
  });

  it('verifies exhaustive Action->Plugin mapping and ClientPluginRegistry lazy-loading contract', () => {
    const actions = listRegisteredActions();
    expect(actions.length).toBeGreaterThan(30);

    for (const meta of actions) {
      const resolved = resolvePluginIdForAction(meta.name);
      if (meta.name.startsWith('crm.')) {
        expect(resolved).toBe('nexcore.plugin.nexcrm');
      } else if (meta.name === 'inventory.branch.setup' || meta.name.startsWith('core.') || meta.name.startsWith('system.')) {
        expect(resolved).toBeNull();
      } else if (meta.name.startsWith('kds.') || meta.name.startsWith('pos.delivery.') || meta.name.startsWith('pos.aggregator.')) {
        expect(resolved).toBe('nexcore.plugin.nexkitchen');
      } else if (meta.name.startsWith('accounting.')) {
        expect(resolved).toBe('nexcore.plugin.nexbooks');
      } else if (meta.name.startsWith('inventory.')) {
        expect(resolved).toBe('nexcore.plugin.nexstock');
      } else if (meta.name.startsWith('nexpilot.')) {
        expect(resolved).toBe('nexcore.plugin.nexpilot');
      } else if (meta.name.startsWith('custody.')) {
        expect(resolved).toBe('nexcore.plugin.nexcustody');
      } else if (meta.name.startsWith('pos.')) {
        expect(['nexcore.plugin.nexcash', 'nexcore.plugin.nexkitchen']).toContain(resolved);
      }
    }

    // ClientPluginRegistry holds all 7 official plugins + 3 upcoming Phase 12 verticals
    const allClientPlugins = clientPluginCatalog.listAll();
    const ids = allClientPlugins.map((p) => p.pluginId);
    expect(ids).toEqual(
      expect.arrayContaining([
        'nexcore.plugin.nexcash',
        'nexcore.plugin.nexstock',
        'nexcore.plugin.nexbooks',
        'nexcore.plugin.nexcrm',
        'nexcore.plugin.nexkitchen',
        'nexcore.plugin.nexpulse',
        'nexcore.plugin.nexpilot',
        'nexcore.plugin.nexcustody',
        'nexcore.plugin.nexcontracting',
        'nexcore.plugin.nexfurniture',
      ]),
    );

    // Verify route ownership mapping & lazy bindings in registry.ts
    expect(clientPluginCatalog.getRouteOwnerPluginId('pos')).toBe('nexcore.plugin.nexcash');
    expect(clientPluginCatalog.getRouteOwnerPluginId('customers')).toBe('nexcore.plugin.nexcrm');
    expect(clientPluginCatalog.getRouteOwnerPluginId('accounting')).toBe('nexcore.plugin.nexbooks');

    const registrySource = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web-shell/client/src/plugins/registry.ts'),
      'utf8',
    );
    expect(registrySource).toContain("import('../pages/PosPage')");
    expect(registrySource).toContain("import('../pages/CustomersPage')");
    expect(registrySource).toContain("import('../pages/AccountingPage')");

    // Verify disabled plugins omit shortcuts
    const mockBootstrap = {
      plugins: [
        { manifest: { id: 'nexcore.plugin.nexcash' }, is_enabled: false },
        { manifest: { id: 'nexcore.plugin.nexcrm' }, is_enabled: true },
        { manifest: { id: 'nexcore.plugin.nexbooks' }, is_enabled: true },
      ],
    } as unknown as BootstrapData;
    const shortcuts = clientPluginCatalog.getEnabledShortcuts(mockBootstrap, 'owner');
    expect(shortcuts.some((s) => s.route === 'pos')).toBe(false);
    expect(shortcuts.some((s) => s.route === 'customers')).toBe(true);

    // Verify App.tsx has ZERO static imports of sector/plugin pages (true lazy loading!)
    const appSource = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web-shell/client/src/App.tsx'),
      'utf8',
    );
    for (const forbiddenStaticPage of [
      "from './pages/PosPage'",
      "from './pages/OrdersPage'",
      "from './pages/ShiftsPage'",
      "from './pages/KdsPage'",
      "from './pages/CatalogPage'",
      "from './pages/StockPage'",
      "from './pages/PurchasesPage'",
      "from './pages/CustomersPage'",
      "from './pages/AccountingPage'",
      "from './pages/PilotPage'",
      "from './pages/DashboardPage'",
    ]) {
      expect(appSource).not.toContain(forbiddenStaticPage);
    }
  });
});
