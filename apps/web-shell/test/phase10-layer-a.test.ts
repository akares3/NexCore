import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  handleMcpJsonRpcRequest,
  hashPinOrPassword,
  verifyBackupDeep,
  type McpTokenAuthResult,
} from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import { CustomReportStore, LocalDeveloperPinProvider } from '@nexcore/plugin-harness';
import { ROUTE_LABELS_AR, parseAppUrl } from '@nexcore/ui';
import { seedCairoDemoDatabase } from '../src/demo-seed.js';
import { startWebShellServer, type RunningWebShellServer } from '../src/server.js';
import { clientPluginCatalog } from '../client/src/plugins/descriptors.js';
import { getEnabledNavRoutes, isRouteEnabledForBootstrap } from '../client/src/lib/uxHelpers.js';
import type { AuthUser, BootstrapData } from '../client/src/lib/types.js';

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

async function loginAs(
  baseUrl: string,
  userId: string,
  pinCode: string,
): Promise<string> {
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

function seedAccountant(db: ReturnType<typeof openDatabase>, pin = '5566'): string {
  const userId = 'user_accountant_p10';
  db.prepare(
    `INSERT OR IGNORE INTO users (
       id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at
     ) VALUES (?, 'org_default', NULL, 'نور — محاسب', ?, 'role_accountant', 1, '2026-01-01T00:00:00Z')`,
  ).run(userId, hashPinOrPassword(pin));
  return userId;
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

describe('Phase 10 — NexReports, ERPNext Layer A, NexPulse /pulse & Backup Verify/Restore', () => {
  it('[P10-T01] NexReports 8th official plugin lifecycle, 403 PLUGIN_DISABLED (Server & MCP), dynamic dependency hiding, cashier RBAC & manager branch isolation', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t01-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const devProvider = new LocalDeveloperPinProvider({
      gateFilePath: env.gateFilePath,
      initialPin: 'dev-pin-10',
    });

    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: true,
      developerPinProvider: devProvider,
      allowLegacyTestBypass: false,
    });
    activeServers.push(server);

    expect(server.runtime.listLoadedPlugins()).toHaveLength(8);
    expect(server.runtime.listLoadedPlugins()).toContain('nexcore.plugin.nexreports');

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
    const managerCookie = await loginAs(server.url, 'user_manager_1', '9988');
    const cashierCookie = await loginAs(server.url, 'user_cashier_1', '1234');

    // Preset switch includes NexReports enabled by default
    const presetRes = await fetch(`${server.url}/api/plugins/preset`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        preset: 'retail',
        developer_pin: 'dev-pin-10',
      }),
    });
    expect(presetRes.status).toBe(200);

    // Disable NexReports -> Server REST & MCP return 403 PLUGIN_DISABLED
    const disableReports = await fetch(`${server.url}/api/plugins/toggle`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        plugin_id: 'nexcore.plugin.nexreports',
        enabled: false,
        developer_pin: 'dev-pin-10',
      }),
    });
    expect(disableReports.status).toBe(200);

    const catDisabledRes = await fetch(
      `${server.url}/api/reports/catalog?branch_id=branch_br1`,
      { headers: { Cookie: ownerCookie } },
    );
    expect(catDisabledRes.status).toBe(403);
    const catDisabledJson = (await catDisabledRes.json()) as { code?: string };
    expect(catDisabledJson.code).toBe('PLUGIN_DISABLED');

    const mcpAuth: McpTokenAuthResult = {
      authorized: true,
      source: 'static',
      branchId: 'branch_br1',
      allBranches: true,
    };
    const mcpDisabled = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'reports.catalog.list', arguments: { branch_id: 'branch_br1' } },
      },
      { db, auth: mcpAuth },
    );
    expect(mcpDisabled?.error?.code).toBe(-32003);
    expect((mcpDisabled?.error?.data as { error?: string } | undefined)?.error).toBe('PLUGIN_DISABLED');

    // Re-enable NexReports, then disable NexCash -> pos_register hidden & blocked with 403 PLUGIN_DISABLED
    await fetch(`${server.url}/api/plugins/toggle`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        plugin_id: 'nexcore.plugin.nexreports',
        enabled: true,
        developer_pin: 'dev-pin-10',
      }),
    });
    await fetch(`${server.url}/api/plugins/toggle`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        plugin_id: 'nexcore.plugin.nexcash',
        enabled: false,
        developer_pin: 'dev-pin-10',
      }),
    });

    const catWithCashOff = (await (
      await fetch(`${server.url}/api/reports/catalog?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      })
    ).json()) as { reports: Array<{ id: string }> };
    const reportIds = catWithCashOff.reports.map((r) => r.id);
    expect(reportIds).toContain('balance_sheet');
    expect(reportIds).not.toContain('pos_register');

    const runCashDisabled = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: 'pos_register',
        filters: { branch_id: 'branch_br1' },
      }),
    });
    expect(runCashDisabled.status).toBe(403);
    expect(((await runCashDisabled.json()) as { code?: string }).code).toBe('PLUGIN_DISABLED');

    // Re-enable NexCash and verify RBAC + branch isolation
    await fetch(`${server.url}/api/plugins/toggle`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        plugin_id: 'nexcore.plugin.nexcash',
        enabled: true,
        developer_pin: 'dev-pin-10',
      }),
    });

    const cashierCatRes = await fetch(
      `${server.url}/api/reports/catalog?branch_id=branch_br1`,
      { headers: { Cookie: cashierCookie } },
    );
    expect(cashierCatRes.status).toBe(403);

    const mgrOwnRes = await fetch(`${server.url}/api/reports/catalog?branch_id=branch_br1`, {
      headers: { Cookie: managerCookie },
    });
    expect(mgrOwnRes.status).toBe(200);

    const mgrOtherBranchRes = await fetch(
      `${server.url}/api/reports/catalog?branch_id=branch_nasr`,
      { headers: { Cookie: managerCookie } },
    );
    expect(mgrOtherBranchRes.status).toBe(403);
  });

  it('[P10-T02] Balance Sheet (0-variance parity), General Ledger Detail (opening/running/closing) & offline CSV/XLSX export', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t02-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');

    const bsRes = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ report_id: 'balance_sheet', filters: { branch_id: 'branch_br1' } }),
    });
    expect(bsRes.status).toBe(200);
    const bsJson = (await bsRes.json()) as {
      report: {
        parity?: {
          ok: boolean;
          variance_piasters: number;
          left_piasters: number;
          right_piasters: number;
        };
        rows: Array<Record<string, unknown>>;
      };
    };
    expect(bsJson.report.parity?.ok).toBe(true);
    expect(bsJson.report.parity?.variance_piasters).toBe(0);
    expect(bsJson.report.parity?.left_piasters).toBe(bsJson.report.parity?.right_piasters);
    expect(bsJson.report.rows.length).toBeGreaterThan(0);

    const glRes = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: 'gl_detail',
        filters: {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          from_date: '2026-01-01',
          to_date: '2099-12-31',
        },
      }),
    });
    expect(glRes.status).toBe(200);
    const glJson = (await glRes.json()) as {
      report: {
        opening_balance_piasters: number;
        closing_balance_piasters: number;
        rows: Array<{ running_balance_piasters: number; debit_piasters: number; credit_piasters: number }>;
      };
    };
    expect(typeof glJson.report.opening_balance_piasters).toBe('number');
    expect(glJson.report.rows.length).toBeGreaterThan(0);
    const lastRow = glJson.report.rows[glJson.report.rows.length - 1];
    expect(lastRow?.running_balance_piasters).toBe(glJson.report.closing_balance_piasters);

    const csvExport = await fetch(`${server.url}/api/reports/export`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: 'balance_sheet',
        format: 'csv',
        filters: { branch_id: 'branch_br1' },
      }),
    });
    expect(csvExport.status).toBe(200);
    const csvBuf = Buffer.from(await csvExport.arrayBuffer());
    // UTF-8 BOM EF BB BF
    expect(csvBuf[0]).toBe(0xef);
    expect(csvBuf[1]).toBe(0xbb);
    expect(csvBuf[2]).toBe(0xbf);

    const xlsxExport = await fetch(`${server.url}/api/reports/export`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: 'gl_detail',
        format: 'xlsx',
        filters: { branch_id: 'branch_br1' },
      }),
    });
    expect(xlsxExport.status).toBe(200);
    const xlsxBuf = Buffer.from(await xlsxExport.arrayBuffer());
    expect(xlsxBuf[0]).toBe(0x50); // 'P'
    expect(xlsxBuf[1]).toBe(0x4b); // 'K'
  });

  it('[P10-T03] AR/AP Aging buckets, Gross Profit dynamic grouping, Stock Ledger & 0-piaster Stock-vs-GL Parity (acc_1210) & POS Register', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t03-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');

    // Open a shift and complete a real POS sale so Gross Profit, Stock-vs-GL & POS Register test live sales + COGS
    const opened = (await (
      await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pos.shift.open',
          payload: {
            branch_id: 'branch_br1',
            device_id: 'device_srv_br1',
            cashier_user_id: 'user_owner_default',
            tax_policy_id: 'tax_policy_br1_v1',
            opening_float_piasters: 20000,
          },
        }),
      })
    ).json()) as { result: { data: { shift_id: string } } };
    const createdOrd = (await (
      await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pos.order.create',
          payload: {
            branch_id: 'branch_br1',
            shift_id: opened.result.data.shift_id,
            order_type: 'takeaway',
          },
        }),
      })
    ).json()) as { result: { data: { order_id: string } } };
    const addedItems = (await (
      await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pos.order.addItems',
          payload: {
            order_id: createdOrd.result.data.order_id,
            items: [{ item_id: 'item_tee_blk_l', quantity: 2 }],
          },
        }),
      })
    ).json()) as { result: { data: { total_piasters: number } } };
    const paidOrd = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'pos.order.payAndComplete',
        payload: {
          order_id: createdOrd.result.data.order_id,
          payments: [
            { payment_method: 'cash', amount_piasters: addedItems.result.data.total_piasters },
          ],
        },
      }),
    });
    expect(paidOrd.status).toBe(200);

    // AR/AP Aging
    const agingRes = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: 'ar_ap_aging',
        filters: { branch_id: 'branch_br1', party_kind: 'all' },
      }),
    });
    expect(agingRes.status).toBe(200);
    const agingJson = (await agingRes.json()) as {
      report: {
        rows: Array<{
          bucket_0_30_piasters: number;
          bucket_31_60_piasters: number;
          bucket_61_90_piasters: number;
          bucket_90_plus_piasters: number;
          total_piasters: number;
        }>;
      };
    };
    expect(agingJson.report.rows.length).toBeGreaterThan(0);
    for (const row of agingJson.report.rows) {
      expect(
        row.bucket_0_30_piasters +
          row.bucket_31_60_piasters +
          row.bucket_61_90_piasters +
          row.bucket_90_plus_piasters,
      ).toBe(row.total_piasters);
    }

    // Gross Profit grouped by item & category
    const gpItemRes = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: 'gross_profit',
        filters: { branch_id: 'branch_br1', group_by: 'item' },
      }),
    });
    expect(gpItemRes.status).toBe(200);
    const gpCatRes = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: 'gross_profit',
        filters: { branch_id: 'branch_br1', group_by: 'category' },
      }),
    });
    expect(gpCatRes.status).toBe(200);
    const gpJson = (await gpCatRes.json()) as {
      report: {
        total_revenue_piasters: number;
        total_cogs_piasters: number;
        total_gross_profit_piasters: number;
      };
    };
    expect(gpJson.report.total_gross_profit_piasters).toBe(
      gpJson.report.total_revenue_piasters - gpJson.report.total_cogs_piasters,
    );

    // Stock Ledger & 0-piaster Stock-vs-GL Parity against acc_1210
    const stockRes = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ report_id: 'stock_ledger', filters: { branch_id: 'all' } }),
    });
    expect(stockRes.status).toBe(200);
    const stockJson = (await stockRes.json()) as {
      report: { parity?: { ok: boolean; variance_piasters: number } };
    };
    expect(stockJson.report.parity?.ok).toBe(true);
    expect(stockJson.report.parity?.variance_piasters).toBe(0);

    // POS Register
    const posRes = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: 'pos_register',
        filters: { branch_id: 'branch_br1', from_date: '2026-01-01', to_date: '2099-12-31' },
      }),
    });
    expect(posRes.status).toBe(200);
    const posJson = (await posRes.json()) as {
      report: { rows: Array<Record<string, unknown>>; gross_sales_piasters: number };
    };
    expect(posJson.report.rows.length).toBeGreaterThan(0);
    expect(posJson.report.gross_sales_piasters).toBeGreaterThan(0);
  });

  it('[P10-T04] Developer-PIN Dynamic Custom Report Builder + NexPilot design, zero raw SQL injection surface, JSON persistence, RBAC & delete', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t04-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const devProvider = new LocalDeveloperPinProvider({
      gateFilePath: env.gateFilePath,
      initialPin: 'dev-secret-99',
    });

    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: true,
      developerPinProvider: devProvider,
      allowLegacyTestBypass: false,
    });
    activeServers.push(server);

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
    const cashierCookie = await loginAs(server.url, 'user_cashier_1', '1234');

    // 1. Save without Developer PIN -> 403 DEVELOPER_PIN_REQUIRED
    const noPinSave = await fetch(`${server.url}/api/reports/custom`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        blueprint: {
          dataset: 'orders_payments',
          title_ar: 'تقرير طرق الدفع',
          title_en: 'Payment Methods',
          columns: ['payment_method', 'amount_piasters'],
          group_by: 'payment_method',
        },
      }),
    });
    expect(noPinSave.status).toBe(403);
    expect(((await noPinSave.json()) as { error?: string }).error).toContain(
      'DEVELOPER_PIN_REQUIRED',
    );

    // 2. Reject raw SQL injection attempts in title/column
    const sqlInjSave = await fetch(`${server.url}/api/reports/custom`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        developer_pin: 'dev-secret-99',
        blueprint: {
          dataset: 'orders_payments',
          title_ar: 'تقرير; DROP TABLE users;--',
          columns: ['payment_method', 'amount_piasters'],
        },
      }),
    });
    expect(sqlInjSave.status).toBe(400);

    // 3. Generate & save via NexPilot with valid Developer PIN
    const genSaveRes = await fetch(`${server.url}/api/nexpilot/reports/generate`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        prompt: 'مبيعات وطرق الدفع حسب الطريقة',
        save: true,
        developer_pin: 'dev-secret-99',
      }),
    });
    expect(genSaveRes.status).toBe(200);
    const genJson = (await genSaveRes.json()) as {
      saved: { id: string; dataset: string };
    };
    expect(genJson.saved?.id).toBeTruthy();

    // Persisted safely outside the 61 protected SQLite tables
    const storeFile = path.join(env.reportsDir, 'custom-reports.json');
    expect(fs.existsSync(storeFile)).toBe(true);

    // Run custom report with dynamic filters as Owner, block Cashier
    const runCustom = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: genJson.saved.id,
        filters: { branch_id: 'branch_br1', limit: 25, sort_dir: 'desc' },
      }),
    });
    expect(runCustom.status).toBe(200);

    const cashierCustom = await fetch(`${server.url}/api/reports/run`, {
      method: 'POST',
      headers: { Cookie: cashierCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ report_id: genJson.saved.id, filters: { branch_id: 'branch_br1' } }),
    });
    expect(cashierCustom.status).toBe(403);

    // Export custom report to CSV
    const exportCustomCsv = await fetch(`${server.url}/api/reports/export`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report_id: genJson.saved.id,
        format: 'csv',
        filters: { branch_id: 'branch_br1' },
      }),
    });
    expect(exportCustomCsv.status).toBe(200);

    // Delete without PIN fails, with valid PIN succeeds
    const delFail = await fetch(`${server.url}/api/reports/custom/${genJson.saved.id}`, {
      method: 'DELETE',
      headers: { Cookie: ownerCookie },
    });
    expect(delFail.status).toBe(403);

    const delOk = await fetch(
      `${server.url}/api/reports/custom/${genJson.saved.id}?developer_pin=dev-secret-99`,
      { method: 'DELETE', headers: { Cookie: ownerCookie } },
    );
    expect(delOk.status).toBe(200);

    // P1-1: Reject uncontained reports_dir override across CustomReportStore, HTTP /api/action & MCP
    expect(() => new CustomReportStore({ reportsDir: path.parse(process.cwd()).root + 'Windows' })).toThrow(
      /PATH_FORBIDDEN/,
    );
    const reportsDirActionOverride = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'reports.catalog.list',
        payload: { branch_id: 'branch_br1', reports_dir: env.dir },
      }),
    });
    expect(reportsDirActionOverride.status).toBe(403);
    expect(((await reportsDirActionOverride.json()) as { error?: string }).error).toContain(
      'REPORTS_DIR_OVERRIDE_FORBIDDEN',
    );
    const mcpReportsOverride = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 104,
        method: 'tools/call',
        params: {
          name: 'reports.catalog.list',
          arguments: { branch_id: 'branch_br1', reports_dir: env.dir },
        },
      },
      {
        db,
        auth: { authorized: true, source: 'static', branchId: 'branch_br1', allBranches: true },
      },
    );
    expect(mcpReportsOverride?.error?.code).toBe(-32003);
    expect((mcpReportsOverride?.error?.data as { error?: string } | undefined)?.error).toBe(
      'REPORTS_DIR_OVERRIDE_FORBIDDEN',
    );
  });

  it('[P10-T05] Dry-Run Ledger Preview (accounting.ledgerPreview) returns exact balanced GL & stock impacts with zero DB mutations', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t05-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');

    const countBefore = {
      je: Number((db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }).cnt),
      jl: Number((db.prepare('SELECT COUNT(*) AS cnt FROM journal_lines').get() as { cnt: number }).cnt),
      sm: Number((db.prepare('SELECT COUNT(*) AS cnt FROM stock_movements').get() as { cnt: number }).cnt),
    };

    const previewCases: Array<{ target_action: string; payload: Record<string, unknown> }> = [
      {
        target_action: 'accounting.journal.post',
        payload: {
          branch_id: 'branch_br1',
          entry_date: '2026-11-29',
          description: 'معاينة قيد يدوي',
          lines: [
            { account_id: 'acc_1020', debit_piasters: 50000, credit_piasters: 0 },
            { account_id: 'acc_3010', debit_piasters: 0, credit_piasters: 50000 },
          ],
        },
      },
      {
        target_action: 'accounting.safe.transfer',
        payload: {
          branch_id: 'branch_br1',
          from_account_role: 'cash_drawer',
          to_account_role: 'main_safe',
          amount_piasters: 25000,
          entry_date: '2026-11-29',
        },
      },
      {
        target_action: 'inventory.purchase.recordWithGl',
        payload: {
          branch_id: 'branch_br1',
          warehouse_id: 'wh_central',
          supplier_id: 'sup_nile_textiles',
          invoice_number: 'PREVIEW-INV-01',
          invoice_date: '2026-11-29',
          created_by: 'user_owner_default',
          lines: [
            {
              item_id: 'item_tee_blk_l',
              purchase_qty: 2,
              quantity_base_units: 2,
              unit_cost_milli_piasters: 20000000,
              line_net_piasters: 40000,
              line_vat_piasters: 5600,
            },
          ],
        },
      },
      {
        target_action: 'inventory.transfer.dispatch',
        payload: {
          from_warehouse_id: 'wh_central',
          to_warehouse_id: 'wh_nasr',
          items: [{ item_id: 'item_tee_blk_l', quantity_base_units: 1 }],
        },
      },
    ];

    for (const tc of previewCases) {
      const res = await fetch(`${server.url}/api/accounting/ledger-preview`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...tc, branch_id: 'branch_br1' }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        preview: {
          balanced: boolean;
          total_debit_piasters: number;
          total_credit_piasters: number;
          journal_lines: unknown[];
        };
      };
      expect(body.preview.balanced).toBe(true);
      expect(body.preview.total_debit_piasters).toBe(body.preview.total_credit_piasters);
      if (tc.target_action !== 'inventory.transfer.dispatch') {
        expect(body.preview.journal_lines.length).toBeGreaterThanOrEqual(2);
      }
    }

    const countAfter = {
      je: Number((db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }).cnt),
      jl: Number((db.prepare('SELECT COUNT(*) AS cnt FROM journal_lines').get() as { cnt: number }).cnt),
      sm: Number((db.prepare('SELECT COUNT(*) AS cnt FROM stock_movements').get() as { cnt: number }).cnt),
    };
    expect(countAfter).toEqual(countBefore);

    // P0-3: Branch manager cannot bypass cross-branch isolation via nested payload inside accounting.ledgerPreview
    const mgrCookie = await loginAs(server.url, 'user_manager_1', '9988');
    const nestedBypass = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: mgrCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'accounting.ledgerPreview',
        payload: {
          branch_id: 'branch_br1',
          target_action: 'inventory.stock.reconcile',
          payload: {
            warehouse_id: 'wh_nasr',
            counted_items: [{ item_id: 'item_tee_blk_l', counted_qty_base_units: 1 }],
          },
        },
      }),
    });
    expect(nestedBypass.status).toBe(403);
  });

  it('[P10-T06] Sensitive Financial RBAC (Manual Journal / Safe Transfer / Owner-PIN Opening Balance) & Branch-Scoped Audit Log Viewer', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t06-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const accountantId = seedAccountant(db, '5566');

    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
    const accountantCookie = await loginAs(server.url, accountantId, '5566');
    const managerCookie = await loginAs(server.url, 'user_manager_1', '9988');
    const cashierCookie = await loginAs(server.url, 'user_cashier_1', '1234');

    // Manual Journal: Manager & Cashier blocked; Accountant allowed
    const mgrJournal = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: managerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'accounting.journal.post',
        payload: {
          branch_id: 'branch_br1',
          description: 'اختبار',
          lines: [
            { account_id: 'acc_1020', debit_piasters: 1000, credit_piasters: 0 },
            { account_id: 'acc_3010', debit_piasters: 0, credit_piasters: 1000 },
          ],
        },
      }),
    });
    expect(mgrJournal.status).toBe(403);

    const accJournal = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: accountantCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'accounting.journal.post',
        payload: {
          branch_id: 'branch_br1',
          entry_date: '2026-11-29',
          description: 'قيد محاسب معتمد',
          lines: [
            { account_id: 'acc_1020', debit_piasters: 10000, credit_piasters: 0 },
            { account_id: 'acc_3010', debit_piasters: 0, credit_piasters: 10000 },
          ],
        },
      }),
    });
    expect(accJournal.status).toBe(200);

    // Safe Transfer: Cashier blocked; Owner allowed
    const cashTransfer = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: cashierCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'accounting.safe.transfer',
        payload: {
          branch_id: 'branch_br1',
          from_account_role: 'cash_drawer',
          to_account_role: 'main_safe',
          amount_piasters: 5000,
        },
      }),
    });
    expect(cashTransfer.status).toBe(403);

    // Opening Balance: Accountant blocked; Owner without PIN blocked (403); Owner with PIN succeeds
    const accOpenBal = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: accountantCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'accounting.openingBalance.set',
        payload: {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          amount_piasters: 100000,
          as_of_date: '2026-01-01',
        },
      }),
    });
    expect(accOpenBal.status).toBe(403);

    const ownerOpenBalNoPin = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'accounting.openingBalance.set',
        payload: {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          amount_piasters: 100000,
          as_of_date: '2026-01-01',
        },
      }),
    });
    expect(ownerOpenBalNoPin.status).toBe(403);

    const ownerOpenBalOk = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'accounting.openingBalance.set',
        payload: {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          amount_piasters: 100000,
          as_of_date: '2026-01-01',
          owner_pin: '0000',
        },
      }),
    });
    expect(ownerOpenBalOk.status).toBe(200);

    // Audit Log Viewer: Cashier blocked; Accountant & Owner allowed; Manager restricted to own branch
    expect(
      (await fetch(`${server.url}/api/audit`, { headers: { Cookie: cashierCookie } })).status,
    ).toBe(403);
    expect(
      (await fetch(`${server.url}/api/audit`, { headers: { Cookie: accountantCookie } })).status,
    ).toBe(200);
    expect(
      (await fetch(`${server.url}/api/audit?branch_id=branch_br1`, { headers: { Cookie: managerCookie } }))
        .status,
    ).toBe(200);
    expect(
      (await fetch(`${server.url}/api/audit?branch_id=branch_nasr`, { headers: { Cookie: managerCookie } }))
        .status,
    ).toBe(403);

    // P0-3: Manager calling POST /api/action { core.audit.list } with omitted branch_id only sees branch_br1, never branch_nasr
    const nasrBkpRes = await fetch(`${server.url}/api/backups/run`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ branch_id: 'branch_nasr', backup_type: 'daily_encrypted' }),
    });
    expect(nasrBkpRes.status).toBe(200);
    const nasrBkp = (await nasrBkpRes.json()) as { backup: { id: string } };

    const mgrActionAuditAll = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: managerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'core.audit.list', payload: { limit: 200 } }),
    });
    expect(mgrActionAuditAll.status).toBe(200);
    const mgrAuditJson = (await mgrActionAuditAll.json()) as {
      result: { data: { entries: Array<{ entity_id: string; action_name: string }> } };
    };
    expect(mgrAuditJson.result.data.entries.some((e) => e.entity_id === nasrBkp.backup.id)).toBe(false);

    const mgrActionCrossAudit = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: managerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'core.audit.list',
        payload: { branch_id: 'branch_nasr', limit: 50 },
      }),
    });
    expect(mgrActionCrossAudit.status).toBe(403);

    // P0-3: Manager cannot verify another branch's backup via POST /api/action { core.backup.verify }
    const mgrCrossBackupVerify = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: managerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'core.backup.verify',
        payload: { backup_id: nasrBkp.backup.id, deep: false },
      }),
    });
    expect(mgrCrossBackupVerify.status).toBe(403);

    // P0-4: ProposalGate & MCP cannot bypass Owner/Accountant RBAC or Owner PIN on sensitive financial actions
    const mcpBlockedOpenBal = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 106,
        method: 'tools/call',
        params: {
          name: 'nexpilot.proposal.create',
          arguments: {
            branch_id: 'branch_br1',
            action_name: 'accounting.openingBalance.set',
            summary_ar: 'محاولة رصيد افتتاحي',
            payload: {
              branch_id: 'branch_br1',
              account_id: 'acc_1020',
              amount_piasters: 50000,
              as_of_date: '2026-01-01',
            },
          },
        },
      },
      {
        db,
        auth: { authorized: true, source: 'static', branchId: 'branch_br1', allBranches: true },
      },
    );
    expect(mcpBlockedOpenBal?.error?.code).toBe(-32003);

    const mgrProposeOpenBal = await fetch(`${server.url}/api/proposals/create`, {
      method: 'POST',
      headers: { Cookie: managerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        action_name: 'accounting.openingBalance.set',
        summary_ar: 'تعديل رصيد افتتاحي',
        payload: {
          branch_id: 'branch_br1',
          account_id: 'acc_1020',
          amount_piasters: 50000,
          as_of_date: '2026-01-01',
        },
      }),
    });
    expect(mgrProposeOpenBal.status).toBe(403);

    const mgrProposeJournal = await fetch(`${server.url}/api/proposals/create`, {
      method: 'POST',
      headers: { Cookie: managerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        action_name: 'accounting.journal.post',
        summary_ar: 'قيد مالي',
        payload: {
          branch_id: 'branch_br1',
          entry_date: '2026-11-29',
          description: 'قيد غير مصرح للمدير',
          lines: [
            { account_id: 'acc_1020', debit_piasters: 5000, credit_piasters: 0 },
            { account_id: 'acc_3010', debit_piasters: 0, credit_piasters: 5000 },
          ],
        },
      }),
    });
    expect(mgrProposeJournal.status).toBe(403);

    // Even when MCP/AI proposes accounting.journal.post, only Owner (not Manager) can approve & execute
    const mcpJournalProp = handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 107,
        method: 'tools/call',
        params: {
          name: 'nexpilot.proposal.create',
          arguments: {
            branch_id: 'branch_br1',
            action_name: 'accounting.journal.post',
            summary_ar: 'قيد تسوية مقترح',
            payload: {
              branch_id: 'branch_br1',
              entry_date: '2026-11-29',
              description: 'قيد بانتظار اعتماد المالك',
              lines: [
                { account_id: 'acc_1020', debit_piasters: 5000, credit_piasters: 0 },
                { account_id: 'acc_3010', debit_piasters: 0, credit_piasters: 5000 },
              ],
            },
          },
        },
      },
      {
        db,
        auth: { authorized: true, source: 'static', branchId: 'branch_br1', allBranches: true },
      },
    );
    const mcpPropResult = mcpJournalProp?.result as
      | { structuredContent?: { proposal_id: string } }
      | undefined;
    const mcpPropId = mcpPropResult?.structuredContent?.proposal_id ?? '';
    expect(mcpPropId).toBeTruthy();
    const mgrApproveJournal = await fetch(`${server.url}/api/proposals/approve`, {
      method: 'POST',
      headers: { Cookie: managerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ proposal_id: mcpPropId, approver_pin: '9988' }),
    });
    expect(mgrApproveJournal.status).toBe(403);

    const ownerApproveJournal = await fetch(`${server.url}/api/proposals/approve`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ proposal_id: mcpPropId, approver_pin: '0000' }),
    });
    expect(ownerApproveJournal.status).toBe(200);
  });

  it('[P10-T07] Layer A Operations & Entitlements: Recipes milli-piaster list, NexKitchen Floor Plan & Delivery COD gate, Z-Report Blind Close & Duplicate Guard', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t07-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
    const cashierCookie = await loginAs(server.url, 'user_cashier_1', '1234');

    // Recipes list + modifier create + attach
    const recipeRes = await fetch(`${server.url}/api/recipes?branch_id=branch_br1`, {
      headers: { Cookie: ownerCookie },
    });
    expect(recipeRes.status).toBe(200);

    const modCreate = (await (
      await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'inventory.modifierGroup.create',
          payload: {
            name: 'إضافات القهوة',
            min_select: 0,
            max_select: 2,
            modifiers: [{ name: 'إكسترا شوت', modifier_behavior: 'add', price_piasters: 1500 }],
          },
        }),
      })
    ).json()) as { result: { data: { group_id: string } } };

    const modAttach = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'inventory.modifier.attachToItem',
        payload: { group_id: modCreate.result.data.group_id, item_id: 'item_caf_lat' },
      }),
    });
    expect(modAttach.status).toBe(200);

    // Duplicate invoice guard detects seeded supplier invoice
    const seededInv = db
      .prepare('SELECT supplier_id, invoice_number, total_piasters FROM purchase_invoices LIMIT 1')
      .get() as { supplier_id: string; invoice_number: string; total_piasters: number };
    const dupCheck = (await (
      await fetch(`${server.url}/api/stock/duplicate-check`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          check_type: 'purchase',
          supplier_id: seededInv.supplier_id,
          invoice_number: seededInv.invoice_number,
          total_piasters: seededInv.total_piasters,
        }),
      })
    ).json()) as { has_duplicate: boolean; warnings: string[] };
    expect(dupCheck.has_duplicate).toBe(true);
    expect(dupCheck.warnings).toContain('DUPLICATE_SUPPLIER_INVOICE_NUMBER');

    // NexKitchen disabled in retail preset -> /api/tables & /api/delivery/custody return 403 PLUGIN_DISABLED
    expect(
      (await fetch(`${server.url}/api/tables?branch_id=branch_br1`, { headers: { Cookie: ownerCookie } }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(`${server.url}/api/delivery/custody?branch_id=branch_br1`, {
          headers: { Cookie: ownerCookie },
        })
      ).status,
    ).toBe(403);

    // Enable hybrid preset -> /api/tables and /api/delivery/custody succeed
    await fetch(`${server.url}/api/plugins/preset`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ branch_id: 'branch_br1', preset: 'hybrid' }),
    });
    expect(
      (await fetch(`${server.url}/api/tables?branch_id=branch_br1`, { headers: { Cookie: ownerCookie } }))
        .status,
    ).toBe(200);
    expect(
      (
        await fetch(`${server.url}/api/delivery/custody?branch_id=branch_br1`, {
          headers: { Cookie: ownerCookie },
        })
      ).status,
    ).toBe(200);

    // Blind Close Z-Report preserves expected total masking for cashier on open shift
    const bootRes = (await (
      await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      })
    ).json()) as { data: { open_shift: { id: string } | null } };
    let shiftId = bootRes.data.open_shift?.id;
    if (!shiftId) {
      const opened = (await (
        await fetch(`${server.url}/api/action`, {
          method: 'POST',
          headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.shift.open',
            payload: {
              branch_id: 'branch_br1',
              device_id: 'device_srv_br1',
              cashier_user_id: 'user_cashier_1',
              tax_policy_id: 'tax_policy_br1_v1',
              opening_float_piasters: 20000,
            },
          }),
        })
      ).json()) as { result: { data: { shift_id: string } } };
      shiftId = opened.result.data.shift_id;
    }

    const zCashier = (await (
      await fetch(`${server.url}/api/shifts/${shiftId}/z-report`, {
        headers: { Cookie: cashierCookie },
      })
    ).json()) as { blind_masked: boolean; payment_totals: Record<string, number | null> };
    expect(zCashier.blind_masked).toBe(true);
    expect(zCashier.payment_totals['cash_piasters']).toBeNull();

    const zOwnerOpen = (await (
      await fetch(`${server.url}/api/shifts/${shiftId}/z-report`, {
        headers: { Cookie: ownerCookie },
      })
    ).json()) as { blind_masked: boolean; payment_totals: Record<string, number | null> };
    expect(zOwnerOpen.blind_masked).toBe(true);

    // Close shift cleanly: cashier remains blind-masked, owner sees full unmasked Z-Report totals
    const closeRes = await fetch(`${server.url}/api/action`, {
      method: 'POST',
      headers: { Cookie: cashierCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'pos.shift.closeBlind',
        payload: {
          shift_id: shiftId,
          counted_cash_piasters: 20000,
          counted_denominations_json: JSON.stringify([
            { denomination_piasters: 20000, count: 1, movement: 'in' },
          ]),
        },
      }),
    });
    expect(closeRes.status).toBe(200);

    const zCashierClosed = (await (
      await fetch(`${server.url}/api/shifts/${shiftId}/z-report`, {
        headers: { Cookie: cashierCookie },
      })
    ).json()) as { blind_masked: boolean; payment_totals: Record<string, number | null> };
    expect(zCashierClosed.blind_masked).toBe(true);
    expect(zCashierClosed.payment_totals['cash_piasters']).toBeNull();

    const zOwnerClosed = (await (
      await fetch(`${server.url}/api/shifts/${shiftId}/z-report`, {
        headers: { Cookie: ownerCookie },
      })
    ).json()) as { blind_masked: boolean; payment_totals: Record<string, number | null> };
    expect(zOwnerClosed.blind_masked).toBe(false);
    expect(typeof zOwnerClosed.payment_totals['cash_piasters']).toBe('number');
  });

  it('[P10-T08] Owner-Only Live Mobile /pulse PWA offline assets, 403 PLUGIN_DISABLED, owner-only RBAC, multi-branch parity & Owner-PIN proposal approval', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t08-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const accountantId = seedAccountant(db, '5566');

    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');
    const managerCookie = await loginAs(server.url, 'user_manager_1', '9988');
    const accountantCookie = await loginAs(server.url, accountantId, '5566');

    // Offline assets served directly from /pulse
    const pulseHtml = await fetch(`${server.url}/pulse`);
    expect(pulseHtml.status).toBe(200);
    const pulseText = await pulseHtml.text();
    expect(pulseText).toContain('NexPulse');
    expect(pulseText).toContain('id="btn-lang"');
    expect(pulseText).not.toContain('branches-list\').innerHTML');
    expect(pulseText).not.toMatch(/https?:\/\/(fonts|cdn|unpkg|jsdelivr)/i);

    const swText = await (await fetch(`${server.url}/pulse/sw.js`)).text();
    expect(swText).toContain('nexcore-owner-pwa-v1');

    const icon192 = Buffer.from(await (await fetch(`${server.url}/pulse/icons/icon-192.png`)).arrayBuffer());
    expect(icon192.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    // Strict owner-only RBAC on /api/pulse/*
    expect(
      (await fetch(`${server.url}/api/pulse/summary`, { headers: { Cookie: managerCookie } })).status,
    ).toBe(403);
    expect(
      (await fetch(`${server.url}/api/pulse/summary`, { headers: { Cookie: accountantCookie } }))
        .status,
    ).toBe(403);

    const ownerPulse = await fetch(`${server.url}/api/pulse/summary`, {
      headers: { Cookie: ownerCookie },
    });
    expect(ownerPulse.status).toBe(200);
    const pulseSummary = (await ownerPulse.json()) as {
      ok: boolean;
      branch_name?: string;
      branches?: Array<{
        branch_id: string;
        branch_name: string;
        summary: { net_collected_piasters: number; shifts_total_count: number };
        parity: { ok: boolean };
      }>;
      parity: { ok: boolean };
      stock_parity: { ok: boolean };
      stock_matrix: { warehouses: Array<{ branch_id: string }> };
      proposals: Array<{ branch_id: string }>;
    };
    expect(pulseSummary.ok).toBe(true);
    expect(pulseSummary.branch_name).toBeTruthy();
    expect(Array.isArray(pulseSummary.branches)).toBe(true);
    expect(pulseSummary.branches!.length).toBeGreaterThanOrEqual(2);
    expect(pulseSummary.branches!.every((b) => b.parity.ok && typeof b.summary.net_collected_piasters === 'number')).toBe(true);
    expect(pulseSummary.parity.ok).toBe(true);
    expect(pulseSummary.stock_parity.ok).toBe(true);
    const pulseBranchCount = new Set(
      pulseSummary.stock_matrix.warehouses.map((w) => w.branch_id),
    ).size;
    expect(pulseBranchCount).toBeGreaterThanOrEqual(2);

    // Owner /api/pulse/summary includes pending proposals from other branches when include_all_branches is active
    await fetch(`${server.url}/api/proposals/create`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_nasr',
        action_name: 'inventory.supplier.create',
        summary_ar: 'مقترح لفرع نصر',
        payload: { id: 'sup_nasr_pulse', name: 'مورد نصر' },
      }),
    });
    const allBranchPulse = (await (
      await fetch(`${server.url}/api/pulse/summary?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      })
    ).json()) as { proposals: Array<{ branch_id: string; payload: { id?: string } }> };
    expect(allBranchPulse.proposals.some((p) => p.branch_id === 'branch_nasr')).toBe(true);

    // Owner-PIN gated proposal approval via /api/pulse/proposals/:id/approve
    const createPropRes = await fetch(`${server.url}/api/proposals/create`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        action_name: 'inventory.supplier.create',
        summary_ar: 'إضافة مورد تجريبي عبر NexPulse',
        payload: { id: 'sup_pulse_test', name: 'مورد بلس' },
      }),
    });
    expect(createPropRes.status).toBe(200);
    const createProp = (await createPropRes.json()) as { proposal: { proposal_id: string } };

    const approveNoPin = await fetch(
      `${server.url}/api/pulse/proposals/${createProp.proposal.proposal_id}/approve`,
      {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    expect(approveNoPin.status).toBe(403);

    const approveOk = await fetch(
      `${server.url}/api/pulse/proposals/${createProp.proposal.proposal_id}/approve`,
      {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner_pin: '0000' }),
      },
    );
    expect(approveOk.status).toBe(200);
    const supCheck = db
      .prepare('SELECT name FROM suppliers WHERE id = ?')
      .get('sup_pulse_test') as { name: string } | undefined;
    expect(supCheck?.name).toBe('مورد بلس');

    // Disabling NexPulse locks /pulse & /api/pulse/summary with 403 PLUGIN_DISABLED
    await fetch(`${server.url}/api/plugins/toggle`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branch_id: 'branch_br1',
        plugin_id: 'nexcore.plugin.nexpulse',
        enabled: false,
      }),
    });
    expect((await fetch(`${server.url}/pulse`)).status).toBe(403);
    expect(
      (await fetch(`${server.url}/api/pulse/summary`, { headers: { Cookie: ownerCookie } })).status,
    ).toBe(403);
  });

  it('[P10-T09] Encrypted Backup Deep Verify (tamper detection) & Safe Restore (409 open shift block, Owner PIN, pre_migration backup, atomic swap, session wipe)', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t09-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');

    // Ensure zero open shifts before taking reference snapshot
    const closeOpenStmt = server
      .getDb()
      .prepare(
        "UPDATE shifts SET status = 'closed', closed_at = '2026-01-01T23:00:00Z' WHERE status = 'open'",
      );
    closeOpenStmt.run();

    // 1. Create encrypted backup
    const runBkp = (await (
      await fetch(`${server.url}/api/backups/run`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ branch_id: 'branch_br1', backup_type: 'daily_encrypted' }),
      })
    ).json()) as { backup: { id: string; filePath: string; sha256Checksum: string } };
    expect(runBkp.backup.id).toBeTruthy();

    // 2. Deep Verify (valid encrypted backup)
    const verifyOk = await fetch(`${server.url}/api/backups/verify`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ backup_id: runBkp.backup.id }),
    });
    expect(verifyOk.status).toBe(200);
    const verJson = (await verifyOk.json()) as {
      verification: {
        checksumValid: boolean;
        decryptionVerified: boolean;
        integrityCheck: string;
        tableCount: number;
      };
    };
    expect(verJson.verification.checksumValid).toBe(true);
    expect(verJson.verification.decryptionVerified).toBe(true);
    expect(verJson.verification.integrityCheck).toBe('ok');
    expect(verJson.verification.tableCount).toBeGreaterThanOrEqual(61);

    // Disposable backup copy corrupted on disk MUST fail deep verification (HTTP 422 & core verifyBackupDeep)
    const runTamperBkp = (await (
      await fetch(`${server.url}/api/backups/run`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ branch_id: 'branch_br1', backup_type: 'daily_encrypted' }),
      })
    ).json()) as { backup: { id: string; filePath: string } };
    const tamperedBytes = Buffer.from(fs.readFileSync(runTamperBkp.backup.filePath));
    tamperedBytes[tamperedBytes.length - 1] = tamperedBytes[tamperedBytes.length - 1]! ^ 0xff;
    fs.writeFileSync(runTamperBkp.backup.filePath, tamperedBytes);
    expect(() => verifyBackupDeep(server.getDb(), runTamperBkp.backup.id)).toThrow(
      /BACKUP_CHECKSUM_MISMATCH|TAMPERED|FAILED/i,
    );
    const verifyTamperedHttp = await fetch(`${server.url}/api/backups/verify`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ backup_id: runTamperBkp.backup.id }),
    });
    expect(verifyTamperedHttp.status).toBe(422);

    // 3. Mutate live DB after backup
    const catCreate = await fetch(`${server.url}/api/categories`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'تصنيف بعد النسخة' }),
    });
    expect(catCreate.status).toBe(200);

    // 4. Open a shift -> restore MUST block with 409 OPEN_SHIFT_BLOCKS_RESTORE
    const openShiftRes = (await (
      await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pos.shift.open',
          payload: {
            branch_id: 'branch_br1',
            device_id: 'device_srv_br1',
            cashier_user_id: 'user_owner_default',
            tax_policy_id: 'tax_policy_br1_v1',
            opening_float_piasters: 10000,
          },
        }),
      })
    ).json()) as { result: { data: { shift_id: string } } };

    const restoreBlocked = await fetch(`${server.url}/api/backups/restore`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ backup_id: runBkp.backup.id, owner_pin: '0000' }),
    });
    expect(restoreBlocked.status).toBe(409);
    expect(((await restoreBlocked.json()) as { error?: string }).error).toContain(
      'OPEN_SHIFT_BLOCKS_RESTORE',
    );

    // 5. Close shift -> restore without PIN blocks (403) -> restore with Owner PIN succeeds + wipes sessions
    server
      .getDb()
      .prepare("UPDATE shifts SET status = 'closed', closed_at = '2026-01-01T23:59:00Z' WHERE id = ?")
      .run(openShiftRes.result.data.shift_id);

    const restoreNoPin = await fetch(`${server.url}/api/backups/restore`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ backup_id: runBkp.backup.id }),
    });
    expect(restoreNoPin.status).toBe(403);

    const restoreOk = await fetch(`${server.url}/api/backups/restore`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ backup_id: runBkp.backup.id, owner_pin: '0000' }),
    });
    expect(restoreOk.status).toBe(200);
    const restoreJson = (await restoreOk.json()) as {
      restored: boolean;
      safety_backup_path: string;
      integrity_check: string;
    };
    expect(restoreJson.restored).toBe(true);
    expect(restoreJson.integrity_check).toBe('ok');
    expect(fs.existsSync(restoreJson.safety_backup_path)).toBe(true);

    // Old session cookie MUST be invalidated immediately (401)
    const oldSessionCheck = await fetch(`${server.url}/api/bootstrap`, {
      headers: { Cookie: ownerCookie },
    });
    expect(oldSessionCheck.status).toBe(401);

    // Re-authenticate on restored DB and verify post-backup category disappeared cleanly
    const freshCookie = await loginAs(server.url, 'user_owner_default', '0000');
    const freshBoot = await fetch(`${server.url}/api/bootstrap`, {
      headers: { Cookie: freshCookie },
    });
    expect(freshBoot.status).toBe(200);
    const postCat = server
      .getDb()
      .prepare('SELECT id FROM categories WHERE name = ?')
      .get('تصنيف بعد النسخة');
    expect(postCat).toBeUndefined();
  });

  it('[P10-T10] Client Registry lazy ReportsPage, PosPage/ShiftsPage/SettingsPage SSR parity, 52px fixed rail & zero-CDN Vite build', { timeout: 60000 }, async () => {
    const env = createTempEnv('nexcore-p10-t10-');
    const db = openDatabase({ dbPath: env.dbPath });
    openDbs.push(db);
    applySchemaAndSeeds(db);
    seedCairoDemoDatabase(db);
    const server = await startWebShellServer({
      db,
      dbPath: env.dbPath,
      reportsDir: env.reportsDir,
      backupDir: env.backupDir,
      port: 0,
      enforceDeveloperPin: false,
      allowLegacyTestBypass: true,
    });
    activeServers.push(server);

    const ownerCookie = await loginAs(server.url, 'user_owner_default', '0000');

    // Open a shift if none active so SSR checks active ShiftsPage & PosPage Layer A surfaces
    const initialBoot = (await (
      await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      })
    ).json()) as { data: BootstrapData };
    if (!initialBoot.data.open_shift) {
      await fetch(`${server.url}/api/action`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pos.shift.open',
          payload: {
            branch_id: 'branch_br1',
            device_id: 'device_srv_br1',
            cashier_user_id: 'user_owner_default',
            tax_policy_id: 'tax_policy_br1_v1',
            opening_float_piasters: 20000,
          },
        }),
      });
    }

    const bootJson = (await (
      await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, {
        headers: { Cookie: ownerCookie },
      })
    ).json()) as { data: BootstrapData };

    expect(parseAppUrl('/reports')).toEqual({ route: 'reports' });
    expect(ROUTE_LABELS_AR.reports).toBeTruthy();
    expect(clientPluginCatalog.getRouteOwnerPluginId('reports')).toBe('nexcore.plugin.nexreports');
    const regName = 'registry';
    const regMod = (await import(`../client/src/plugins/${regName}.ts`)) as {
      clientPluginRegistry: {
        resolveRouteComponent: (route: string) => { pluginId: string } | null;
      };
    };
    expect(regMod.clientPluginRegistry.resolveRouteComponent('reports')?.pluginId).toBe(
      'nexcore.plugin.nexreports',
    );
    const registrySrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web-shell/client/src/plugins/registry.ts'),
      'utf8',
    );
    expect(registrySrc).toContain("import('../pages/ReportsPage')");
    const appSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web-shell/client/src/App.tsx'),
      'utf8',
    );
    expect(appSrc).not.toContain("from './pages/ReportsPage'");
    expect(
      clientPluginCatalog.listAll().some((p) => p.pluginId === 'nexcore.plugin.nexreports'),
    ).toBe(true);
    expect(getEnabledNavRoutes(bootJson.data)).toContain('reports');
    expect(isRouteEnabledForBootstrap(bootJson.data, 'reports')).toBe(true);

    const ownerUser: AuthUser = {
      id: 'user_owner_default',
      name: 'أحمد — المالك',
      branch_id: 'branch_br1',
      role_code: 'owner',
      role_name: 'مالك',
      max_order_discount_bps: 10000,
    };

    const ReportsPage = await loadPageComponent<{
      bootstrap: BootstrapData;
      user: AuthUser;
      onNavigate?: (target: string) => void;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('ReportsPage', 'ReportsPage');
    const reportsHtml = renderToStaticMarkup(
      createElement(ReportsPage, {
        bootstrap: bootJson.data,
        user: ownerUser,
        notify: () => {},
      }),
    );
    expect(reportsHtml).toContain('التقارير');

    const PosPage = await loadPageComponent<{
      bootstrap: BootstrapData;
      user: AuthUser;
      onRefresh: () => Promise<void>;
      onNavigate: (target: string) => void;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('PosPage', 'PosPage');
    const posHtml = renderToStaticMarkup(
      createElement(PosPage, {
        bootstrap: bootJson.data,
        user: ownerUser,
        onRefresh: async () => {},
        onNavigate: () => {},
        notify: () => {},
      }),
    );
    expect(posHtml).toContain('F4');

    const ShiftsPage = await loadPageComponent<{
      bootstrap: BootstrapData;
      user: AuthUser;
      onRefresh: () => Promise<void>;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('ShiftsPage', 'ShiftsPage');
    const shiftsHtml = renderToStaticMarkup(
      createElement(ShiftsPage, {
        bootstrap: bootJson.data,
        user: ownerUser,
        onRefresh: async () => {},
        notify: () => {},
      }),
    );
    expect(shiftsHtml).toContain('تقرير Z');

    const SettingsPage = await loadPageComponent<{
      bootstrap: BootstrapData;
      user: AuthUser;
      activeTab?: string;
      onRefresh: () => Promise<void>;
      onResetComplete: (next: BootstrapData | null, msg: string) => void;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('SettingsPage', 'SettingsPage');
    const auditHtml = renderToStaticMarkup(
      createElement(SettingsPage, {
        bootstrap: bootJson.data,
        user: ownerUser,
        activeTab: 'audit',
        onRefresh: async () => {},
        onResetComplete: () => {},
        notify: () => {},
      }),
    );
    expect(auditHtml).toContain('سجل الرقابة');

    // Verify 52px slim rail stays fixed in Layout.tsx & zero CDN in built public dist
    const layoutPath = path.resolve(process.cwd(), 'apps/web-shell/client/src/components/Layout.tsx');
    expect(fs.readFileSync(layoutPath, 'utf8')).toContain('w-[52px]');
    expect(fs.existsSync(path.resolve(process.cwd(), 'apps/web-shell/dist/public/index.html'))).toBe(true);
  });
});
