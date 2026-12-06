import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { executeRegisteredAction } from '@nexcore/core';
import { openDatabase } from '@nexcore/database';
import {
  AgentAutoConnector,
  LocalAgentScanner,
  NexPilotPluginCreator,
} from '@nexcore/nexpilot';
import {
  LocalDeveloperPinProvider,
  NexCorePluginManager,
} from '@nexcore/plugin-harness';
import { ROUTE_LABELS_AR, parseAppUrl } from '@nexcore/ui';
import { seedCairoDemoDatabase, startWebShellServer } from '../src/index.js';
import { getEnabledNavRoutes, isRouteEnabledForBootstrap } from '../client/src/lib/uxHelpers.js';
import type { AuthUser, BootstrapData } from '../client/src/lib/types.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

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

async function authedFetch(
  url: string,
  cookie: string,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set('Cookie', cookie);
  return fetch(url, { ...init, headers });
}

describe('Phase 9 / WP 9.5: Web Shell Pilot APIs, Creator + GL Posting & UI Route', () => {
  it(
    'connects/disconnects CLI agents, enforces Developer PIN on plugin creator, posts balanced GL from created plugin, and renders PilotPage',
    { timeout: 60000 },
    async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p9-pilot-web-'));
    tempDirs.push(dir);

    const homeDir = path.join(dir, 'home');
    const backupsDir = path.join(dir, 'backups');
    const pluginsDir = path.join(dir, 'plugins');
    const gateFilePath = path.join(dir, 'developer-gate.json');

    // Simulate installed Claude Code & Codex CLI files
    fs.mkdirSync(path.join(homeDir, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.claude.json'),
      JSON.stringify({ mcpServers: { existing_server: { command: 'node', args: ['a.js'] } } }, null, 2),
      'utf8',
    );
    fs.writeFileSync(path.join(homeDir, '.codex', 'config.toml'), 'model = "o3"\n', 'utf8');

    const dbPath = path.join(dir, 'pilot-web.sqlite');
    const db = openDatabase({ dbPath });
    seedCairoDemoDatabase(db);
    executeRegisteredAction(
      'nexpilot.policy.setUserAccess',
      {
        user_id: 'user_manager_1',
        allow_cli_agent: true,
        allow_direct_api: true,
        access_level: 'read_and_propose',
      },
      {
        db,
        actorType: 'user',
        actorId: 'user_owner_default',
        deviceId: 'device_srv_br1',
        idempotencyKey: 'p9-allow-mgr-pilot',
      },
    );

    const developerPinProvider = new LocalDeveloperPinProvider({
      gateFilePath,
      initialPin: 'dev-secret-9955',
    });
    const pluginManager = new NexCorePluginManager({ pluginsDir });
    const agentScanner = new LocalAgentScanner({
      platform: 'win32',
      homeDir,
      appDataDir: path.join(homeDir, 'AppData', 'Roaming'),
      pathExists: (target) => fs.existsSync(target),
    });
    const autoConnector = new AgentAutoConnector({
      homeDir,
      backupsDir,
    });
    const pluginCreator = new NexPilotPluginCreator({
      pluginManager,
      entitlementProvider: developerPinProvider,
    });

    const server = await startWebShellServer({
      db,
      dbPath,
      port: 0,
      host: '127.0.0.1',
      enforceDeveloperPin: true,
      developerPinProvider,
      pluginsDir,
      pluginManager,
      agentScanner,
      autoConnector,
      pluginCreator,
    });

    try {
      // Login as manager (PIN 9988)
      const loginRes = await fetch(`${server.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 'user_manager_1', pin_code: '9988' }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      // 1. Agents scan & auto-connect / disconnect cycle
      const scanRes = await authedFetch(`${server.url}/api/nexpilot/agents?probe=0`, cookie);
      expect(scanRes.status).toBe(200);
      const scanJson = (await scanRes.json()) as {
        agents: Array<{ id: string }>;
        connections: Array<{ agent_id: string }>;
      };
      expect(scanJson.agents.length).toBeGreaterThanOrEqual(5);
      expect(scanJson.connections).toHaveLength(0);

      const connectRes = await authedFetch(`${server.url}/api/nexpilot/agents/connect`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: 'claude', branch_id: 'branch_br1', all_branches: false }),
      });
      expect(connectRes.status).toBe(200);
      const connectJson = (await connectRes.json()) as {
        connection: { token_id: string; skill_dir: string };
        connections: Array<{ agent_id: string }>;
      };
      expect(connectJson.connections.map((c) => c.agent_id)).toEqual(['claude']);
      expect(fs.existsSync(path.join(connectJson.connection.skill_dir, 'SKILL.md'))).toBe(true);

      const discRes = await authedFetch(`${server.url}/api/nexpilot/agents/disconnect`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: 'claude' }),
      });
      expect(discRes.status).toBe(200);
      const discJson = (await discRes.json()) as {
        result: { revoked_token_id: string | null };
        connections: Array<{ agent_id: string }>;
      };
      expect(discJson.result.revoked_token_id).toBe(connectJson.connection.token_id);
      expect(discJson.connections).toHaveLength(0);

      // 2. Creator preview & PIN-gated build
      const previewRes = await authedFetch(`${server.url}/api/nexpilot/creator/preview`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          request: {
            slug: 'nexcustody',
            brand_name: 'NexCustody',
            title_ar: 'العهد',
            description_ar: 'تجربة',
          },
        }),
      });
      expect(previewRes.status).toBe(200);
      const previewJson = (await previewRes.json()) as {
        recommendation: {
          has_exact_conflict: boolean;
          matches: Array<{ id: string }>;
        };
      };
      expect(
        previewJson.recommendation.matches.some((m) => m.id === 'nexcore.plugin.nexcustody'),
      ).toBe(true);

      const buildRequest = {
        branch_id: 'branch_br1',
        request: {
          slug: 'stone_quarry',
          brand_name: 'NexQuarry',
          title_ar: 'إدارة المحاجر والتكسير',
          description_ar: 'إضافة مخصصة لمراقبة الإنتاج والترحيل إلى NexBooks',
          vertical: 'manufacturing',
          fields: [{ name: 'tonnage', label_ar: 'الوزن بالطن', type: 'number', required: true }],
          kpis: [{ key: 'daily_tons', title_ar: 'إنتاج اليوم', format: 'number' }],
          gl_binding: {
            enabled: true,
            debit_account_code: '5010',
            credit_account_code: '1020',
            default_description_ar: 'مصروف تشغيل محجر',
          },
        },
      };

      // Missing Developer PIN -> 403 DEVELOPER_PIN_REQUIRED
      const blockedBuild = await authedFetch(`${server.url}/api/nexpilot/creator/build`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRequest),
      });
      expect(blockedBuild.status).toBe(403);
      const blockedErr = (await blockedBuild.json()) as { error: string };
      expect(blockedErr.error).toContain('DEVELOPER_PIN_REQUIRED');

      // Valid Developer PIN -> 200 & live catalog registration
      const okBuild = await authedFetch(`${server.url}/api/nexpilot/creator/build`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...buildRequest,
          developer_pin: 'dev-secret-9955',
        }),
      });
      expect(okBuild.status).toBe(200);
      const okJson = (await okBuild.json()) as {
        created: { id: string };
        boundary_scan: { ok: boolean };
        catalog: Array<{ id: string; is_installed: boolean }>;
      };
      expect(okJson.created.id).toBe('custom.plugin.stone_quarry');
      expect(okJson.boundary_scan.ok).toBe(true);
      expect(
        okJson.catalog.some((c) => c.id === 'custom.plugin.stone_quarry' && c.is_installed),
      ).toBe(true);

      // 2b. RBAC & Privilege Escalation Guards (P1-2)
      const cashierLogin = await fetch(`${server.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 'user_cashier_1', pin_code: '1234' }),
      });
      expect(cashierLogin.status).toBe(200);
      const cashierCookie = (cashierLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      const cashierAgentsRes = await authedFetch(
        `${server.url}/api/nexpilot/agents?probe=0`,
        cashierCookie,
      );
      expect(cashierAgentsRes.status).toBe(403);

      const cashierStoreRes = await authedFetch(
        `${server.url}/api/plugins/external/custom.plugin.stone_quarry/store`,
        cashierCookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data: { tampered: true } }),
        },
      );
      expect(cashierStoreRes.status).toBe(403);

      // Manager MUST NOT mint owner-wide all_branches tokens
      const mgrAllBranchRes = await authedFetch(
        `${server.url}/api/nexpilot/agents/connect`,
        cookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agent_id: 'claude', branch_id: 'branch_br1', all_branches: true }),
        },
      );
      expect(mgrAllBranchRes.status).toBe(403);
      expect(((await mgrAllBranchRes.json()) as { error: string }).error).toBe(
        'OWNER_ROLE_REQUIRED_FOR_ALL_BRANCHES',
      );

      // Manager MUST NOT escalate via POST /api/action core.mcpToken.issue (all_branches or cross-branch)
      const mgrActionAllBranches = await authedFetch(`${server.url}/api/action`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'core.mcpToken.issue',
          payload: {
            branch_id: 'branch_nasr',
            ttl_hours: 4,
            all_branches: true,
            issued_by_user_id: 'user_owner_default',
          },
        }),
      });
      expect(mgrActionAllBranches.status).toBe(403);
      expect(((await mgrActionAllBranches.json()) as { error: string }).error).toContain(
        'RBAC_DENIED',
      );

      const mgrActionCrossBranch = await authedFetch(`${server.url}/api/action`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'core.mcpToken.issue',
          payload: {
            branch_id: 'branch_nasr',
            ttl_hours: 4,
            all_branches: false,
            issued_by_user_id: 'user_owner_default',
          },
        }),
      });
      expect(mgrActionCrossBranch.status).toBe(403);
      expect(((await mgrActionCrossBranch.json()) as { error: string }).error).toContain(
        'CROSS_BRANCH_TOKEN_DENIED',
      );

      // Owner connects Codex across all_branches -> manager MUST NOT see or disconnect/overwrite it
      const ownerLoginRes = await fetch(`${server.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 'user_owner_default', pin_code: '0000' }),
      });
      expect(ownerLoginRes.status).toBe(200);
      const ownerCookie = (ownerLoginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      const ownerConnectCodex = await authedFetch(
        `${server.url}/api/nexpilot/agents/connect`,
        ownerCookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agent_id: 'codex', branch_id: 'branch_br1', all_branches: true }),
        },
      );
      expect(ownerConnectCodex.status).toBe(200);

      const mgrListAgents = await authedFetch(`${server.url}/api/nexpilot/agents?probe=0`, cookie);
      expect(mgrListAgents.status).toBe(200);
      const mgrListJson = (await mgrListAgents.json()) as {
        connections: Array<{ agent_id: string }>;
      };
      expect(mgrListJson.connections.some((c) => c.agent_id === 'codex')).toBe(false);

      const mgrDisconnectOwnerCodex = await authedFetch(
        `${server.url}/api/nexpilot/agents/disconnect`,
        cookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agent_id: 'codex' }),
        },
      );
      expect(mgrDisconnectOwnerCodex.status).toBe(403);
      expect(((await mgrDisconnectOwnerCodex.json()) as { error: string }).error).toBe(
        'CROSS_BRANCH_DISCONNECT_DENIED',
      );

      // Owner cleanly disconnects codex before cleanup
      const ownerDiscCodex = await authedFetch(
        `${server.url}/api/nexpilot/agents/disconnect`,
        ownerCookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agent_id: 'codex' }),
        },
      );
      expect(ownerDiscCodex.status).toBe(200);

      // 3. Post balanced GL entry from the newly created plugin via Unified Ledger Bridge
      const journalRes = await authedFetch(`${server.url}/api/plugins/external/journal`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: 'custom.plugin.stone_quarry',
          description: 'تسجيل تشغيل وردية محجر',
          lines: [
            { account_code: '5010', debit_piasters: 42000, credit_piasters: 0 },
            { account_code: '1020', debit_piasters: 0, credit_piasters: 42000 },
          ],
        }),
      });
      expect(journalRes.status).toBe(200);

      // 4. Uninstall (Undo) requires Developer PIN -> moves to .removed/ -> Restore recovers it
      const uninstBlocked = await authedFetch(`${server.url}/api/plugins/external/uninstall`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: 'custom.plugin.stone_quarry',
        }),
      });
      expect(uninstBlocked.status).toBe(403);

      const uninstOk = await authedFetch(`${server.url}/api/plugins/external/uninstall`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: 'custom.plugin.stone_quarry',
          developer_pin: 'dev-secret-9955',
        }),
      });
      expect(uninstOk.status).toBe(200);

      // Store read & write MUST fail-closed (403) while external plugin is uninstalled
      const storeWhileRemovedGet = await authedFetch(
        `${server.url}/api/plugins/external/custom.plugin.stone_quarry/store`,
        cookie,
      );
      expect(storeWhileRemovedGet.status).toBe(403);

      const storeWhileRemovedPost = await authedFetch(
        `${server.url}/api/plugins/external/custom.plugin.stone_quarry/store`,
        cookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data: { blocked: true } }),
        },
      );
      expect(storeWhileRemovedPost.status).toBe(403);

      const restoreOk = await authedFetch(`${server.url}/api/plugins/external/restore`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: 'custom.plugin.stone_quarry',
          developer_pin: 'dev-secret-9955',
        }),
      });
      expect(restoreOk.status).toBe(200);

      // 4b. Live Proposal Approve & Reject endpoints matching PilotPage.tsx (P1-3)
      const createPropApprove = await authedFetch(`${server.url}/api/proposals/create`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          action_name: 'inventory.warehouse.create',
          summary_ar: 'إنشاء مخزن فرعي via Pilot',
          payload: {
            branch_id: 'branch_br1',
            code: 'WH-PILOT-1',
            name: 'مخزن Pilot التجريبي',
            is_primary: 0,
          },
        }),
      });
      expect(createPropApprove.status).toBe(200);
      const propApproveJson = (await createPropApprove.json()) as {
        proposal: { proposal_id: string };
      };

      const approveHttpRes = await authedFetch(`${server.url}/api/proposals/approve`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          proposal_id: propApproveJson.proposal.proposal_id,
          approver_user_id: 'user_owner_default',
          approver_pin: '0000',
          reason: 'موافق عليه عبر NexPilot',
        }),
      });
      expect(approveHttpRes.status).toBe(200);

      const createPropReject = await authedFetch(`${server.url}/api/proposals/create`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          action_name: 'inventory.warehouse.create',
          summary_ar: 'مقترح مرفوض',
          payload: {
            branch_id: 'branch_br1',
            code: 'WH-PILOT-2',
            name: 'مخزن مرفوض',
            is_primary: 0,
          },
        }),
      });
      expect(createPropReject.status).toBe(200);
      const propRejectJson = (await createPropReject.json()) as {
        proposal: { proposal_id: string };
      };

      const rejectHttpRes = await authedFetch(`${server.url}/api/proposals/reject`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          proposal_id: propRejectJson.proposal.proposal_id,
          reason: 'مرفوض بعد المراجعة',
        }),
      });
      expect(rejectHttpRes.status).toBe(200);

      // 5. UI Routing & SSR Render of PilotPage
      expect(ROUTE_LABELS_AR.pilot).toBeTruthy();
      expect(parseAppUrl('/pilot/studio')).toEqual({
        route: 'pilot',
        tab: 'studio',
      });

      const bootRes = await authedFetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, cookie);
      expect(bootRes.status).toBe(200);
      const bootJson = (await bootRes.json()) as { ok: boolean; data: BootstrapData };
      const bootstrap = bootJson.data;
      expect(isRouteEnabledForBootstrap(bootstrap, 'pilot')).toBe(true);
      expect(getEnabledNavRoutes(bootstrap)).toContain('pilot');

      const PilotPage = await loadPageComponent<{
        bootstrap: BootstrapData;
        user: AuthUser;
        activeTab?: string;
        onNavigate: (target: 'launcher') => void;
        onRefresh: () => Promise<void>;
        notify: (kind: 'info' | 'success' | 'error', msg: string) => void;
      }>('PilotPage', 'PilotPage');

      const currentUser = bootstrap.users.find((u) => u.id === 'user_manager_1') ?? bootstrap.users[0];
      if (!currentUser) {
        throw new Error('Expected user in bootstrap');
      }

      const pilotHtml = renderToStaticMarkup(
        createElement(PilotPage, {
          bootstrap,
          user: currentUser,
          activeTab: 'studio',
          onNavigate: () => {},
          onRefresh: async () => {},
          notify: () => {},
        }),
      );
      expect(pilotHtml).toContain('NexPilot');
      expect(pilotHtml).toContain('ربط المساعدين ومراجعة المقترحات');
      expect(pilotHtml).toContain('NexBooks');
    } finally {
      await server.close();
      db.close();
    }
  });
});
