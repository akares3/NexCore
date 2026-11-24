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

  it('enforces developer PIN on /api/plugins/toggle and /api/plugins/preset over HTTP', async () => {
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
    } finally {
      await server.close();
      db.close();
    }
  });

  it('defaults enforceDeveloperPin to fail-closed (true) when startWebShellServer options omit it', async () => {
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
    } finally {
      await server.close();
      db.close();
    }
  });
});
