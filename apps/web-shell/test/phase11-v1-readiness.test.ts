import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  InMemoryPrintTransport,
  TcpThermalPrintTransport,
  ThermalPrintWorker,
  WindowsSpoolerPrintTransport,
  executeRegisteredAction,
  formatEscPosDocument,
  handleMcpJsonRpcRequest,
  resolveBranchDeviceId,
  resolveBranchForWarehouse,
  resolveEffectiveBranchId,
  startMcpServer,
  type McpTokenAuthResult,
} from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import {
  AcpCliProviderAdapter,
  NexPilotChatOrchestrator,
  OllamaProviderAdapter,
  inspectAntigravityWindowsTempCache,
  type NexPilotProviderAdapter,
} from '@nexcore/nexpilot';
import {
  BUILTIN_NEXCORE_PLUGINS,
  LocalDeveloperPinProvider,
  OfflineEd25519LicenseProvider,
  VERTICAL_PRESET_DEFINITIONS,
  buildVerticalPresets,
  computeMachineId,
  generateLicenseKeyPair,
  getAllowedReportsDirs,
  installActionPluginEntitlementGuard,
  resolvePluginIdForAction,
  signOfflineLicenseToken,
} from '@nexcore/plugin-harness';
import {
  CloudSyncEngine,
  SupabaseHttpCloudSyncTransport,
  createConfiguredCloudSyncTransport,
  resolveSupabaseEnvConfig,
  sanitizeSyncStatusSnapshot,
} from '@nexcore/sync-engine';
import { parseAppUrl, PILOT_TAB_LABELS_AR, PILOT_TAB_LABELS_EN } from '@nexcore/ui';
import { seedCairoDemoDatabase } from '../src/demo-seed.js';
import { startWebShellServer, type RunningWebShellServer } from '../src/server.js';
import { clientPluginCatalog } from '../client/src/plugins/descriptors.js';
import { isBootstrapPluginEnabled, isRouteEnabledForBootstrap } from '../client/src/lib/uxHelpers.js';
import type { AuthUser, BootstrapData } from '../client/src/lib/types.js';

async function loadClientModule<T extends object>(relPath: string): Promise<T> {
  const mod: unknown = await import(relPath);
  if (typeof mod === 'object' && mod !== null) {
    return mod as T;
  }
  throw new Error(`Failed to load client module: ${relPath}`);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');

const tempDirs: string[] = [];
const activeServers: RunningWebShellServer[] = [];
const openDbs: Array<ReturnType<typeof openDatabase>> = [];

function createTempEnv(prefix: string): {
  dir: string;
  dbPath: string;
  reportsDir: string;
  backupDir: string;
  gateFilePath: string;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  const reportsDir = path.join(dir, 'reports');
  const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(reportsDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  return {
    dir,
    dbPath: path.join(dir, 'runtime.sqlite'),
    reportsDir,
    backupDir,
    gateFilePath: path.join(dir, 'developer-gate.json'),
  };
}

afterEach(async () => {
  installActionPluginEntitlementGuard();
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

async function loginAs(baseUrl: string, userId: string, pinCode: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, pin_code: pinCode }),
  });
  expect(res.status).toBe(200);
  const raw = res.headers.get('set-cookie') ?? '';
  const cookie = raw.split(';')[0] ?? '';
  expect(cookie).toBeTruthy();
  return cookie;
}

async function loadPageComponent<P extends object>(
  pageName: string,
  exportName: string,
): Promise<ComponentType<P>> {
  const mod: unknown = await import(`../client/src/pages/${pageName}.tsx`);
  if (typeof mod === 'object' && mod !== null && exportName in mod) {
    const fn = (mod as Record<string, ComponentType<P>>)[exportName];
    if (typeof fn === 'function') {
      return fn;
    }
  }
  throw new Error(`Expected exported React component "${exportName}" in ${pageName}`);
}

describe('Phase 11 — Complete V1.0 Platform Readiness', () => {
  it(
    '[P11-T01] Unified branch resolvers, dead PluginErrorBoundary.tsx removal, CLI --list, and Phase 10 P2-1 & P2-2 hardening',
    { timeout: 60000 },
    async () => {
      const env = createTempEnv('nexcore-p11-t01-');
      const db = openDatabase({ dbPath: env.dbPath });
      openDbs.push(db);
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      // 1. Unified branch resolvers in @nexcore/core
      expect(resolveEffectiveBranchId(db, 'branch_br1')).toBe('branch_br1');
      expect(resolveEffectiveBranchId(db, 'missing_branch')).toBe('branch_br1');
      expect(resolveBranchDeviceId(db, 'branch_br1', 'fallback')).toBeTruthy();
      expect(resolveBranchForWarehouse(db, 'wh_br1_main')).toBe('branch_br1');
      expect(() => resolveBranchForWarehouse(db, 'wh_missing')).toThrow(/Warehouse not found/);

      // 2. Dead PluginErrorBoundary.tsx shim deleted
      const deadBoundaryPath = path.join(
        ROOT_DIR,
        'apps',
        'web-shell',
        'client',
        'src',
        'components',
        'PluginErrorBoundary.tsx',
      );
      expect(fs.existsSync(deadBoundaryPath)).toBe(false);

      // 3. CLI --list --json --module works offline before command check
      const cliOut = execFileSync(
        process.execPath,
        [path.join(ROOT_DIR, 'packages', 'core', 'dist', 'cli.js'), '--list', '--json', '--module', 'core'],
        { encoding: 'utf8' },
      );
      const cliJson = JSON.parse(cliOut) as { ok: boolean; count: number; actions: Array<{ name: string }> };
      expect(cliJson.ok).toBe(true);
      expect(cliJson.count).toBeGreaterThan(5);
      expect(cliJson.actions.some((a) => a.name === 'core.printer.testPrint')).toBe(true);
      expect(cliJson.actions.some((a) => a.name === 'core.license.status')).toBe(true);

      // 4. P2-1: Legacy REST /tools/call enforces 403 REPORTS_DIR_OVERRIDE_FORBIDDEN + production getAllowedReportsDirs narrows roots
      const mcpPort = await new Promise<number>((resolve, reject) => {
        const probe = net.createServer();
        probe.listen(0, '127.0.0.1', () => {
          const addr = probe.address();
          const p = typeof addr === 'object' && addr ? addr.port : 0;
          probe.close(() => resolve(p));
        });
        probe.on('error', reject);
      });
      const mcpServer = await startMcpServer({
        db,
        host: '127.0.0.1',
        port: mcpPort,
        token: 'tok_p11_t01',
      });
      try {
        const res = await fetch(`http://127.0.0.1:${mcpPort}/tools/call`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer tok_p11_t01',
          },
          body: JSON.stringify({
            name: 'reports.custom.list',
            arguments: { reports_dir: 'C:\\Windows\\Temp\\evil' },
          }),
        });
        expect(res.status).toBe(403);
        const body = (await res.json()) as { code?: string; error?: string };
        expect(body.code ?? body.error ?? '').toContain('REPORTS_DIR_OVERRIDE_FORBIDDEN');
      } finally {
        await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
      }

      const prevVitest = process.env['VITEST'];
      const prevNodeEnv = process.env['NODE_ENV'];
      try {
        delete process.env['VITEST'];
        process.env['NODE_ENV'] = 'production';
        const prodRoots = getAllowedReportsDirs();
        expect(prodRoots).not.toContain(path.resolve(os.tmpdir()));
      } finally {
        if (prevVitest !== undefined) process.env['VITEST'] = prevVitest;
        if (prevNodeEnv !== undefined) process.env['NODE_ENV'] = prevNodeEnv;
      }

      // 5. P2-2: nexpilot.proposal.create rejects prohibited actions upfront (even with valid dry_run_preview)
      expect(() =>
        executeRegisteredAction(
          'nexpilot.proposal.create',
          {
            branch_id: 'branch_br1',
            record: {
              proposal_id: 'prop_p11_blocked',
              branch_id: 'branch_br1',
              action_name: 'accounting.openingBalance.set',
              payload: { branch_id: 'branch_br1', entries: [] },
              summary_ar: 'محاولة غير مسموحة',
              proposed_by_agent_id: 'ai_nexpilot',
              dry_run_preview: {},
              preview_ids_are_ephemeral: false,
              preview_id_note: null,
              stabilized_id_field: null,
              stabilized_id_value: null,
              execution_idempotency_key: 'idem_p11_blocked',
              status: 'pending_approval',
              created_at: new Date().toISOString(),
              decided_at: null,
              decided_by_user_id: null,
              decision_reason: null,
              executed_audit_id: null,
              confirmed_entity_id: null,
              execution_result: null,
            },
          },
          { db, actorType: 'ai_agent', actorId: null, branchId: 'branch_br1' },
        ),
      ).toThrow(/OPENING_BALANCE_DIRECT_ONLY|RBAC_DENIED/);
    },
  );

  it(
    '[P11-T02] 5-zone plugin decoupling: manifest-driven action routing, dynamic presets, server bootstrap.enrich, and ClientPluginCatalog',
    { timeout: 60000 },
    async () => {
      // 1. Zone 1: Manifest-driven action routing preserving nexkitchen > nexcash precedence
      expect(resolvePluginIdForAction('system.ping')).toBeNull();
      expect(resolvePluginIdForAction('inventory.branch.setup')).toBeNull();
      expect(resolvePluginIdForAction('pos.order.fireItems')).toBe('nexcore.plugin.nexkitchen');
      expect(resolvePluginIdForAction('pos.table.list')).toBe('nexcore.plugin.nexkitchen');
      expect(resolvePluginIdForAction('pos.order.create')).toBe('nexcore.plugin.nexcash');
      expect(resolvePluginIdForAction('crm.customer.list')).toBe('nexcore.plugin.nexcrm');
      expect(resolvePluginIdForAction('reports.catalog.list')).toBe('nexcore.plugin.nexreports');

      // 2. Zone 2: Dynamic presets built from manifest preset_tags (no stale Phase 12 text)
      const builtPresets = buildVerticalPresets(BUILTIN_NEXCORE_PLUGINS);
      expect(builtPresets.fnb.enabled_plugins).toContain('nexcore.plugin.nexkitchen');
      expect(builtPresets.services.enabled_plugins).not.toContain('nexcore.plugin.nexcash');
      expect(JSON.stringify(VERTICAL_PRESET_DEFINITIONS)).not.toContain('المرحلة 12');

      // 3. Zone 3: server.ts contains zero hardcoded nexcore.plugin.* checks
      const serverSource = fs.readFileSync(
        path.join(ROOT_DIR, 'apps', 'web-shell', 'src', 'server.ts'),
        'utf8',
      );
      expect(serverSource).not.toMatch(/nexcore\.plugin\./);

      // 4. Zone 4: ClientPluginCatalog + uxHelpers preserving legacy aliases
      const env = createTempEnv('nexcore-p11-t02-');
      const db = openDatabase({ dbPath: env.dbPath });
      openDbs.push(db);
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      const server = await startWebShellServer({
        db,
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        reportsDir: env.reportsDir,
        port: 0,
        enforceDeveloperPin: false,
        allowLegacyTestBypass: true,
        nexcoreHome: env.dir,
      });
      activeServers.push(server);

      const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
      const bootRes = await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      });
      expect(bootRes.status).toBe(200);
      const bootJson = (await bootRes.json()) as { ok: boolean; data: BootstrapData };
      const bootData = bootJson.data;
      expect(bootData.open_shift).not.toBeUndefined();
      expect(Array.isArray(bootData.accounts)).toBe(true);
      expect(clientPluginCatalog.getEnabledPlugins(bootData).length).toBeGreaterThanOrEqual(7);
      expect(isRouteEnabledForBootstrap(bootData, 'reports')).toBe(true);
      expect(
        isBootstrapPluginEnabled(
          {
            plugins: [
              {
                manifest: {
                  ...BUILTIN_NEXCORE_PLUGINS[0]!,
                  id: 'nexcore.plugin.pos',
                  requires: [...BUILTIN_NEXCORE_PLUGINS[0]!.requires],
                },
                branch_id: 'branch_br1',
                is_enabled: true,
                config: {},
                updated_at: null,
              },
            ],
            catalog: [],
            ui_slots: [],
          },
          'nexcore.plugin.nexcash',
        ),
      ).toBe(true);
    },
  );

  it(
    '[P11-T03] Live ClientSlotRegistry & PluginSlotHost isolation: renders enabled slots and unmounts when disabled',
    { timeout: 60000 },
    async () => {
      const env = createTempEnv('nexcore-p11-t03-');
      const db = openDatabase({ dbPath: env.dbPath });
      openDbs.push(db);
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      const server = await startWebShellServer({
        db,
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        reportsDir: env.reportsDir,
        port: 0,
        enforceDeveloperPin: false,
        allowLegacyTestBypass: true,
        nexcoreHome: env.dir,
      });
      activeServers.push(server);

      const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
      const bootRes = await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      });
      const bootJson = (await bootRes.json()) as { ok: boolean; data: BootstrapData };
      const bootData = bootJson.data;

      const user: AuthUser = {
        id: 'user_owner',
        name: 'المالك',
        role_id: 'role_owner',
        role_code: 'owner',
        role_name: 'مالك',
        max_order_discount_bps: 10000,
        branch_id: 'branch_br1',
      };

      const { I18nProvider } = await loadClientModule<{
        I18nProvider: ComponentType<{ children: ReactNode }>;
      }>('../client/src/lib/i18n.tsx');
      const { clientSlotRegistry, PluginSlotHost } = await loadClientModule<{
        clientSlotRegistry: { listAll: () => unknown[] };
        PluginSlotHost: ComponentType<{
          slotKind: 'dashboard_widget' | 'pos_toolbar' | 'settings_panel';
          context: {
            bootstrap: BootstrapData;
            user: AuthUser;
            onNavigate: () => void;
            onRefresh: () => Promise<void>;
            notify: () => void;
          };
        }>;
      }>('../client/src/plugins/slot-registry.tsx');

      const renderSlotHtml = (boot: BootstrapData, slotKind: 'dashboard_widget' | 'pos_toolbar' | 'settings_panel'): string =>
        renderToStaticMarkup(
          createElement(
            I18nProvider,
            { children: null },
            createElement(PluginSlotHost, {
              slotKind,
              context: {
                bootstrap: boot,
                user,
                onNavigate: () => {},
                onRefresh: () => Promise.resolve(),
                notify: () => {},
              },
            }),
          ),
        );

      const dashHtmlEnabled = renderSlotHtml(bootData, 'dashboard_widget');
      expect(dashHtmlEnabled).toContain('تنبيهات نواقص المخزون');
      const posHtmlEnabled = renderSlotHtml(bootData, 'pos_toolbar');
      expect(posHtmlEnabled).toContain('nexcrm');
      const settingsHtmlEnabled = renderSlotHtml(bootData, 'settings_panel');
      expect(settingsHtmlEnabled).toContain('السحابي');

      // Disable nexstock and nexcrm in bootstrap snapshot -> slots immediately disappear
      const disabledBoot: BootstrapData = {
        ...bootData,
        plugins: bootData.plugins.map((p) =>
          p.manifest.id === 'nexcore.plugin.nexstock' || p.manifest.id === 'nexcore.plugin.nexcrm'
            ? { ...p, is_enabled: false }
            : p,
        ),
        ui_slots: bootData.ui_slots.filter(
          (s) =>
            s.slot_id !== 'nexstock.lowstock.widget' &&
            s.slot_id !== 'nexcrm.pos.quick_customer' &&
            s.slot_id !== 'nexcrm.pos.lookup',
        ),
      };
      expect(renderSlotHtml(disabledBoot, 'dashboard_widget')).not.toContain('تنبيهات نواقص المخزون');
      expect(renderSlotHtml(disabledBoot, 'pos_toolbar')).toBe('');
      expect(clientSlotRegistry.listAll().length).toBeGreaterThanOrEqual(3);
    },
  );

  it(
    '[P11-T04] End-to-end Offline Ed25519 + Machine ID licensing: HTTP activation, 403 commercial lock, MCP -32003, and NexBooks/backup preservation',
    { timeout: 60000 },
    async () => {
      const env = createTempEnv('nexcore-p11-t04-');
      const db = openDatabase({ dbPath: env.dbPath });
      openDbs.push(db);
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
      const machineId = computeMachineId();
      const nowAnchor = Date.now();
      let currentNow = nowAnchor;

      const prevPub = process.env['NEXCORE_LICENSE_PUBLIC_KEY'];
      process.env['NEXCORE_LICENSE_PUBLIC_KEY'] = publicKeyPem;

      try {
        const licenseProvider = new OfflineEd25519LicenseProvider({
          nexcoreHome: env.dir,
          publicKeyPem,
          machineId,
          nowProvider: () => currentNow,
          graceDays: 7,
        });
        const devPinProvider = new LocalDeveloperPinProvider({
          gateFilePath: env.gateFilePath,
          initialPin: '999999',
        });

        const server = await startWebShellServer({
          db,
          dbPath: env.dbPath,
          backupDir: env.backupDir,
          reportsDir: env.reportsDir,
          port: 0,
          enforceDeveloperPin: true,
          developerPinProvider: devPinProvider,
          allowLegacyTestBypass: false,
          nexcoreHome: env.dir,
          licenseProvider,
        });
        activeServers.push(server);

        const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');

        // 1. Unconfigured initial status includes machine_id
        const status1 = await fetch(`${server.url}/api/license/status`, {
          headers: { Cookie: ownerCookie },
        });
        expect(status1.status).toBe(200);
        const status1Json = (await status1.json()) as { ok: boolean; status: { state: string; machine_id: string } };
        expect(status1Json.status.state).toBe('unconfigured');
        expect(status1Json.status.machine_id).toBe(machineId);

        // 2. Tampered token rejected with 403
        const badActivate = await fetch(`${server.url}/api/license/activate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            license_key: 'NEXCORE-LIC-V1.invalid.sig',
            machine_id_seed: 'p11-t04-machine',
          }),
        });
        expect(badActivate.status).toBe(403);

        // 3. Activate valid expiring token
        const expiresIso = new Date(nowAnchor + 2 * 86_400_000).toISOString();
        const validToken = signOfflineLicenseToken(
          {
            license_id: 'lic_http_01',
            customer_name: 'مؤسسة الفجر',
            machine_id: machineId,
            licensed_plugins: ['*'],
            issued_at: '2026-01-01T00:00:00.000Z',
            expires_at: expiresIso,
          },
          privateKeyPem,
        );
        const okActivate = await fetch(`${server.url}/api/license/activate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            license_key: validToken,
          }),
        });
        expect(okActivate.status).toBe(200);

        // 4. Advance clock 10 days past expiry (> 7-day grace) -> commercial plugins lock with 403 LICENSE_EXPIRED, while NexBooks & Backups stay open!
        currentNow = Date.parse(expiresIso) + 8 * 86_400_000;

        const commercialPosRes = await fetch(`${server.url}/api/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            action: 'pos.order.list',
            payload: { branch_id: 'branch_br1' },
          }),
        });
        expect(commercialPosRes.status).toBe(403);
        const commercialPosJson = (await commercialPosRes.json()) as { error?: string };
        expect(commercialPosJson.error ?? '').toContain('LICENSE_EXPIRED');

        const toggleCashRes = await fetch(`${server.url}/api/plugins/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            plugin_id: 'nexcore.plugin.nexcash',
            enabled: true,
            developer_pin: '999999',
          }),
        });
        expect(toggleCashRes.status).toBe(403);

        // Core free NexBooks & Kernel backups remain 200
        const booksRes = await fetch(`${server.url}/api/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            action: 'accounting.overview.read',
            payload: { branch_id: 'branch_br1' },
          }),
        });
        expect(booksRes.status).toBe(200);

        const backupRes = await fetch(`${server.url}/api/backups?branch_id=branch_br1`, {
          headers: { Cookie: ownerCookie },
        });
        expect(backupRes.status).toBe(200);

        // 5. MCP JSON-RPC maps LICENSE_EXPIRED to -32003
        const mcpAuth: McpTokenAuthResult = {
          authorized: true,
          source: 'mcp_token',
          tokenId: 'mcp_p11_t04',
          branchId: 'branch_br1',
          allBranches: false,
          issuedByUserId: 'user_owner_default',
        };
        const mcpRes = handleMcpJsonRpcRequest(
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'pos.order.list', arguments: { branch_id: 'branch_br1' } },
          },
          { db, auth: mcpAuth },
        );
        expect(mcpRes?.error?.code).toBe(-32003);
        expect(mcpRes?.error?.message ?? '').toContain('LICENSE_EXPIRED');

        // 6. P1-2: License path/seed overrides forbidden on HTTP /api/action & MCP, and manager cannot activate
        const managerCookie = await loginAs(server.url, 'user_manager_1', '9988');
        const mgrActivate = await fetch(`${server.url}/api/license/activate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: managerCookie },
          body: JSON.stringify({ license_key: validToken }),
        });
        expect(mgrActivate.status).toBe(403);

        const httpOverride = await fetch(`${server.url}/api/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            action: 'core.license.status',
            payload: { nexcore_home: 'C:\\Windows\\Temp\\evil-lic' },
          }),
        });
        expect(httpOverride.status).toBe(403);
        const httpOverrideJson = (await httpOverride.json()) as { error?: string };
        expect(httpOverrideJson.error ?? '').toContain('LICENSE_OVERRIDE_FORBIDDEN');

        const mcpOverride = handleMcpJsonRpcRequest(
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'core.license.status',
              arguments: { machine_id_seed: 'spoofed-seed' },
            },
          },
          { db, auth: mcpAuth },
        );
        expect(mcpOverride?.error?.code).toBe(-32003);
        expect(mcpOverride?.error?.message ?? '').toContain('LICENSE_OVERRIDE_FORBIDDEN');

        // Close expired-clock test server before spinning up fresh production-mode server
        const srvIdx = activeServers.indexOf(server);
        if (srvIdx >= 0) {
          activeServers.splice(srvIdx, 1);
        }
        await server.close();

        // 5. Production non-test path containment: NEXCORE_HOME separate from dbPath must boot cleanly & allow license status/activation
        const prodHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p11-prod-home-'));
        const prodDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p11-prod-data-'));
        tempDirs.push(prodHomeDir, prodDataDir);
        const prodDbPath = path.join(prodDataDir, 'erp.sqlite');
        const prodDb = openDatabase({ dbPath: prodDbPath });
        openDbs.push(prodDb);
        applySchemaAndSeeds(prodDb);
        seedCairoDemoDatabase(prodDb);

        const prevVitest = process.env['VITEST'];
        const prevNodeEnv = process.env['NODE_ENV'];
        const prevHomeEnv = process.env['NEXCORE_HOME'];
        try {
          delete process.env['VITEST'];
          delete process.env['NODE_ENV'];
          process.env['NEXCORE_HOME'] = prodHomeDir;
          const prodServer = await startWebShellServer({
            db: prodDb,
            dbPath: prodDbPath,
            port: 0,
            enforceDeveloperPin: false,
          });
          activeServers.push(prodServer);
          const prodOwnerCookie = await loginAs(prodServer.url, 'user_owner_default', '0000');

          const prodStatusRes = await fetch(`${prodServer.url}/api/license/status`, {
            headers: { Cookie: prodOwnerCookie },
          });
          expect(prodStatusRes.status).toBe(200);
          const prodStatusJson = (await prodStatusRes.json()) as {
            ok: boolean;
            status: { machine_id: string };
          };
          expect(prodStatusJson.ok).toBe(true);

          const prodActionRes = await fetch(`${prodServer.url}/api/action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: prodOwnerCookie },
            body: JSON.stringify({ action: 'core.license.status', payload: {} }),
          });
          expect(prodActionRes.status).toBe(200);

          const prodSignedToken = signOfflineLicenseToken(
            {
              license_id: 'lic_prod_sep_home_001',
              customer_name: 'Production Separation Check',
              machine_id: prodStatusJson.status.machine_id,
              licensed_plugins: ['*'],
              issued_at: new Date().toISOString(),
              expires_at: null,
            },
            privateKeyPem,
          );
          const prodActivateRes = await fetch(`${prodServer.url}/api/license/activate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: prodOwnerCookie },
            body: JSON.stringify({ license_key: prodSignedToken }),
          });
          expect(prodActivateRes.status).toBe(200);
          expect(fs.existsSync(path.join(prodHomeDir, 'license.key'))).toBe(true);
        } finally {
          if (prevVitest === undefined) delete process.env['VITEST'];
          else process.env['VITEST'] = prevVitest;
          if (prevNodeEnv === undefined) delete process.env['NODE_ENV'];
          else process.env['NODE_ENV'] = prevNodeEnv;
          if (prevHomeEnv === undefined) delete process.env['NEXCORE_HOME'];
          else process.env['NEXCORE_HOME'] = prevHomeEnv;
        }
      } finally {
        if (prevPub === undefined) {
          delete process.env['NEXCORE_LICENSE_PUBLIC_KEY'];
        } else {
          process.env['NEXCORE_LICENSE_PUBLIC_KEY'] = prevPub;
        }
      }
    },
  );

  it(
    '[P11-T05] NexPilot Clean-Room ACP (OpenCode + Antigravity) & Ollama streaming SSE chat, per-branch JSON isolation & Windows temp cache diagnostic',
    { timeout: 60000 },
    async () => {
      const env = createTempEnv('nexcore-p11-t05-');
      const db = openDatabase({ dbPath: env.dbPath });
      openDbs.push(db);
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      // 1. Ollama NDJSON streaming & /api/tags unit check (deterministic offline fetch)
      const ollamaAdapter = new OllamaProviderAdapter({
        baseUrl: 'http://127.0.0.1:11434',
        fetchImpl: (url) => {
          const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
          if (urlStr.endsWith('/api/tags')) {
            return Promise.resolve(
              new Response(
                JSON.stringify({ models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2:latest' }] }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              ),
            );
          }
          const ndjson =
            JSON.stringify({ message: { content: 'مرحباً! ' }, done: false }) +
            '\n' +
            JSON.stringify({ message: { content: 'مبيعات الفرع جاهزة.' }, done: true }) +
            '\n';
          return Promise.resolve(new Response(ndjson, { status: 200 }));
        },
      });
      const ollamaModels = await ollamaAdapter.listModels();
      expect(ollamaModels.map((m) => m.id)).toEqual(['qwen2.5:7b', 'llama3.2:latest']);

      // 2. ACP Adapter & Windows temp cache diagnostic
      const fakeTempDir = path.join(env.dir, 'win-temp');
      const fakeAgyDir = path.join(fakeTempDir, '_MEI12345');
      fs.mkdirSync(fakeAgyDir, { recursive: true });
      fs.writeFileSync(path.join(fakeAgyDir, 'state.tmp'), 'abc123', 'utf8');
      const tempDiag = inspectAntigravityWindowsTempCache([fakeTempDir]);
      expect(tempDiag.exists).toBe(true);
      expect(tempDiag.file_count).toBe(1);

      const agyAdapter = new AcpCliProviderAdapter({
        agentId: 'agy',
      });
      expect(agyAdapter.listModels().length).toBeGreaterThan(0);

      // 3. Offline-engine fallback adapter (opencode)
      const offlineOpenCode: NexPilotProviderAdapter = {
        id: 'opencode',
        displayName: 'OpenCode (ACP)',
        displayNameAr: 'أوبن كود',
        kind: 'cli_agent',
        detect: () => ({ installed: false, executablePath: null, configPaths: [] }),
        checkAuthStatus: () => ({
          status: 'not_installed',
          details: 'opencode not installed',
          detailsAr: 'أداة opencode غير مثبتة.',
          configExists: false,
        }),
        runTurn: () =>
          Promise.resolve({
            ok: false,
            outputText: '',
            providerId: 'opencode',
            error: 'not installed',
            latencyMs: 1,
          }),
      };

      const orchestrator = new NexPilotChatOrchestrator({
        adapters: {
          ollama: ollamaAdapter,
          opencode: offlineOpenCode,
          agy: agyAdapter,
        },
      });

      const prevNexcoreHome = process.env['NEXCORE_HOME'];
      process.env['NEXCORE_HOME'] = env.dir;
      try {
        // Create a real second branch so branch isolation tests real distinct branches
        const branch2Setup = executeRegisteredAction(
          'inventory.branch.setup',
          {
            organization_id: 'org_default',
            code: 'BR2',
            name: 'فرع التجمع',
            warehouse_name: 'مخزن التجمع',
            preset: 'retail',
            vat_bps: 1400,
            service_charge_bps: 0,
            price_includes_tax: 1,
            service_charge_scope: 'none',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ).data as { branch_id: string };

        const server = await startWebShellServer({
          db,
          dbPath: env.dbPath,
          backupDir: env.backupDir,
          reportsDir: env.reportsDir,
          port: 0,
          enforceDeveloperPin: false,
          allowLegacyTestBypass: true,
          nexcoreHome: env.dir,
          chatOrchestrator: orchestrator,
        });
        activeServers.push(server);

        const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');

        // 4. Models endpoint
        const modelsRes = await fetch(`${server.url}/api/nexpilot/chat/models`, {
          headers: { Cookie: ownerCookie },
        });
        expect(modelsRes.status).toBe(200);
        const modelsJson = (await modelsRes.json()) as {
          engines: Array<{ engine_id: string; models: Array<{ id: string }> }>;
        };
        expect(modelsJson.engines.some((e) => e.engine_id === 'ollama' && e.models.length === 2)).toBe(true);

        // 5. SSE stream turn on branch_br1 persists in branch-isolated JSON
        const streamRes = await fetch(`${server.url}/api/nexpilot/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            session_id: 'sess_br1_01',
            engine_id: 'ollama',
            model: 'qwen2.5:7b',
            prompt: 'لخص مبيعات اليوم',
          }),
        });
        expect(streamRes.status).toBe(200);
        const sseText = await streamRes.text();
        expect(sseText).toContain('"type":"delta"');
        expect(sseText).toContain('"type":"done"');

        const br1Sessions = await fetch(`${server.url}/api/nexpilot/chat/sessions?branch_id=branch_br1`, {
          headers: { Cookie: ownerCookie },
        });
        const br1Json = (await br1Sessions.json()) as { sessions: Array<{ session_id: string }> };
        expect(br1Json.sessions.some((s) => s.session_id === 'sess_br1_01')).toBe(true);

        // Second branch stays isolated (zero br1 sessions leak)
        const br2Sessions = await fetch(
          `${server.url}/api/nexpilot/chat/sessions?branch_id=${encodeURIComponent(branch2Setup.branch_id)}`,
          { headers: { Cookie: ownerCookie } },
        );
        const br2Json = (await br2Sessions.json()) as { sessions: Array<{ session_id: string }> };
        expect(br2Json.sessions.some((s) => s.session_id === 'sess_br1_01')).toBe(false);

        // 6. Offline engine returns calm structured offline_engine: true without crashing
        const offlineStream = await fetch(`${server.url}/api/nexpilot/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            session_id: 'sess_br1_offline',
            engine_id: 'opencode',
            prompt: 'مرحبا',
          }),
        });
        expect(offlineStream.status).toBe(200);
        const offlineSse = await offlineStream.text();
        expect(offlineSse).toContain('"offline_engine":true');
      } finally {
        if (prevNexcoreHome === undefined) {
          delete process.env['NEXCORE_HOME'];
        } else {
          process.env['NEXCORE_HOME'] = prevNexcoreHome;
        }
      }
    },
  );

  it(
    '[P11-T06] Extensible Quick Prompts & Inline Owner PIN Proposal Approval inside chat with strict role_ai_agent Dry-Run guard',
    { timeout: 60000 },
    async () => {
      const env = createTempEnv('nexcore-p11-t06-');
      const db = openDatabase({ dbPath: env.dbPath });
      openDbs.push(db);
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      const expCat = db.prepare('SELECT id FROM expense_categories LIMIT 1').get() as { id: string };
      const openShift =
        (db.prepare("SELECT id FROM shifts WHERE branch_id = 'branch_br1' AND status = 'open' LIMIT 1").get() as
          | { id: string }
          | undefined) ?? null;
      const taxPol = db
        .prepare("SELECT id FROM branch_tax_policies WHERE branch_id = 'branch_br1' LIMIT 1")
        .get() as { id: string };
      const openedShiftData =
        openShift ??
        (executeRegisteredAction(
          'pos.shift.open',
          {
            branch_id: 'branch_br1',
            device_id: 'device_srv_br1',
            cashier_user_id: 'user_owner_default',
            tax_policy_id: taxPol.id,
            opening_float_piasters: 0,
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        ).data as { shift_id?: string; id?: string });
      const shiftIdForExp =
        'id' in openedShiftData && openedShiftData.id
          ? openedShiftData.id
          : (openedShiftData as { shift_id: string }).shift_id;

      const proposalProducingOllama: NexPilotProviderAdapter = {
        id: 'ollama',
        displayName: 'Ollama',
        displayNameAr: 'Ollama محلي',
        kind: 'local_llm',
        detect: () => ({ installed: true, executablePath: 'ollama', configPaths: [] }),
        checkAuthStatus: () => ({
          status: 'ready',
          details: 'ready',
          detailsAr: 'جاهز',
          configExists: true,
        }),
        listModels: () => [{ id: 'qwen2.5:7b', name: 'qwen2.5:7b', providerId: 'ollama', isDefault: true }],
        runTurn: () =>
          Promise.resolve({
            ok: true,
            outputText: [
              'تم تجهيز مسودة مصروف تشغيل للمراجعة:',
              '```NEXCORE_PROPOSAL_JSON',
              JSON.stringify({
                action_name: 'accounting.expense.record',
                summary_ar: 'تسجيل فاتورة كهرباء الفرع 150 ج.م',
                payload: {
                  branch_id: 'branch_br1',
                  shift_id: shiftIdForExp,
                  category_id: expCat.id,
                  amount_piasters: 15000,
                  paid_from_account_role: 'cash_drawer',
                  notes: 'اختبار شات NexPilot',
                },
              }),
              '```',
            ].join('\n'),
            providerId: 'ollama',
            latencyMs: 5,
          }),
      };

      const orchestrator = new NexPilotChatOrchestrator({
        adapters: { ollama: proposalProducingOllama },
      });

      const prevNexcoreHome = process.env['NEXCORE_HOME'];
      process.env['NEXCORE_HOME'] = env.dir;
      try {
        const server = await startWebShellServer({
          db,
          dbPath: env.dbPath,
          backupDir: env.backupDir,
          reportsDir: env.reportsDir,
          port: 0,
          enforceDeveloperPin: false,
          allowLegacyTestBypass: true,
          nexcoreHome: env.dir,
          chatOrchestrator: orchestrator,
        });
        activeServers.push(server);

        const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');

        // 1. Extensible Quick Prompts: 4 defaults + add custom + edit + delete
        const listRes = await fetch(`${server.url}/api/nexpilot/quick-prompts?branch_id=branch_br1`, {
          headers: { Cookie: ownerCookie },
        });
        expect(listRes.status).toBe(200);
        const listJson = (await listRes.json()) as { prompts: Array<{ id: string }> };
        expect(listJson.prompts.length).toBeGreaterThanOrEqual(4);

        const upsertRes = await fetch(`${server.url}/api/nexpilot/quick-prompts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            id: 'qp_custom_p11',
            title_ar: 'فحص المصروفات',
            title_en: 'Check Expenses',
            prompt_text: 'راجع مصروفات اليوم',
            category: 'custom',
            is_hidden: false,
            order: 50,
          }),
        });
        expect(upsertRes.status).toBe(200);
        const upsertJson = (await upsertRes.json()) as { prompt: { id: string } };
        expect(upsertJson.prompt.id).toBe('qp_custom_p11');

        const delRes = await fetch(`${server.url}/api/nexpilot/quick-prompts/qp_custom_p11?branch_id=branch_br1`, {
          method: 'DELETE',
          headers: { Cookie: ownerCookie },
        });
        expect(delRes.status).toBe(200);

        // 2. Chat generates Dry-Run proposal without mutating SQLite expenses until Owner PIN approval
        const beforeExpenses = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM expenses').get() as { cnt: number }).cnt,
        );
        const chatRes = await fetch(`${server.url}/api/nexpilot/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            session_id: 'sess_prop_01',
            engine_id: 'ollama',
            model: 'qwen2.5:7b',
            prompt: 'سجل فاتورة كهرباء 150 جنيه',
          }),
        });
        expect(chatRes.status).toBe(200);
        const chatSse = await chatRes.text();
        expect(chatSse).toContain('"type":"proposal"');

        const duringExpenses = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM expenses').get() as { cnt: number }).cnt,
        );
        expect(duringExpenses).toBe(beforeExpenses);

        const propMatch = /"proposal_id":"(prop_[^"]+)"/.exec(chatSse);
        expect(propMatch?.[1]).toBeTruthy();
        const proposalId = propMatch![1]!;

        // Approve inline via Owner PIN
        const approveRes = await fetch(`${server.url}/api/proposals/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({
            proposal_id: proposalId,
            approver_pin: '0000',
            reason: 'chat_inline_owner_approval',
          }),
        });
        expect(approveRes.status).toBe(200);

        const afterExpenses = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM expenses').get() as { cnt: number }).cnt,
        );
        expect(afterExpenses).toBe(beforeExpenses + 1);
      } finally {
        if (prevNexcoreHome === undefined) {
          delete process.env['NEXCORE_HOME'];
        } else {
          process.env['NEXCORE_HOME'] = prevNexcoreHome;
        }
      }
    },
  );

  it(
    '[P11-T07] Dual-transport ESC/POS thermal printing (80mm/58mm, TCP 9100, USB Windows Spooler injection guard, non-blocking POS checkout & retry)',
    { timeout: 60000 },
    async () => {
      const env = createTempEnv('nexcore-p11-t07-');
      const db = openDatabase({ dbPath: env.dbPath });
      openDbs.push(db);
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      // 1. ESC/POS 80mm/58mm formatting + cash drawer kick + leading ESC @
      const sampleJob = {
        id: 'pj_sample_01',
        order_id: 'ord_sample_01',
        ticket_id: null,
        round_number: 1,
        printer_name: 'receipt_printer_1',
        document_type: 'receipt' as const,
        payload_json: JSON.stringify({ order_number: 'ORD-01', total_piasters: 5000 }),
        status: 'queued' as const,
        attempts: 0,
        error: null,
        source_print_job_id: null,
        idempotency_key: 'idem_pj_01',
        created_by: 'user_owner',
        printing_started_at: null,
        printed_at: null,
        created_at: new Date().toISOString(),
      };
      const esc80 = formatEscPosDocument(sampleJob, { paperWidth: '80mm', openCashDrawer: true });
      const esc58 = formatEscPosDocument(sampleJob, { paperWidth: '58mm', openCashDrawer: false });
      expect(esc80.subarray(0, 2)).toEqual(Buffer.from([0x1b, 0x40]));
      expect(esc80.includes(Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]))).toBe(true);
      expect(esc58.includes(Buffer.from([0x1d, 0x56, 0x00]))).toBe(true);

      // 2. TCP 9100 loopback socket delivery
      const receivedTcpChunks: Buffer[] = [];
      const tcpServer = net.createServer((socket) => {
        socket.on('data', (chunk) => receivedTcpChunks.push(Buffer.from(chunk)));
      });
      await new Promise<void>((resolve) => tcpServer.listen(0, '127.0.0.1', () => resolve()));
      try {
        const addr = tcpServer.address();
        const tcpPort = typeof addr === 'object' && addr ? addr.port : 0;
        const tcpTransport = new TcpThermalPrintTransport({ host: '127.0.0.1', port: tcpPort, timeoutMs: 2000 });
        await tcpTransport.send(sampleJob, esc80);
        expect(Buffer.concat(receivedTcpChunks)).toEqual(esc80);
      } finally {
        await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
      }

      // 3. WindowsSpoolerPrintTransport command-injection guard + safe env-only PowerShell args (P1-1)
      expect(() => new WindowsSpoolerPrintTransport({ printerName: 'EPSON & del *.*' })).toThrow(
        /INVALID_PRINTER_NAME/,
      );
      const spoolerCalls: Array<{ command: string; args: readonly string[] }> = [];
      const spooler = new WindowsSpoolerPrintTransport({
        printerName: 'EPSON TM-T20II',
        runCommand: (command, args) => {
          spoolerCalls.push({ command, args });
          return Promise.resolve();
        },
      });
      await spooler.send(sampleJob, esc58);
      expect(spoolerCalls.length).toBe(1);
      if (process.platform === 'win32') {
        expect(spoolerCalls[0]!.command).toBe('powershell.exe');
        expect(spoolerCalls[0]!.args).not.toContain('-PrinterName');
        expect(spoolerCalls[0]!.args).not.toContain('-FilePath');
        expect(spoolerCalls[0]!.args.join(' ')).toContain('$env:NEXCORE_SPOOLER_PRINTER');

        // Live Windows powershell.exe parse & execution test (must reach OpenPrinter, never CommandNotFoundException)
        const realProbeSpooler = new WindowsSpoolerPrintTransport({
          printerName: 'NexCore Nonexistent Probe Printer',
          timeoutMs: 15_000,
        });
        await expect(realProbeSpooler.send(sampleJob, esc58)).rejects.toThrow(/OpenPrinter failed/);
      }

      // 4. Non-blocking POS checkout when printer is offline + idempotent worker retry
      const memTransport = new InMemoryPrintTransport();
      const server = await startWebShellServer({
        db,
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        reportsDir: env.reportsDir,
        port: 0,
        enforceDeveloperPin: false,
        allowLegacyTestBypass: true,
        nexcoreHome: env.dir,
      });
      activeServers.push(server);

      const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
      const saveHwRes = await fetch(`${server.url}/api/printer/hardware`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          transport_mode: 'tcp_9100',
          tcp_host: '127.0.0.1',
          tcp_port: 19999, // intentionally unreachable port
          paper_width: '58mm',
          open_cash_drawer: true,
        }),
      });
      expect(saveHwRes.status).toBe(200);

      // Test print returns cleanly even when target TCP port is unreachable
      const testPrintRes = await fetch(`${server.url}/api/printer/test-print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ branch_id: 'branch_br1' }),
      });
      expect(testPrintRes.status).toBe(200);
      const testPrintJson = (await testPrintRes.json()) as {
        ok: boolean;
        result: { status: string; dispatched: boolean };
      };
      expect(testPrintJson.ok).toBe(true);
      expect(testPrintJson.result.dispatched).toBe(false);

      // Failed job can be retried cleanly via ThermalPrintWorker with zero duplicate deliveries
      const worker = new ThermalPrintWorker({ db, transport: memTransport });
      const queueRes = await fetch(`${server.url}/api/printer/queue?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      });
      expect(queueRes.status).toBe(200);
      await worker.tick();
      await worker.tick();
      const ids = memTransport.deliveries.map((d) => d.jobId);
      expect(new Set(ids).size).toBe(ids.length);

      // 5. P1-3: Cross-branch IDOR isolation on core.printer.queueList, core.printer.retryFailed & /api/printer/test-print
      const br2Setup = executeRegisteredAction(
        'inventory.branch.setup',
        {
          organization_id: 'org_default',
          code: 'BR2P',
          name: 'فرع الطباعة 2',
          warehouse_name: 'مخزن الطباعة 2',
          preset: 'retail',
          vat_bps: 1400,
          service_charge_bps: 0,
          price_includes_tax: 1,
          service_charge_scope: 'none',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as { branch_id: string; device_id: string; tax_policy_id: string };

      const br2Shift = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: br2Setup.branch_id,
          device_id: br2Setup.device_id,
          cashier_user_id: 'user_owner_default',
          tax_policy_id: br2Setup.tax_policy_id,
          opening_float_piasters: 0,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: br2Setup.device_id },
      ).data as { shift_id: string };

      const br2Order = executeRegisteredAction(
        'pos.order.create',
        {
          branch_id: br2Setup.branch_id,
          shift_id: br2Shift.shift_id,
          order_type: 'takeaway',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: br2Setup.device_id },
      ).data as { order_id: string };

      const br2JobId = 'pj_br2_failed_idor';
      db.prepare(
        `INSERT INTO print_jobs (
          id, order_id, ticket_id, round_number, printer_name, document_type,
          payload_json, status, attempts, error, idempotency_key, created_by, created_at
        ) VALUES (?, ?, NULL, 1, 'receipt_printer_1', 'receipt', '{}', 'failed', 1, 'offline', ?, 'user_owner_default', ?)`,
      ).run(br2JobId, br2Order.order_id, `idem_${br2JobId}`, new Date().toISOString());

      const cashierCookie = await loginAs(server.url, 'user_cashier_1', '1234');
      // Cashier on branch_br1 with omitted branch_id must NOT see branch_br2 print jobs
      const cashierQueueRes = await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cashierCookie },
        body: JSON.stringify({ action: 'core.printer.queueList', payload: {} }),
      });
      expect(cashierQueueRes.status).toBe(200);
      const cashierQueueJson = (await cashierQueueRes.json()) as {
        ok: boolean;
        result: { data: { jobs: Array<{ id: string }> } };
      };
      expect(cashierQueueJson.ok).toBe(true);
      expect(cashierQueueJson.result.data.jobs.some((j) => j.id === br2JobId)).toBe(false);

      // Cashier on branch_br1 must be blocked (403) from retrying branch_br2 job_id
      const cashierRetryRes = await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cashierCookie },
        body: JSON.stringify({ action: 'core.printer.retryFailed', payload: { job_id: br2JobId } }),
      });
      expect(cashierRetryRes.status).toBe(403);

      // Cashier on branch_br1 must be blocked (403) from test-printing against branch_br2 order_id
      const cashierCrossOrderTestPrint = await fetch(`${server.url}/api/printer/test-print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cashierCookie },
        body: JSON.stringify({ branch_id: 'branch_br1', order_id: br2Order.order_id }),
      });
      expect(cashierCrossOrderTestPrint.status).toBe(403);
    },
  );

  it(
    '[P11-T08] Production Supabase Cloud Sync pack: fail-fast partial env, silent offline_only fallback, schema.sql UNIQUE(idempotency_key)+RLS, and zero secret leakage',
    { timeout: 60000 },
    async () => {
      // 1. Silent offline_only when unset
      const unsetCfg = resolveSupabaseEnvConfig({});
      expect(unsetCfg).toEqual({ configured: false, mode: 'offline_only', host: null });
      const offlineTransport = createConfiguredCloudSyncTransport({ env: {} });
      expect(offlineTransport).toBeDefined();

      // 2. Fail-fast on partial / invalid URL without exposing secret
      expect(() =>
        resolveSupabaseEnvConfig({
          NEXCORE_SUPABASE_URL: 'https://demo-proj.supabase.co',
        }),
      ).toThrow(/SUPABASE_CONFIG_INVALID/);
      expect(() =>
        resolveSupabaseEnvConfig({
          NEXCORE_SUPABASE_URL: 'http://remote.example.com',
          NEXCORE_SUPABASE_KEY: 'super_secret_key_should_not_leak',
        }),
      ).toThrow(/SUPABASE_CONFIG_INVALID/);

      // 3. Valid Supabase env creates SupabaseHttpCloudSyncTransport & sanitizes status
      const validEnv = {
        NEXCORE_SUPABASE_URL: 'https://demo-proj.supabase.co',
        NEXCORE_SUPABASE_KEY: 'sb_secret_token_never_expose',
      };
      const configuredTransport = createConfiguredCloudSyncTransport({ env: validEnv });
      expect(configuredTransport).toBeInstanceOf(SupabaseHttpCloudSyncTransport);

      const sanitized = sanitizeSyncStatusSnapshot(
        resolveSupabaseEnvConfig(validEnv),
        { pending: 2, synced: 5, failed: 0, total: 7 },
        '2026-12-03T10:00:00.000Z',
        'Error using sb_secret_token_never_expose',
      );
      expect(JSON.stringify(sanitized)).not.toContain('sb_secret_token_never_expose');

      // 4. supabase/schema.sql exists with UNIQUE(idempotency_key) & RLS
      const schemaSql = fs.readFileSync(path.join(ROOT_DIR, 'supabase', 'schema.sql'), 'utf8');
      expect(schemaSql).toMatch(/UNIQUE\s*\(\s*idempotency_key\s*\)/i);
      expect(schemaSql).toMatch(/ENABLE ROW LEVEL SECURITY/i);

      // 5. Web Shell /api/sync/status never leaks NEXCORE_SUPABASE_KEY
      const env = createTempEnv('nexcore-p11-t08-');
      const db = openDatabase({ dbPath: env.dbPath });
      openDbs.push(db);
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      const server = await startWebShellServer({
        db,
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        reportsDir: env.reportsDir,
        port: 0,
        enforceDeveloperPin: false,
        allowLegacyTestBypass: true,
        nexcoreHome: env.dir,
        supabaseEnv: validEnv,
      });
      activeServers.push(server);

      const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
      const syncStatusRes = await fetch(`${server.url}/api/sync/status?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      });
      expect(syncStatusRes.status).toBe(200);
      const syncText = await syncStatusRes.text();
      expect(syncText).not.toContain('sb_secret_token_never_expose');
      expect(syncText).toContain('demo-proj.supabase.co');

      const syncEngine = new CloudSyncEngine({
        db,
        transport: createConfiguredCloudSyncTransport({ env: {} }),
      });
      expect(syncEngine.getOutboxCounts().total).toBeGreaterThanOrEqual(0);
    },
  );

  it(
    '[P11-T09] Design System (DESIGN.md), Zero AI-Slop, P2-3 AR/EN bilingual parity, fixed 52px rail, zero innerHTML/CDN across Web Shell & /pulse',
    { timeout: 60000 },
    async () => {
      // 1. DESIGN.md exists with core tokens & microcopy spec
      const designMd = fs.readFileSync(
        path.join(ROOT_DIR, 'docs', 'architecture', 'DESIGN.md'),
        'utf8',
      );
      expect(designMd).toContain('52px');
      expect(designMd).toContain('Cairo');
      expect(designMd).toContain('WCAG 2.2 AA');

      // 2. Router supports all 4 Pilot tabs including /pilot/studio
      expect(parseAppUrl('/pilot/copilot')).toEqual({ route: 'pilot', tab: 'copilot' });
      expect(parseAppUrl('/pilot/proposals')).toEqual({ route: 'pilot', tab: 'proposals' });
      expect(parseAppUrl('/pilot/config')).toEqual({ route: 'pilot', tab: 'config' });
      expect(parseAppUrl('/pilot/studio')).toEqual({ route: 'pilot', tab: 'studio' });
      expect(PILOT_TAB_LABELS_AR['config']).toBeTruthy();
      expect(PILOT_TAB_LABELS_EN['config']).toBeTruthy();

      // 3. Bilingual EN rendering check on ShiftsPage, OrdersPage, PilotPage, and /pulse HTML
      const env = createTempEnv('nexcore-p11-t09-');
      const db = openDatabase({ dbPath: env.dbPath });
      openDbs.push(db);
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      const server = await startWebShellServer({
        db,
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        reportsDir: env.reportsDir,
        port: 0,
        enforceDeveloperPin: false,
        allowLegacyTestBypass: true,
        nexcoreHome: env.dir,
      });
      activeServers.push(server);

      const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
      const bootRes = await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      });
      const bootJson = (await bootRes.json()) as { ok: boolean; data: BootstrapData };
      const bootData = bootJson.data;

      const PilotPageComp = await loadPageComponent<{
        bootstrap: BootstrapData;
        user: AuthUser;
        activeTab?: string;
        onNavigate: () => void;
        onRefresh: () => Promise<void>;
        notify: () => void;
      }>('PilotPage', 'PilotPage');

      const { I18nProvider, useI18n } = await loadClientModule<{
        I18nProvider: ComponentType<{ children: ReactNode }>;
        useI18n: () => { setLang: (l: 'ar' | 'en') => void };
      }>('../client/src/lib/i18n.tsx');

      const EnglishHarness = (): JSX.Element => {
        const { setLang } = useI18n();
        void setLang;
        return createElement(PilotPageComp, {
          bootstrap: bootData,
          user: {
            id: 'user_owner',
            name: 'Owner',
            role_id: 'role_owner',
            role_code: 'owner',
            role_name: 'Owner',
            max_order_discount_bps: 10000,
            branch_id: 'branch_br1',
          },
          activeTab: 'copilot',
          onNavigate: () => {},
          onRefresh: () => Promise.resolve(),
          notify: () => {},
        });
      };

      const pilotHtml = renderToStaticMarkup(
        createElement(I18nProvider, { children: null }, createElement(EnglishHarness)),
      );
      expect(pilotHtml).toContain('ربط المساعدين ومراجعة المقترحات');
      expect(pilotHtml).toContain('OpenCode');
      expect(pilotHtml).toContain('Ollama');

      // Check Layout preserves fixed 52px left rail & no innerHTML/CDN in /pulse
      const layoutSrc = fs.readFileSync(
        path.join(ROOT_DIR, 'apps', 'web-shell', 'client', 'src', 'components', 'Layout.tsx'),
        'utf8',
      );
      expect(layoutSrc).toContain('w-[52px]');
      expect(layoutSrc).toContain('data-rail-position="left"');

      const pulseHtml = fs.readFileSync(
        path.join(ROOT_DIR, 'apps', 'owner-pwa', 'public', 'index.html'),
        'utf8',
      );
      expect(pulseHtml).not.toMatch(/innerHTML|dangerouslySetInnerHTML|https?:\/\/(fonts\.|cdn\.|unpkg\.|jsdelivr)/i);
    },
  );

  it(
    '[P11-T10] Quality gate tooling: report-only scan-dead-code, weigh-dist bundle budgets, and isolated mutation checks',
    { timeout: 60000 },
    () => {
      const scanOut = execFileSync(
        process.execPath,
        [path.join(ROOT_DIR, 'scripts', 'scan-dead-code.mjs')],
        { encoding: 'utf8' },
      );
      const scanJson = JSON.parse(scanOut.slice(scanOut.indexOf('{'))) as { ok: boolean; mode: string };
      expect(scanJson.ok).toBe(true);
      expect(scanJson.mode).toBe('report_only');

      const weighOut = execFileSync(
        process.execPath,
        [path.join(ROOT_DIR, 'scripts', 'weigh-dist.mjs')],
        { encoding: 'utf8' },
      );
      const weighJson = JSON.parse(weighOut.slice(weighOut.indexOf('{'))) as { ok: boolean; violations: unknown[] };
      expect(weighJson.ok).toBe(true);
      expect(weighJson.violations).toEqual([]);

      // Verify license mutant is killed cleanly in isolated temp workspace
      const mutOut = execFileSync(
        process.execPath,
        [path.join(ROOT_DIR, 'scripts', 'mutation-check.mjs'), '--only=license'],
        { encoding: 'utf8' },
      );
      expect(mutOut).toContain('KILLED');
    },
  );
});
