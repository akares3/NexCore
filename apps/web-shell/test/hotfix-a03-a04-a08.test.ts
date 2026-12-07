import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DailyBackupScheduler,
  createEncryptedBackup,
  executeRegisteredAction,
  handleMcpJsonRpcRequest,
  resolveEffectiveBranchId,
  restoreEncryptedBackup,
  verifyBackupDeep,
} from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import {
  AcpCliProviderAdapter,
  LocalAgentScanner,
  parseOpenCodeModelsOutput,
  stripAnsiEscapeCodes,
  type AcpSpawnProcess,
} from '@nexcore/nexpilot';
import { seedCairoDemoDatabase } from '../src/demo-seed.js';
import { startWebShellServer, type RunningWebShellServer } from '../src/server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');

const tempDirs: string[] = [];
const runningServers: RunningWebShellServer[] = [];
const trackedDbs: Array<{ close: () => void }> = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createWorkspaceTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(WORKSPACE_ROOT, prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (trackedDbs.length > 0) {
    const dbInst = trackedDbs.pop();
    if (dbInst) {
      try {
        dbInst.close();
      } catch {
        // already closed
      }
    }
  }
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
    if (srv) {
      await srv.close();
      try {
        srv.getDb().close();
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

async function loginCookie(
  baseUrl: string,
  pinCode: string,
  userId?: string,
): Promise<{ status: number; cookie: string; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pin_code: pinCode,
      ...(userId ? { user_id: userId } : {}),
    }),
  });
  const setCookie = res.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, cookie, body };
}

describe('Surgical Hotfix — A-04 Backup Dir, A-08 Refunded VAT Parity, A-03 Branch Validation', () => {
  it(
    '[HOTFIX-A04] allows cli-start.ts sibling backupDir outside os.tmpdir while keeping PATH_FORBIDDEN for unapproved directories',
    { timeout: 60_000 },
    async () => {
    const prevNexcoreHome = process.env['NEXCORE_HOME'];
    const cliDir = createWorkspaceTempDir('.tmp-hotfix-a04-');
    const dbDir = path.join(cliDir, '.nexcore-demo');
    fs.mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'cairo-studio.sqlite');
    const backupDir = path.resolve(path.dirname(dbPath), 'backups');
    const restorePath = path.resolve(path.dirname(dbPath), 'restores', 'verified-restore.sqlite');
    const homeDir = path.join(cliDir, 'nexcore-home');
    process.env['NEXCORE_HOME'] = homeDir;

    try {
      const db = openDatabase({ dbPath });
      seedCairoDemoDatabase(db);

      const directBackup = createEncryptedBackup(db, {
        branchId: 'branch_br1',
        backupType: 'daily_encrypted',
        outputDir: backupDir,
      });
      expect(directBackup.encryptionVerified).toBe(true);
      expect(path.resolve(path.dirname(directBackup.filePath))).toBe(path.resolve(backupDir));
      expect(verifyBackupDeep(db, directBackup.id).checksumValid).toBe(true);

      const restored = restoreEncryptedBackup(db, {
        backupId: directBackup.id,
        targetPath: restorePath,
        restoreDeviceId: 'device_srv_br1',
      });
      expect(restored.integrityCheck).toBe('ok');
      expect(restored.verifiedRestore).toBe(true);

      // Containment check: unapproved sibling & traversal dirs MUST remain rejected with PATH_FORBIDDEN
      expect(() =>
        createEncryptedBackup(db, {
          branchId: 'branch_br1',
          backupType: 'daily_encrypted',
          outputDir: path.join(cliDir, 'unapproved-folder'),
        }),
      ).toThrow(/PATH_FORBIDDEN/);

      expect(() =>
        createEncryptedBackup(db, {
          branchId: 'branch_br1',
          backupType: 'daily_encrypted',
          outputDir: path.join(backupDir, '..', 'escaped-folder'),
        }),
      ).toThrow(/PATH_FORBIDDEN/);

      // Full cli-start.ts HTTP server flow: POST /api/backups/run with backupDir beside dbPath
      const server = await startWebShellServer({
        db,
        dbPath,
        backupDir,
        nexcoreHome: homeDir,
        port: 0,
        enforceDeveloperPin: true,
        allowLegacyTestBypass: true,
      });
      runningServers.push(server);

      const ownerAuth = await loginCookie(server.url, '0000', 'user_owner_default');
      expect(ownerAuth.status).toBe(200);

      const httpRes = await fetch(`${server.url}/api/backups/run`, {
        method: 'POST',
        headers: {
          Cookie: ownerAuth.cookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ branch_id: 'branch_br1', backup_type: 'daily_encrypted' }),
      });
      expect(httpRes.status).toBe(200);
      const httpJson = (await httpRes.json()) as {
        ok: boolean;
        backup: { id: string; filePath: string; encryptionVerified: boolean };
      };
      expect(httpJson.ok).toBe(true);
      expect(httpJson.backup.encryptionVerified).toBe(true);
      expect(path.resolve(path.dirname(httpJson.backup.filePath))).toBe(path.resolve(backupDir));
      expect(fs.existsSync(httpJson.backup.filePath)).toBe(true);
    } finally {
      if (prevNexcoreHome === undefined) {
        delete process.env['NEXCORE_HOME'];
      } else {
        process.env['NEXCORE_HOME'] = prevNexcoreHome;
      }
    }
  });

  it(
    '[HOTFIX-A08] excludes refunded orders from order_vat_total and filtered vat_total_piasters in posRegister so order_vat matches gl_vat to 0 piasters',
    { timeout: 30_000 },
    () => {
    const tmpDir = createTempDir('nexcore-hotfix-a08-');
    const db = openDatabase({ dbPath: path.join(tmpDir, 'db.sqlite') });
    try {
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      const shift = executeRegisteredAction(
        'pos.shift.open',
        {
          branch_id: 'branch_nasr',
          device_id: 'device_nasr_1',
          cashier_user_id: 'user_cashier_1',
          tax_policy_id: 'tax_policy_nasr_v1',
          opening_float_piasters: 10000,
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_nasr_1' },
      ).data as { shift_id: string };

      // Create + pay two orders in the same shift, then refund the second one completely
      const orderKeep = executeRegisteredAction(
        'pos.order.create',
        {
          branch_id: 'branch_nasr',
          shift_id: shift.shift_id,
          order_type: 'takeaway',
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_nasr_1' },
      ).data as { order_id: string };

      const keptAdded = executeRegisteredAction(
        'pos.order.addItems',
        {
          order_id: orderKeep.order_id,
          items: [{ item_id: 'item_tee_blk_m', quantity: 2 }],
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_nasr_1' },
      ).data as { total_piasters: number; tax_piasters: number };
      expect(keptAdded.tax_piasters).toBeGreaterThan(0);

      executeRegisteredAction(
        'pos.order.payAndComplete',
        {
          order_id: orderKeep.order_id,
          payments: [{ payment_method: 'cash', amount_piasters: keptAdded.total_piasters }],
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_nasr_1' },
      );

      const orderRefunded = executeRegisteredAction(
        'pos.order.create',
        {
          branch_id: 'branch_nasr',
          shift_id: shift.shift_id,
          order_type: 'takeaway',
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_nasr_1' },
      ).data as { order_id: string };

      const refAdded = executeRegisteredAction(
        'pos.order.addItems',
        {
          order_id: orderRefunded.order_id,
          items: [{ item_id: 'item_tee_wht_l', quantity: 1 }],
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_nasr_1' },
      ).data as { total_piasters: number; tax_piasters: number };
      expect(refAdded.tax_piasters).toBeGreaterThan(0);

      executeRegisteredAction(
        'pos.order.payAndComplete',
        {
          order_id: orderRefunded.order_id,
          payments: [{ payment_method: 'cash', amount_piasters: refAdded.total_piasters }],
        },
        { db, actorType: 'user', actorId: 'user_cashier_1', deviceId: 'device_nasr_1' },
      );

      executeRegisteredAction(
        'pos.order.refund',
        {
          order_id: orderRefunded.order_id,
          amount_piasters: refAdded.total_piasters,
          restock: 1,
          reason: 'A-08 VAT parity verification refund',
          approved_by_user_id: 'user_owner_default',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_nasr_1' },
      );

      const today = new Date().toISOString().slice(0, 10);

      // 1. Branch-wide posRegister: refunded VAT excluded so order_vat_piasters === gl_vat_collected_piasters
      const fullReg = executeRegisteredAction(
        'reports.builtin.posRegister',
        { branch_id: 'branch_nasr', from_date: '2026-01-01', to_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_nasr_1' },
      ).data as {
        refunds_piasters: number;
        order_vat_piasters: number;
        gl_vat_collected_piasters: number;
        vat_total_piasters: number;
      };
      expect(fullReg.refunds_piasters).toBeGreaterThanOrEqual(refAdded.total_piasters);
      expect(fullReg.order_vat_piasters).toBe(fullReg.gl_vat_collected_piasters);
      expect(fullReg.vat_total_piasters).toBe(fullReg.gl_vat_collected_piasters);

      // 2. Shift-filtered posRegister: only the kept order's VAT remains
      const shiftReg = executeRegisteredAction(
        'reports.builtin.posRegister',
        { branch_id: 'branch_nasr', shift_id: shift.shift_id, from_date: today, to_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_nasr_1' },
      ).data as {
        order_vat_piasters: number;
        vat_total_piasters: number;
      };
      expect(shiftReg.order_vat_piasters).toBe(keptAdded.tax_piasters);
      expect(shiftReg.vat_total_piasters).toBe(keptAdded.tax_piasters);

      // 3. Partial refund on the kept order: order stays 'completed' while GL reverses proportional VAT -> MUST still match gl_vat to 0 piasters
      const partialRefundAmt = Math.floor(keptAdded.total_piasters / 2);
      executeRegisteredAction(
        'pos.order.refund',
        {
          order_id: orderKeep.order_id,
          amount_piasters: partialRefundAmt,
          restock: 0,
          reason: 'A-08 partial refund VAT parity verification',
          approved_by_user_id: 'user_owner_default',
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_nasr_1' },
      );

      const postPartialFull = executeRegisteredAction(
        'reports.builtin.posRegister',
        { branch_id: 'branch_nasr', from_date: '2026-01-01', to_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_nasr_1' },
      ).data as {
        order_vat_piasters: number;
        gl_vat_collected_piasters: number;
        vat_total_piasters: number;
      };
      expect(postPartialFull.order_vat_piasters).toBe(postPartialFull.gl_vat_collected_piasters);
      expect(postPartialFull.vat_total_piasters).toBe(postPartialFull.gl_vat_collected_piasters);

      const postPartialShift = executeRegisteredAction(
        'reports.builtin.posRegister',
        { branch_id: 'branch_nasr', shift_id: shift.shift_id, from_date: today, to_date: today },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_nasr_1' },
      ).data as {
        order_vat_piasters: number;
        vat_total_piasters: number;
      };
      expect(postPartialShift.order_vat_piasters).toBeLessThan(keptAdded.tax_piasters);
      expect(postPartialShift.vat_total_piasters).toBe(postPartialShift.order_vat_piasters);
    } finally {
      db.close();
    }
  });

  it('[HOTFIX-A03] rejects any non-existent branch_id with explicit BRANCH_NOT_FOUND across actions, HTTP APIs, and MCP instead of empty lists or fallback', async () => {
    const tmpDir = createTempDir('nexcore-hotfix-a03-');
    const dbPath = path.join(tmpDir, 'db.sqlite');
    const db = openDatabase({ dbPath });
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);

    const bogusBranch = `branch_nonexistent_${crypto.randomUUID().slice(0, 8)}`;

    // Regression anchor preserved: resolveEffectiveBranchId(db, 'missing_branch') -> 'branch_br1'
    expect(resolveEffectiveBranchId(db, 'missing_branch')).toBe('branch_br1');

    // 1. Direct defineAction calls reject non-existent branch_id cleanly
    const actionCases: Array<[string, Record<string, unknown>]> = [
      ['pos.order.list', { branch_id: bogusBranch }],
      ['pos.shift.list', { branch_id: bogusBranch }],
      ['crm.customer.list', { branch_id: bogusBranch }],
      ['inventory.purchase.list', { branch_id: bogusBranch }],
      ['inventory.transfer.list', { branch_id: bogusBranch }],
      ['reports.builtin.posRegister', { branch_id: bogusBranch }],
      ['reports.custom.run', { report_id: 'custom_missing', filters: { branch_id: bogusBranch } }],
      ['core.audit.list', { branch_id: bogusBranch }],
      ['core.backup.list', { branch_id: bogusBranch }],
      ['accounting.reports.vat', { branch_id: bogusBranch }],
      ['pulse.owner.summary', { branch_id: bogusBranch }],
    ];

    for (const [actionName, payload] of actionCases) {
      expect(() =>
        executeRegisteredAction(actionName, payload, {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
        }),
      ).toThrow(/BRANCH_NOT_FOUND/);
    }

    // Valid branch and reports 'all' still work normally
    const allReport = executeRegisteredAction(
      'reports.builtin.posRegister',
      { branch_id: 'all' },
      { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
    ).data as { report_id: string };
    expect(allReport.report_id).toBe('pos_register');

    // 2. Web Shell HTTP endpoints reject explicit non-existent branch_id with 404 BRANCH_NOT_FOUND
    const server = await startWebShellServer({
      db,
      dbPath,
      nexcoreHome: path.join(tmpDir, 'nexcore-home'),
      port: 0,
      enforceDeveloperPin: true,
      allowLegacyTestBypass: true,
    });
    runningServers.push(server);

    const ownerAuth = await loginCookie(server.url, '0000', 'user_owner_default');
    expect(ownerAuth.status).toBe(200);

    const getUrls = [
      `/api/orders?branch_id=${bogusBranch}`,
      `/api/shifts?branch_id=${bogusBranch}`,
      `/api/customers?branch_id=${bogusBranch}`,
      `/api/purchases?branch_id=${bogusBranch}`,
      `/api/transfers?branch_id=${bogusBranch}`,
      `/api/accounting/overview?branch_id=${bogusBranch}`,
      `/api/reports/catalog?branch_id=${bogusBranch}`,
      `/api/backups?branch_id=${bogusBranch}`,
      `/api/bootstrap?branch_id=${bogusBranch}`,
      `/api/audit?branch_id=${bogusBranch}`,
      `/api/pulse/proposals?branch_id=${bogusBranch}`,
    ];

    for (const urlPath of getUrls) {
      const resp = await fetch(`${server.url}${urlPath}`, {
        headers: { Cookie: ownerAuth.cookie },
      });
      expect(resp.status).toBe(404);
      const json = (await resp.json()) as { error?: string };
      expect(json.error).toMatch(/BRANCH_NOT_FOUND/);
    }

    const postReports = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerAuth.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ report_id: 'pos_register', filters: { branch_id: bogusBranch } }),
    });
    expect(postReports.status).toBe(404);
    expect(((await postReports.json()) as { error?: string }).error).toMatch(/BRANCH_NOT_FOUND/);

    const postAction = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: ownerAuth.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pos.order.list', payload: { branch_id: bogusBranch } }),
    });
    expect(postAction.status).toBe(404);
    expect(((await postAction.json()) as { error?: string }).error).toMatch(/BRANCH_NOT_FOUND/);

    // Allowed 'all' on reports HTTP + omitted branch_id keep working
    const allCatalog = await fetch(`${server.url}/api/reports/catalog?branch_id=all`, {
      headers: { Cookie: ownerAuth.cookie },
    });
    expect(allCatalog.status).toBe(200);

    const defaultOrders = await fetch(`${server.url}/api/orders`, {
      headers: { Cookie: ownerAuth.cookie },
    });
    expect(defaultOrders.status).toBe(200);

    // Branch-restricted manager requesting bogus branch still gets 403 CROSS_BRANCH before BRANCH_NOT_FOUND
    const mgrAuth = await loginCookie(server.url, '9988', 'user_manager_1');
    expect(mgrAuth.status).toBe(200);
    const mgrBogus = await fetch(`${server.url}/api/orders?branch_id=${bogusBranch}`, {
      headers: { Cookie: mgrAuth.cookie },
    });
    expect(mgrBogus.status).toBe(403);

    // 3. MCP tools/call rejects non-existent branch_id clearly with BRANCH_NOT_FOUND
    const mcpOrders = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'pos.order.list', arguments: { branch_id: bogusBranch } },
      },
      { db, auth: { authorized: true, source: 'static', allBranches: true } },
    );
    expect(JSON.stringify(mcpOrders)).toMatch(/BRANCH_NOT_FOUND/);

    const mcpProposals = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'nexpilot.proposal.list', arguments: { branch_id: bogusBranch } },
      },
      { db, auth: { authorized: true, source: 'static', allBranches: true } },
    );
    expect(JSON.stringify(mcpProposals)).toMatch(/BRANCH_NOT_FOUND/);
  });

  it(
    '[HOTFIX-SCHEDULER-RESET] DailyBackupScheduler tracks active dbRef.current without crashing on closed DB, and EPERM reset recovers safely with Arabic error',
    { timeout: 60_000 },
    async () => {
    const prevNexcoreHome = process.env['NEXCORE_HOME'];
    const cliDir = createWorkspaceTempDir('.tmp-hotfix-sched-');
    const dbDir = path.join(cliDir, '.nexcore-demo');
    fs.mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'cairo-studio.sqlite');
    const backupDir = path.resolve(path.dirname(dbPath), 'backups');
    const homeDir = path.join(cliDir, 'nexcore-home');
    process.env['NEXCORE_HOME'] = homeDir;

    try {
      // 1. DailyBackupScheduler with getDb() follows swapped DB handle and survives closed DB safely
      const db1 = openDatabase({ dbPath: path.join(dbDir, 'sched-1.sqlite') });
      trackedDbs.push(db1);
      seedCairoDemoDatabase(db1);
      let currentDb = db1;
      const scheduler = new DailyBackupScheduler({
        getDb: () => currentDb,
        defaultBranchId: 'branch_br1',
        outputDir: backupDir,
      });

      const firstTick = scheduler.tick(new Date(), true);
      expect(firstTick.ran).toBe(true);
      expect(firstTick.verified).toBe(true);

      // Swap DB handle as performDatabaseReset / restore does
      db1.close();
      const db2 = openDatabase({ dbPath: path.join(dbDir, 'sched-2.sqlite') });
      trackedDbs.push(db2);
      seedCairoDemoDatabase(db2);
      currentDb = db2;

      const secondTick = scheduler.tick(new Date(), true);
      expect(secondTick.ran).toBe(true);
      expect(secondTick.verified).toBe(true);

      // Even if active DB is closed mid-flight, tick() MUST NOT throw uncaught error
      db2.close();
      const closedTick = scheduler.tick(new Date(), true);
      expect(closedTick.ran).toBe(false);
      expect(typeof closedTick.error).toBe('string');

      // 2. Server with background workers enabled survives DB reset & recovers safely if file is locked (EPERM/EBUSY)
      const liveDb = openDatabase({ dbPath });
      trackedDbs.push(liveDb);
      seedCairoDemoDatabase(liveDb);
      const server = await startWebShellServer({
        db: liveDb,
        dbPath,
        backupDir,
        nexcoreHome: homeDir,
        port: 0,
        enableBackgroundWorkers: true,
        enforceDeveloperPin: true,
        allowLegacyTestBypass: true,
      });
      runningServers.push(server);

      const ownerAuth = await loginCookie(server.url, '0000', 'user_owner_default');
      expect(ownerAuth.status).toBe(200);

      // Clean reset succeeds and server stays healthy with background timers active
      const cleanReset = await fetch(`${server.url}/api/system/reset`, {
        method: 'POST',
        headers: { Cookie: ownerAuth.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'demo', owner_pin: '0000' }),
      });
      expect(cleanReset.status).toBe(200);

      const relogin = await loginCookie(server.url, '0000', 'user_owner_default');
      expect(relogin.status).toBe(200);

      // Hold a second open SQLite connection on dbPath to trigger Windows EPERM/EBUSY lock on reset
      const lockerDb = openDatabase({ dbPath });
      trackedDbs.push(lockerDb);
      try {
        lockerDb.prepare('SELECT 1').get();
        const lockedReset = await fetch(`${server.url}/api/system/reset`, {
          method: 'POST',
          headers: { Cookie: relogin.cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'demo', owner_pin: '0000' }),
        });
        if (process.platform === 'win32') {
          expect(lockedReset.status).toBe(409);
          const lockedJson = (await lockedReset.json()) as { ok: boolean; error?: string };
          expect(lockedJson.ok).toBe(false);
          expect(lockedJson.error).toMatch(/DB_RESET_LOCKED/);
          expect(lockedJson.error).toContain('تم إعادة فتح قاعدة البيانات السابقة بأمان');

          // Server MUST have reopened the old DB and continue responding 200 OK
          const postLockBootstrap = await fetch(`${server.url}/api/bootstrap`, {
            headers: { Cookie: relogin.cookie },
          });
          expect(postLockBootstrap.status).toBe(200);
        }
      } finally {
        lockerDb.close();
      }
    } finally {
      if (prevNexcoreHome === undefined) {
        delete process.env['NEXCORE_HOME'];
      } else {
        process.env['NEXCORE_HOME'] = prevNexcoreHome;
      }
    }
  });

  it('[HOTFIX-OPENCODE] omits --model for opencode/default, discovers real opencode models, and strips ANSI escape codes from errors & output', async () => {
    const fakeBin = process.platform === 'win32' ? 'C:\\fake\\opencode.exe' : '/usr/local/bin/opencode';
    const scanner = new LocalAgentScanner({
      env: { PATH: path.dirname(fakeBin) },
      pathExists: (target) => path.resolve(target).toLowerCase() === path.resolve(fakeBin).toLowerCase(),
    });

    const spawnedArgsList: string[][] = [];
    let spawnBehavior: 'ok' | 'ansi_error' = 'ok';

    const createFakeChild = (args: readonly string[]): AcpSpawnProcess => {
      spawnedArgsList.push([...args]);
      const emitter = new EventEmitter();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const stdin = new PassThrough();
      const proc: AcpSpawnProcess = {
        stdout,
        stderr,
        stdin,
        killed: false,
        kill: () => true,
        on(event, listener) {
          emitter.on(event, listener);
          return proc;
        },
      };
      setImmediate(() => {
        if (spawnBehavior === 'ok') {
          stdout.write(Buffer.from('\u001b[32mملخص المبيعات اليوم\u001b[0m'));
          stdout.end();
          stderr.end();
          emitter.emit('close', 0, null);
        } else {
          stderr.write(
            Buffer.from('\u001b[31;1mError:\u001b[0m \u001b[33mProviderModelNotFoundError\u001b[0m'),
          );
          stdout.end();
          stderr.end();
          emitter.emit('close', 1, null);
        }
      });
      return proc;
    };

    const adapter = new AcpCliProviderAdapter({
      agentId: 'opencode',
      scanner,
      pathExists: (target) => path.resolve(target).toLowerCase() === path.resolve(fakeBin).toLowerCase(),
      spawnFn: (_cmd, args) => createFakeChild(args),
      probeModelsFn: () =>
        '\u001b[32mgoogle/gemini-2.5-pro\u001b[0m\nanthropic/claude-sonnet-4-5\nopencode/big-pickle\n',
    });

    // 1. Dynamic model discovery from `opencode models` strips ANSI & keeps opencode/default first
    const models = adapter.listModels();
    expect(models[0]?.id).toBe('opencode/default');
    expect(models[0]?.isDefault).toBe(true);
    expect(models.map((m) => m.id)).toEqual([
      'opencode/default',
      'google/gemini-2.5-pro',
      'anthropic/claude-sonnet-4-5',
      'opencode/big-pickle',
    ]);
    expect(parseOpenCodeModelsOutput('\u001b[36mopenai/gpt-5\u001b[0m').map((m) => m.id)).toEqual([
      'opencode/default',
      'openai/gpt-5',
    ]);

    // 2. Selecting opencode/default MUST invoke `opencode run` WITHOUT `--model opencode/default`
    const streamedChunks: string[] = [];
    const defaultTurn = await adapter.streamTurn({
      prompt: 'اعرض المبيعات',
      model: 'opencode/default',
      onDelta: (chunk) => streamedChunks.push(chunk),
    });
    expect(defaultTurn.ok).toBe(true);
    expect(defaultTurn.outputText).toBe('ملخص المبيعات اليوم');
    expect(streamedChunks.join('')).toBe('ملخص المبيعات اليوم');
    expect(spawnedArgsList[0]).toEqual(['run']);

    // 3. Selecting an explicit model passes `--model <model>`
    const explicitTurn = await adapter.streamTurn({
      prompt: 'اعرض المبيعات',
      model: 'anthropic/claude-sonnet-4-5',
    });
    expect(explicitTurn.ok).toBe(true);
    expect(spawnedArgsList[1]).toEqual(['run', '--model', 'anthropic/claude-sonnet-4-5']);

    // 4. ANSI codes in CLI error messages are completely stripped
    spawnBehavior = 'ansi_error';
    const errTurn = await adapter.streamTurn({
      prompt: 'اعرض المبيعات',
      model: 'opencode/default',
    });
    expect(errTurn.ok).toBe(false);
    expect(errTurn.error).toBe('Error: ProviderModelNotFoundError');
    expect(stripAnsiEscapeCodes('\u001b[31mTest\u001b[0m')).toBe('Test');
  });
});
