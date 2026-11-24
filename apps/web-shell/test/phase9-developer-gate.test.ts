import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '@nexcore/database';
import { LocalDeveloperPinProvider } from '@nexcore/plugin-harness';
import { seedCairoDemoDatabase, startWebShellServer } from '../src/index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function authedFetch(
  url: string,
  cookie: string,
  options: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(options.headers || {});
  headers.set('Cookie', cookie);
  return fetch(url, { ...options, headers });
}

describe('Phase 9 / P9-T02: Developer PIN Gate & HTTP Enforcement', () => {
  it('enforces LocalDeveloperPinProvider progressive lockout and Argon2id verification', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-devpin-unit-'));
    tempDirs.push(dir);
    const gateFilePath = path.join(dir, 'developer-gate.json');

    const provider = new LocalDeveloperPinProvider({
      gateFilePath,
      initialPin: 'dev-secret-4321',
    });

    // 1. Missing developer PIN
    const rMissing = provider.verifyEntitlement({
      branchId: 'branch_br1',
    });
    expect(rMissing.allowed).toBe(false);
    expect(rMissing.reason).toBe('DEVELOPER_PIN_REQUIRED');

    // 2. Invalid developer PIN
    const rWrong = provider.verifyEntitlement({
      branchId: 'branch_br1',
      developerPin: 'wrong-pin',
    });
    expect(rWrong.allowed).toBe(false);
    expect(rWrong.reason).toBe('INVALID_DEVELOPER_PIN');
    expect(provider.getFailedAttempts()).toBe(1);

    // 3. Test bypass
    const rBypass = provider.verifyEntitlement({
      branchId: 'branch_br1',
      allowTestBypass: true,
    });
    expect(rBypass.allowed).toBe(true);

    // 4. Trigger lockout with 4 more failed attempts (total 5)
    for (let i = 0; i < 4; i += 1) {
      provider.verifyEntitlement({
        branchId: 'branch_br1',
        developerPin: 'wrong-pin',
      });
    }
    expect(provider.getFailedAttempts()).toBe(5);
    expect(provider.isLocked()).toBe(true);

    // Any attempt during lockout is locked out
    const rLocked = provider.verifyEntitlement({
      branchId: 'branch_br1',
      developerPin: 'dev-secret-4321',
    });
    expect(rLocked.allowed).toBe(false);
    expect(rLocked.reason).toBe('DEVELOPER_PIN_LOCKED_OUT');
    expect(rLocked.tier).toBe('tier_5_attempts');
    expect(rLocked.lockoutRemainingMs).toBeGreaterThan(0);

    // Reset lockout
    provider.resetLockout();
    expect(provider.isLocked()).toBe(false);

    // 5. Valid developer PIN succeeds and resets failed attempts
    const rSuccess = provider.verifyEntitlement({
      branchId: 'branch_br1',
      developerPin: 'dev-secret-4321',
    });
    expect(rSuccess.allowed).toBe(true);
    expect(provider.getFailedAttempts()).toBe(0);

    // 6. Update PIN and verify new PIN
    provider.setPin('new-dev-pin-8899');
    const rOld = provider.verifyEntitlement({
      branchId: 'branch_br1',
      developerPin: 'dev-secret-4321',
    });
    expect(rOld.allowed).toBe(false);
    const rNew = provider.verifyEntitlement({
      branchId: 'branch_br1',
      developerPin: 'new-dev-pin-8899',
    });
    expect(rNew.allowed).toBe(true);
  });

  it(
    'enforces developer PIN on /api/plugins/toggle and /api/plugins/preset over HTTP',
    { timeout: 60000 },
    async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-devpin-http-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'test-http.sqlite');
    const db = openDatabase({ dbPath });
    seedCairoDemoDatabase(db);

    const devProvider = new LocalDeveloperPinProvider({
      gateFilePath: path.join(dir, 'developer-gate.json'),
      initialPin: 'nex-dev-pin-7788',
    });

    const server = await startWebShellServer({
      db,
      dbPath,
      port: 0,
      host: '127.0.0.1',
      enforceDeveloperPin: true,
      developerPinProvider: devProvider,
    });

    try {
      // Login as branch manager
      const loginRes = await fetch(`${server.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 'user_manager_1', pin_code: '9988' }),
      });
      expect(loginRes.status).toBe(200);
      const cookieHeader = loginRes.headers.get('set-cookie');
      expect(cookieHeader).toBeTruthy();
      const cookie = (cookieHeader || '').split(';')[0] || '';

      // 1. Attempt plugin toggle WITHOUT developer_pin -> 403 DEVELOPER_PIN_REQUIRED
      const toggleNoDevPin = await authedFetch(`${server.url}/api/plugins/toggle`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: 'nexcore.plugin.nexcash',
          enabled: false,
        }),
      });
      expect(toggleNoDevPin.status).toBe(403);
      const errNoPin = (await toggleNoDevPin.json()) as { error: string };
      expect(errNoPin.error).toBe('DEVELOPER_PIN_REQUIRED');

      // 2. Attempt plugin preset with WRONG developer_pin -> 403 INVALID_DEVELOPER_PIN
      const presetWrongPin = await authedFetch(`${server.url}/api/plugins/preset`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          preset: 'fnb',
          developer_pin: 'wrong-pin-0000',
        }),
      });
      expect(presetWrongPin.status).toBe(403);
      const errWrongPin = (await presetWrongPin.json()) as { error: string };
      expect(errWrongPin.error).toBe('INVALID_DEVELOPER_PIN');

      // 3. Attempt plugin toggle with VALID developer_pin -> 200 OK
      const toggleValidPin = await authedFetch(`${server.url}/api/plugins/toggle`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: 'nexcore.plugin.nexkitchen',
          enabled: true,
          developer_pin: 'nex-dev-pin-7788',
        }),
      });
      expect(toggleValidPin.status).toBe(200);
      const okJson = (await toggleValidPin.json()) as { ok: boolean };
      expect(okJson.ok).toBe(true);

      // 4. Attempt plugin preset with VALID developer_pin -> 200 OK
      const presetValidPin = await authedFetch(`${server.url}/api/plugins/preset`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          preset: 'retail',
          developer_pin: 'nex-dev-pin-7788',
        }),
      });
      expect(presetValidPin.status).toBe(200);
      const presetJson = (await presetValidPin.json()) as { ok: boolean; active_preset: string };
      expect(presetJson.ok).toBe(true);
      expect(presetJson.active_preset).toBe('retail');

      // 5. Branch setup with preset 'fnb' succeeds 200 when valid developer_pin is supplied
      const branchSetupOk = await authedFetch(`${server.url}/api/branches/setup`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'فرع مطعم مصر الجديدة',
          code: 'BR-FNB-OK',
          preset: 'fnb',
          developer_pin: 'nex-dev-pin-7788',
        }),
      });
      expect(branchSetupOk.status).toBe(200);
      const branchSetupJson = (await branchSetupOk.json()) as {
        ok: boolean;
        branch: { id: string; code: string };
      };
      expect(branchSetupJson.ok).toBe(true);
      expect(branchSetupJson.branch.code).toBe('BR-FNB-OK');
    } finally {
      await server.close();
      db.close();
    }
  });

  it(
    'defaults enforceDeveloperPin to fail-closed (true) and blocks core.plugin.toggle/core.module.toggle/proposal/branch-setup bypasses',
    { timeout: 60000 },
    async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-devpin-default-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'default-fail-closed.sqlite');
    const db = openDatabase({ dbPath });
    seedCairoDemoDatabase(db);

    const server = await startWebShellServer({
      db,
      dbPath,
      pluginsDir: path.join(dir, 'plugins'),
      port: 0,
      host: '127.0.0.1',
    });

    try {
      const loginRes = await fetch(`${server.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 'user_manager_1', pin_code: '9988' }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      const toggleRes = await authedFetch(`${server.url}/api/plugins/toggle`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: 'nexcore.plugin.nexkitchen',
          enabled: true,
        }),
      });
      expect(toggleRes.status).toBe(403);
      expect(((await toggleRes.json()) as { error: string }).error).toBe('DEVELOPER_PIN_REQUIRED');

      const creatorRes = await authedFetch(`${server.url}/api/nexpilot/creator/build`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          request: {
            slug: 'default_blocked',
            brand_name: 'BlockedDefault',
            title_ar: 'إضافة مرفوضة',
            description_ar: 'يجب أن تفشل بدون رقم PIN المطور',
          },
        }),
      });
      expect(creatorRes.status).toBe(403);
      expect(((await creatorRes.json()) as { error: string }).error).toContain(
        'DEVELOPER_PIN_REQUIRED',
      );

      // Login as owner (PIN 0000) to confirm Owner PIN / role cannot bypass Developer PIN gate
      const ownerLogin = await fetch(`${server.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 'user_owner_default', pin_code: '0000' }),
      });
      expect(ownerLogin.status).toBe(200);
      const ownerCookie = (ownerLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      // Direct POST /api/action core.plugin.toggle & core.module.toggle -> 403 DEVELOPER_PIN_REQUIRED
      for (const blockedAction of ['core.plugin.toggle', 'core.module.toggle'] as const) {
        const actionBypass = await authedFetch(`${server.url}/api/action`, ownerCookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: blockedAction,
            payload:
              blockedAction === 'core.plugin.toggle'
                ? {
                    branch_id: 'branch_br1',
                    plugin_id: 'nexcore.plugin.nexcustody',
                    is_enabled: 1,
                  }
                : {
                    branch_id: 'branch_br1',
                    module_id: 'kds',
                    is_enabled: 1,
                  },
          }),
        });
        expect(actionBypass.status).toBe(403);
        expect(((await actionBypass.json()) as { error: string }).error).toBe(
          'DEVELOPER_PIN_REQUIRED',
        );
      }

      // Proposal Gate core.plugin.toggle / core.module.toggle -> 403 DEVELOPER_PIN_REQUIRED
      const proposalBypass = await authedFetch(`${server.url}/api/proposals/create`, ownerCookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          action_name: 'core.plugin.toggle',
          summary_ar: 'محاولة تفعيل إضافة عبر مقترح بدون PIN المطور',
          payload: {
            branch_id: 'branch_br1',
            plugin_id: 'nexcore.plugin.nexkitchen',
            is_enabled: 1,
          },
        }),
      });
      expect(proposalBypass.status).toBe(403);
      expect(((await proposalBypass.json()) as { error: string }).error).toContain(
        'DEVELOPER_PIN_REQUIRED',
      );

      // Branch setup with preset 'fnb' without developer_pin -> 403 DEVELOPER_PIN_REQUIRED and no DB branch created
      const branchSetupBlocked = await authedFetch(
        `${server.url}/api/branches/setup`,
        ownerCookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'فرع مطعم بدون تصريح',
            code: 'BR-FNB-NO-PIN',
            preset: 'fnb',
          }),
        },
      );
      expect(branchSetupBlocked.status).toBe(403);
      expect(((await branchSetupBlocked.json()) as { error: string }).error).toBe(
        'DEVELOPER_PIN_REQUIRED',
      );
      const blockedBranchRow = db
        .prepare("SELECT id FROM branches WHERE code = 'BR-FNB-NO-PIN'")
        .get();
      expect(blockedBranchRow).toBeUndefined();
    } finally {
      await server.close();
      db.close();
    }
  });
});
