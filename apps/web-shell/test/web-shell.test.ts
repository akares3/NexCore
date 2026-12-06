import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeRegisteredAction } from '@nexcore/core';
import { openDatabase } from '@nexcore/database';
import {
  seedCairoDemoDatabase,
  seedFreshCompanyDatabase,
  startWebShellServer,
} from '@nexcore/web-shell';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

async function loginWithSession(
  baseUrl: string,
  body: { pin_code: string; user_id?: string; branch_id?: string },
): Promise<{
  status: number;
  cookie: string;
  json: {
    ok: boolean;
    error?: string;
    user?: { id: string; role_code: string; name: string };
  };
}> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = /nexcore_sid=([^;]+)/.exec(setCookie);
  const cookie = match ? `nexcore_sid=${match[1]}` : '';
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    user?: { id: string; role_code: string; name: string };
  };
  return { status: res.status, cookie, json };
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

describe('Milestone 2+: Enterprise React ERP Web Shell, Full Day-1 Lifecycle & Cairo Demo', () => {
  it(
    'serves compiled offline React/Vite RTL bundle, enforces Argon2id PIN login, switches vertical plugins live, syncs POS->Stock->CRM->Owner parity, and executes PIN-approved NexPilot proposals',
    { timeout: 60000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-m2-'));
      tempDirs.push(dir);
      const db = openDatabase({ dbPath: path.join(dir, 'cairo-demo.sqlite') });
      seedCairoDemoDatabase(db);

      // Re-running seed must remain cleanly idempotent
      const secondSeed = seedCairoDemoDatabase(db);
      expect(secondSeed.already_seeded).toBe(true);

      const server = await startWebShellServer({
        db,
        backupDir: path.join(dir, 'backups'),
        host: '127.0.0.1',
        port: 0,
        allowLegacyTestBypass: true,
      });
      try {
        // 1. Static React / Vite UI Assets (HTTP 200, RTL, 100% offline)
        const htmlRes = await fetch(`${server.url}/`);
        expect(htmlRes.status).toBe(200);
        const htmlText = await htmlRes.text();
        expect(htmlText).toContain('dir="rtl"');
        expect(htmlText).not.toMatch(/https?:\/\//i);

        const assetMatches = [...htmlText.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)];
        expect(assetMatches.length).toBeGreaterThanOrEqual(2);
        for (const match of assetMatches) {
          const assetPath = match[1];
          expect(assetPath).toBeTruthy();
          if (assetPath) {
            const assetRes = await fetch(`${server.url}${assetPath}`);
            expect(assetRes.status).toBe(200);
          }
        }

        // 2. Real Argon2id PIN authentication issuing HttpOnly session cookies
        const badLogin = await loginWithSession(server.url, { pin_code: '9999' });
        expect(badLogin.status).toBe(401);

        const cashierLogin = await loginWithSession(server.url, { pin_code: '1234' });
        expect(cashierLogin.status).toBe(200);
        expect(cashierLogin.json.ok).toBe(true);
        expect(cashierLogin.json.user?.id).toBe('user_cashier_1');
        expect(cashierLogin.json.user?.role_code).toBe('cashier');
        expect(cashierLogin.cookie).toContain('nexcore_sid=');

        const managerLogin = await loginWithSession(server.url, { pin_code: '9988' });
        expect(managerLogin.status).toBe(200);
        expect(managerLogin.json.user?.role_code).toBe('manager');

        // 3. Bootstrap & Vertical Preset switching (retail vs fnb)
        const bootRes = await authedFetch(
          `${server.url}/api/bootstrap?branch_id=branch_br1`,
          cashierLogin.cookie,
        );
        expect(bootRes.status).toBe(200);
        const bootJson = (await bootRes.json()) as {
          ok: boolean;
          data: {
            data_mode: string;
            active_preset: string;
            ui_slots: Array<{ route?: string }>;
            stock_matrix: { warehouses: unknown[]; items: unknown[] };
            suppliers: unknown[];
            proposals: Array<{ proposal_id: string; status: string }>;
          };
        };
        expect(bootJson.data.data_mode).toBe('demo');
        expect(bootJson.data.active_preset).toBe('retail');
        expect(bootJson.data.stock_matrix.warehouses.length).toBe(3);
        expect(bootJson.data.suppliers.length).toBe(2);
        expect(bootJson.data.ui_slots.some((s) => s.route === '/pos')).toBe(true);
        expect(bootJson.data.ui_slots.some((s) => s.route === '/kds')).toBe(false);
        expect(bootJson.data.proposals.length).toBe(1);

        const switchFnb = await authedFetch(`${server.url}/api/plugins/preset`, managerLogin.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ branch_id: 'branch_br1', preset: 'fnb' }),
        });
        expect(switchFnb.status).toBe(200);
        const fnbJson = (await switchFnb.json()) as {
          ok: boolean;
          active_preset: string;
          ui_slots: Array<{ route?: string }>;
        };
        expect(fnbJson.active_preset).toBe('fnb');
        expect(fnbJson.ui_slots.some((s) => s.route === '/kds')).toBe(true);

        await authedFetch(`${server.url}/api/plugins/preset`, managerLogin.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ branch_id: 'branch_br1', preset: 'retail' }),
        });

        // 4. End-to-End POS Sale over HTTP using Cashier session cookie
        const callAction = async <T>(
          action: string,
          payload: Record<string, unknown>,
          expectedStatus = 200,
        ): Promise<{ ok: boolean; error?: string; result?: { data: T } }> => {
          const r = await authedFetch(`${server.url}/api/action`, cashierLogin.cookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action,
              payload,
              device_id: 'device_srv_br1',
            }),
          });
          expect(r.status).toBe(expectedStatus);
          return (await r.json()) as { ok: boolean; error?: string; result?: { data: T } };
        };

        const crmRes = await callAction<{
          matches: Array<{ customer_id: string }>;
        }>('crm.customer.lookup', { query: '5678' });
        const customerId = crmRes.result?.data.matches[0]?.customer_id ?? '';
        expect(customerId).toBeTruthy();

        const shiftRes = await callAction<{ shift_id: string }>('pos.shift.open', {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_cashier_1',
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 20000,
        });
        const shiftId = shiftRes.result?.data.shift_id ?? '';
        expect(shiftId).toBeTruthy();

        const ordRes = await callAction<{ order_id: string }>('pos.order.create', {
          branch_id: 'branch_br1',
          shift_id: shiftId,
          order_type: 'takeaway',
          customer_id: customerId,
        });
        const orderId = ordRes.result?.data.order_id ?? '';

        const addRes = await callAction<{ added_order_item_ids: string[] }>('pos.order.addItems', {
          order_id: orderId,
          items: [{ item_id: 'item_tee_blk_l', quantity: 2 }],
        });
        const orderItemId = addRes.result?.data.added_order_item_ids[0] ?? '';

        // Cashier cannot override price without Manager PIN
        const blockedPrice = await callAction(
          'pos.order.overrideItemPrice',
          {
            order_id: orderId,
            order_item_id: orderItemId,
            new_unit_price_piasters: 42000,
            reason: 'محاولة تغيير سعر بدون مدير',
          },
          400,
        );
        expect(blockedPrice.error).toContain('PRICE_LOCK_VIOLATION');

        // Valid Manager PIN 9988 succeeds
        const okPrice = await callAction<{ total_piasters: number }>('pos.order.overrideItemPrice', {
          order_id: orderId,
          order_item_id: orderItemId,
          new_unit_price_piasters: 42000,
          reason: 'سعر معتمد من المدير',
          approved_by: 'user_manager_1',
          approver_pin: '9988',
        });
        expect(okPrice.result?.data.total_piasters).toBe(84000);

        await callAction('pos.order.payAndComplete', {
          order_id: orderId,
          payments: [{ payment_method: 'cash', amount_piasters: 84000 }],
        });

        // Verify NexPulse Cloud Sync + Exact Piaster & Branch Stock Matrix Parity (as Manager)
        const ownerRes = await authedFetch(
          `${server.url}/api/owner/summary?branch_id=branch_br1`,
          managerLogin.cookie,
        );
        expect(ownerRes.status).toBe(200);
        const ownerJson = (await ownerRes.json()) as {
          ok: boolean;
          parity: { ok: boolean; mismatches: unknown[] };
          stock_parity: { ok: boolean; mismatches: unknown[] };
          summary: {
            completed_orders_count: number;
            expected_cash_total_piasters: number;
          };
          stock_matrix: {
            items: Array<{
              item_id: string;
              by_warehouse: Array<{ warehouse_id: string; on_hand_base_units: number }>;
            }>;
          };
        };

        expect(ownerJson.parity.ok).toBe(true);
        expect(ownerJson.parity.mismatches).toEqual([]);
        expect(ownerJson.stock_parity.ok).toBe(true);
        expect(ownerJson.stock_parity.mismatches).toEqual([]);
        expect(ownerJson.summary.completed_orders_count).toBe(1);
        expect(ownerJson.summary.expected_cash_total_piasters).toBe(104000);

        const teeRow = ownerJson.stock_matrix.items.find((i) => i.item_id === 'item_tee_blk_l');
        const maadiCell = teeRow?.by_warehouse.find((w) => w.warehouse_id === 'wh_br1_main');
        expect(maadiCell?.on_hand_base_units).toBe(10);

        // 5. Approve seeded NexPilot AI Proposal with Manager PIN 9988
        const proposalId = bootJson.data.proposals[0]?.proposal_id ?? '';
        const approveRes = await authedFetch(`${server.url}/api/proposals/approve`, managerLogin.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            proposal_id: proposalId,
            approver_user_id: 'user_manager_1',
            approver_pin: '9988',
            device_id: 'device_srv_br1',
          }),
        });
        expect(approveRes.status).toBe(200);
        const approveJson = (await approveRes.json()) as {
          ok: boolean;
          proposal: { status: string; executed_audit_id: string | null };
        };
        expect(approveJson.proposal.status).toBe('executed');
        expect(approveJson.proposal.executed_audit_id).toBeTruthy();
      } finally {
        await server.close();
        db.close();
      }
    },
  );

  it(
    'supports complete Day-1 lifecycle from blank fresh company: Branch -> Warehouse -> Category -> Item -> Supplier -> Purchase (+VAT GL) -> Settle -> Sale -> Refund Restock -> Expense -> XLSX/CSV Export -> AES Backup -> Demo Reset',
    { timeout: 60000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-day1-'));
      tempDirs.push(dir);
      const dbPath = path.join(dir, 'day1.sqlite');
      const db = openDatabase({ dbPath });
      seedFreshCompanyDatabase(db, {
        organizationName: 'شركة النيل للتجارة',
        branchName: 'الفرع الرئيسي',
      });

      const server = await startWebShellServer({
        db,
        dbPath,
        backupDir: path.join(dir, 'backups'),
        host: '127.0.0.1',
        port: 0,
      });

      try {
        // 1. Owner PIN 0000 login works cleanly and grants authenticated cookie
        const ownerLogin = await loginWithSession(server.url, { pin_code: '0000' });
        expect(ownerLogin.status).toBe(200);
        const ownerCookie = ownerLogin.cookie;

        // 2. Fresh company starts completely empty of demo items/suppliers
        const initBoot = (await (
          await authedFetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, ownerCookie)
        ).json()) as {
          ok: boolean;
          data: {
            organization: { name: string };
            data_mode: string;
            stock_matrix: { items: unknown[] };
            suppliers: unknown[];
            expense_categories: Array<{ id: string }>;
          };
        };
        expect(initBoot.data.data_mode).toBe('fresh');
        expect(initBoot.data.organization.name).toBe('شركة النيل للتجارة');
        expect(initBoot.data.stock_matrix.items.length).toBe(0);
        expect(initBoot.data.suppliers.length).toBe(0);
        expect(initBoot.data.expense_categories.length).toBeGreaterThanOrEqual(3);

        // 3. Create Branch #2 + Extra Warehouse + Category + Product (with opening qty 4)
        const brRes = (await (
          await authedFetch(`${server.url}/api/branches/setup`, ownerCookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'فرع الزمالك',
              code: 'BR-ZMK',
              address: 'الزمالك، القاهرة',
            }),
          })
        ).json()) as { ok: boolean; branch: { id: string }; warehouse_id: string };
        expect(brRes.ok).toBe(true);
        expect(brRes.branch.id).toBeTruthy();

        const whRes = (await (
          await authedFetch(`${server.url}/api/warehouses`, ownerCookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ branch_id: 'branch_br1', name: 'مخزن الفائض' }),
          })
        ).json()) as { ok: boolean; warehouse: { id: string } };
        expect(whRes.ok).toBe(true);

        const catRes = (await (
          await authedFetch(`${server.url}/api/categories`, ownerCookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'ملابس صيفية' }),
          })
        ).json()) as { ok: boolean; category: { id: string } };
        expect(catRes.ok).toBe(true);

        const itemRes = (await (
          await authedFetch(`${server.url}/api/items/create`, ownerCookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'قميص كتان أبيض',
              sku: 'SHIRT-WHT-M',
              barcode: '6229990001112',
              category_id: catRes.category.id,
              item_type: 'ready_item',
              base_unit: 'piece',
              avg_cost_milli_piasters: 20000000,
              sale_price_piasters: 50000,
              reorder_level_base_units: 3,
              color: '#0284C7',
              opening_qty_base_units: 4,
              opening_warehouse_id: 'wh_br1_main',
            }),
          })
        ).json()) as { ok: boolean; item: { id: string } };
        expect(itemRes.ok).toBe(true);
        const itemId = itemRes.item.id;

        const editRes = await authedFetch(
          `${server.url}/api/items/${encodeURIComponent(itemId)}`,
          ownerCookie,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'قميص كتان أبيض فاخر',
              barcode: '6229990001112',
              category_id: catRes.category.id,
              sale_price_piasters: 55000,
              reorder_level_base_units: 4,
              prep_station: 'none',
              vat_applicable: 1,
              color: '#4F46E5',
            }),
          },
        );
        expect(editRes.status).toBe(200);

        // 4. Create Supplier + Record Purchase Invoice (+6 qty, net 120,000 + VAT 16,800 = 136,800 piasters)
        const supRes = (await (
          await authedFetch(`${server.url}/api/action`, ownerCookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'inventory.supplier.create',
              payload: { name: 'مصنع القاهرة للنسيج', phone: '01099988877' },
              device_id: 'device_srv_br1',
            }),
          })
        ).json()) as { ok: boolean; result: { data: { id: string } } };
        const supplierId = supRes.result.data.id;

        const purchRes = (await (
          await authedFetch(`${server.url}/api/purchases/record`, ownerCookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              warehouse_id: 'wh_br1_main',
              supplier_id: supplierId,
              invoice_number: 'INV-FRESH-101',
              invoice_date: '2026-11-22',
              device_id: 'device_srv_br1',
              lines: [
                {
                  item_id: itemId,
                  purchase_qty: 6,
                  quantity_base_units: 6,
                  unit_cost_milli_piasters: 20000000,
                  line_net_piasters: 120000,
                  line_vat_piasters: 16800,
                },
              ],
            }),
          })
        ).json()) as {
          ok: boolean;
          purchase: { purchase_invoice_id: string; total_piasters: number };
          journal_entry_id: string | null;
        };
        expect(purchRes.ok).toBe(true);
        expect(purchRes.purchase.total_piasters).toBe(136800);
        expect(purchRes.journal_entry_id).toBeTruthy();

        const settleRes = (await (
          await authedFetch(`${server.url}/api/purchases/settle`, ownerCookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              purchase_invoice_id: purchRes.purchase.purchase_invoice_id,
              amount_piasters: 136800,
              paid_from_account_role: 'main_safe',
              device_id: 'device_srv_br1',
            }),
          })
        ).json()) as { ok: boolean; settlement: { status: string } };
        expect(settleRes.ok).toBe(true);
        expect(settleRes.settlement.status).toBe('paid');

        // Verify opening 4 + purchased 6 = 10 pcs on hand
        const afterPurchaseBoot = (await (
          await authedFetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, ownerCookie)
        ).json()) as {
          data: {
            stock_matrix: {
              items: Array<{
                item_id: string;
                sale_price_piasters: number;
                total_on_hand_base_units: number;
              }>;
            };
          };
        };
        const createdItem = afterPurchaseBoot.data.stock_matrix.items.find(
          (i) => i.item_id === itemId,
        );
        expect(createdItem?.total_on_hand_base_units).toBe(10);
        expect(createdItem?.sale_price_piasters).toBe(55000);

        // 5. Open Shift -> Sell 2 pcs -> Stock drops 10 -> 8 -> Refund w/ Restock -> Stock returns 8 -> 10
        const callOwnerAction = async <T>(
          action: string,
          payload: Record<string, unknown>,
        ): Promise<T> => {
          const r = (await (
            await authedFetch(`${server.url}/api/action`, ownerCookie, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action,
                payload,
                device_id: 'device_srv_br1',
              }),
            })
          ).json()) as { ok: boolean; error?: string; result: { data: T } };
          expect(r.ok).toBe(true);
          return r.result.data;
        };

        const sh = await callOwnerAction<{ shift_id: string }>('pos.shift.open', {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_owner_default',
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 50000,
        });
        const ord = await callOwnerAction<{ order_id: string }>('pos.order.create', {
          branch_id: 'branch_br1',
          shift_id: sh.shift_id,
          order_type: 'takeaway',
        });
        await callOwnerAction('pos.order.addItems', {
          order_id: ord.order_id,
          items: [{ item_id: itemId, quantity: 2 }],
        });
        await callOwnerAction('pos.order.payAndComplete', {
          order_id: ord.order_id,
          payments: [{ payment_method: 'cash', amount_piasters: 110000 }],
        });

        const ordersJson = (await (
          await authedFetch(`${server.url}/api/orders?branch_id=branch_br1`, ownerCookie)
        ).json()) as { ok: boolean; orders: Array<{ id: string; status: string }> };
        expect(ordersJson.orders.some((o) => o.id === ord.order_id && o.status === 'completed')).toBe(
          true,
        );

        await callOwnerAction('pos.order.refund', {
          order_id: ord.order_id,
          amount_piasters: 110000,
          restock: 1,
          reason: 'إلغاء ومرتجع كامل للمخزون',
          approved_by_user_id: 'user_owner_default',
        });

        const afterRefundBoot = (await (
          await authedFetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, ownerCookie)
        ).json()) as {
          data: {
            stock_matrix: {
              items: Array<{ item_id: string; total_on_hand_base_units: number }>;
            };
          };
        };
        expect(
          afterRefundBoot.data.stock_matrix.items.find((i) => i.item_id === itemId)
            ?.total_on_hand_base_units,
        ).toBe(10);

        // 6. Expense + Accounting Overview + Real XLSX & CSV Downloads + AES-256 Backup
        await callOwnerAction('accounting.expense.record', {
          branch_id: 'branch_br1',
          shift_id: sh.shift_id,
          category_id: initBoot.data.expense_categories[0]?.id ?? 'expcat_rent',
          amount_piasters: 15000,
          paid_from_account_role: 'cash_drawer',
          notes: 'نثريات نظافة الفرع',
        });

        const today = new Date().toISOString().slice(0, 10);
        const accJson = (await (
          await authedFetch(
            `${server.url}/api/accounting/overview?branch_id=branch_br1&from_date=2026-01-01&to_date=${today}&year=2026&month=11`,
            ownerCookie,
          )
        ).json()) as {
          ok: boolean;
          balances: { is_balanced: boolean };
          vat: { net_vat_input_piasters: number };
          expenses: unknown[];
        };
        expect(accJson.ok).toBe(true);
        expect(accJson.balances.is_balanced).toBe(true);
        expect(accJson.vat.net_vat_input_piasters).toBe(16800);
        expect(accJson.expenses.length).toBe(1);

        const xlsxRes = await authedFetch(
          `${server.url}/api/accounting/export?branch_id=branch_br1&from_date=2026-01-01&to_date=${today}&format=xlsx`,
          ownerCookie,
        );
        expect(xlsxRes.status).toBe(200);
        const xlsxBytes = new Uint8Array(await xlsxRes.arrayBuffer());
        expect(xlsxBytes[0]).toBe(0x50);
        expect(xlsxBytes[1]).toBe(0x4b);

        const csvRes = await authedFetch(
          `${server.url}/api/accounting/export?branch_id=branch_br1&from_date=2026-01-01&to_date=${today}&format=csv`,
          ownerCookie,
        );
        expect(csvRes.status).toBe(200);
        const csvText = await csvRes.text();
        expect(csvText).toContain('entry_number');

        const backupRes = (await (
          await authedFetch(`${server.url}/api/backups/run`, ownerCookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              branch_id: 'branch_br1',
              backup_type: 'daily_encrypted',
            }),
          })
        ).json()) as { ok: boolean };
        expect(backupRes.ok).toBe(true);

        const backupsList = (await (
          await authedFetch(`${server.url}/api/backups?branch_id=branch_br1`, ownerCookie)
        ).json()) as {
          ok: boolean;
          backups: Array<{ encryption_verified: number }>;
        };
        expect(backupsList.backups.length).toBe(1);
        expect(backupsList.backups[0]?.encryption_verified).toBe(1);

        // 7. System Reset to Demo with Owner PIN restores Cairo Studio & clears sessions
        const resetDemoRes = await authedFetch(`${server.url}/api/system/reset`, ownerCookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'demo', owner_pin: '0000' }),
        });
        expect(resetDemoRes.status).toBe(200);
        const resetDemo = (await resetDemoRes.json()) as {
          ok: boolean;
          mode: string;
          data_mode: string;
        };
        expect(resetDemo.ok).toBe(true);
        expect(resetDemo.mode).toBe('demo');
        expect(resetDemo.data_mode).toBe('demo');

        // Old session cookie must be invalidated after reset (zero auto-login)
        const afterResetMe = await authedFetch(`${server.url}/api/auth/me`, ownerCookie);
        expect(afterResetMe.status).toBe(401);

        // Re-login after reset sees Cairo Studio 14 items (including ingredients & recipe item)
        const relogin = await loginWithSession(server.url, { pin_code: '0000' });
        expect(relogin.status).toBe(200);
        const demoBoot = (await (
          await authedFetch(`${server.url}/api/bootstrap?branch_id=branch_br1`, relogin.cookie)
        ).json()) as { data: { data_mode: string; stock_matrix: { items: unknown[] } } };
        expect(demoBoot.data.data_mode).toBe('demo');
        expect(demoBoot.data.stock_matrix.items.length).toBe(14);
      } finally {
        await server.close();
        try {
          db.close();
        } catch {
          // ignore if rotated during reset
        }
      }
    },
  );
});

describe('Phase 7 Web Shell Security, Financial Atomicity & UI Hardening (P7-T04..P7-T06)', () => {
  it(
    'P7-T04: enforces HttpOnly session auth (401 unauthenticated), Cashier 403 RBAC + Blind Close expected/variance masking, Owner-PIN reset session wipe, PIN lockout & IP rate-limit, 1MB cap, and audited inventory.item.update',
    { timeout: 120000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p7t04-'));
      tempDirs.push(dir);
      const db = openDatabase({ dbPath: path.join(dir, 'p7t04.sqlite') });
      seedCairoDemoDatabase(db);

      const server = await startWebShellServer({
        db,
        backupDir: path.join(dir, 'backups'),
        host: '127.0.0.1',
        port: 0,
        allowLegacyTestBypass: true,
      });

      try {
        // 1. Unauthenticated /api/* routes return 401
        for (const [method, endpoint] of [
          ['GET', '/api/bootstrap'],
          ['GET', '/api/orders'],
          ['GET', '/api/shifts'],
          ['GET', '/api/accounting/overview'],
          ['GET', '/api/purchases'],
          ['GET', '/api/backups'],
          ['GET', '/api/customers'],
          ['GET', '/api/proposals'],
          ['GET', '/api/auth/me'],
        ] as const) {
          const r = await fetch(`${server.url}${endpoint}`, { method });
          expect(r.status).toBe(401);
        }

        const unauthAction = await fetch(`${server.url}/api/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'pos.order.create', payload: {} }),
        });
        expect(unauthAction.status).toBe(401);

        // Public /api/auth/users returns minimal login-picker info only (no hashes, GL, shifts, or PII)
        const publicUsersRes = await fetch(`${server.url}/api/auth/users`);
        expect(publicUsersRes.status).toBe(200);
        const publicUsersText = await publicUsersRes.text();
        expect(publicUsersText).not.toContain('pin_code_hash');
        expect(publicUsersText).not.toContain('suppliers');
        expect(publicUsersText).not.toContain('open_shift');

        // 2. Authenticate Cashier & Owner
        const cashierAuth = await loginWithSession(server.url, {
          user_id: 'user_cashier_1',
          pin_code: '1234',
        });
        expect(cashierAuth.status).toBe(200);
        const meRes = await authedFetch(`${server.url}/api/auth/me`, cashierAuth.cookie);
        expect(meRes.status).toBe(200);

        const managerAuth = await loginWithSession(server.url, {
          user_id: 'user_manager_1',
          pin_code: '9988',
        });
        expect(managerAuth.status).toBe(200);

        const ownerAuth = await loginWithSession(server.url, {
          user_id: 'user_owner_default',
          pin_code: '0000',
        });
        expect(ownerAuth.status).toBe(200);

        // 3. Cashier 403 RBAC across sensitive endpoints
        for (const [method, endpoint, body] of [
          ['GET', '/api/accounting/overview', undefined],
          ['GET', '/api/accounting/export?format=csv', undefined],
          ['GET', '/api/owner/summary', undefined],
          ['GET', '/api/purchases', undefined],
          ['GET', '/api/backups', undefined],
          ['POST', '/api/items/create', { name: 'Forbidden Item' }],
          ['PUT', '/api/items/item_tee_blk_l', { sale_price_piasters: 100 }],
          ['POST', '/api/warehouses', { branch_id: 'branch_br1', name: 'X' }],
          ['POST', '/api/categories', { name: 'X' }],
          ['POST', '/api/branches/setup', { name: 'X' }],
          ['POST', '/api/plugins/preset', { branch_id: 'branch_br1', preset: 'fnb' }],
          ['POST', '/api/proposals/create', { action_name: 'pos.order.create', summary_ar: 'test' }],
          ['POST', '/api/system/reset', { mode: 'demo', owner_pin: '0000' }],
        ] as const) {
          const r = await authedFetch(`${server.url}${endpoint}`, cashierAuth.cookie, {
            method,
            headers: body ? { 'Content-Type': 'application/json' } : undefined,
            body: body ? JSON.stringify(body) : undefined,
          });
          expect(r.status).toBe(403);
        }

        // 4. Blind Close protection on /api/shifts for Cashier vs Manager
        const openShiftRes = await authedFetch(`${server.url}/api/action`, cashierAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.shift.open',
            payload: {
              branch_id: 'branch_br1',
              device_id: 'device_srv_br1',
              cashier_user_id: 'user_cashier_1',
              tax_policy_id: 'tax_policy_br1_v1',
              opening_float_piasters: 10000,
            },
            device_id: 'device_srv_br1',
          }),
        });
        expect(openShiftRes.status).toBe(200);
        const shiftId = (
          (await openShiftRes.json()) as { result: { data: { shift_id: string } } }
        ).result.data.shift_id;

        const closeShiftRes = await authedFetch(`${server.url}/api/action`, cashierAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.shift.closeBlind',
            payload: {
              shift_id: shiftId,
              counted_cash_piasters: 10000,
              counted_denominations_json: JSON.stringify([
                { denomination_piasters: 10000, count: 1, movement: 'in' },
              ]),
              counted_card_piasters: 0,
              counted_wallet_piasters: 0,
              counted_instapay_piasters: 0,
            },
            device_id: 'device_srv_br1',
          }),
        });
        expect(closeShiftRes.status).toBe(200);

        const cashierShifts = (await (
          await authedFetch(`${server.url}/api/shifts?branch_id=branch_br1`, cashierAuth.cookie)
        ).json()) as {
          shifts: Array<{
            id: string;
            expected_cash_piasters: number | null;
            variance_cash_piasters: number | null;
            sales_total_piasters: number | null;
          }>;
        };
        const closedForCashier = cashierShifts.shifts.find((s) => s.id === shiftId);
        expect(closedForCashier?.expected_cash_piasters).toBeNull();
        expect(closedForCashier?.variance_cash_piasters).toBeNull();
        expect(closedForCashier?.sales_total_piasters).toBeNull();

        const managerShifts = (await (
          await authedFetch(`${server.url}/api/shifts?branch_id=branch_br1`, managerAuth.cookie)
        ).json()) as {
          shifts: Array<{
            id: string;
            expected_cash_piasters: number | null;
            variance_cash_piasters: number | null;
          }>;
        };
        const closedForManager = managerShifts.shifts.find((s) => s.id === shiftId);
        expect(closedForManager?.expected_cash_piasters).toBe(10000);
        expect(closedForManager?.variance_cash_piasters).toBe(0);

        // 5. Audited inventory.item.update ignores spoofed body.actor_id and attributes to session.userId
        const itemUpdateRes = await authedFetch(
          `${server.url}/api/items/item_tee_blk_l`,
          managerAuth.cookie,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'تيشيرت قطن أسود — L محدّث',
              sale_price_piasters: 47500,
              actor_id: 'user_cashier_1', // spoof attempt MUST be ignored
            }),
          },
        );
        expect(itemUpdateRes.status).toBe(200);
        const auditRow = db
          .prepare(
            `SELECT actor_id, entity_id FROM audit_logs
             WHERE action_name = 'inventory.item.update' AND entity_id = 'item_tee_blk_l'
             ORDER BY rowid DESC LIMIT 1`,
          )
          .get() as { actor_id: string; entity_id: string } | undefined;
        expect(auditRow?.actor_id).toBe('user_manager_1');

        // 6. JSON Body limit > 1MB returns 413
        const oversized = 'a'.repeat(1024 * 1024 + 200);
        const hugeRes = await authedFetch(`${server.url}/api/categories`, managerAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: oversized }),
        });
        expect(hugeRes.status).toBe(413);

        // 6b. P0 Security Regression: block cashier self-override PIN, approver mismatch, and forged approved_by_user_id on /api/action
        const selfOverrideRes = await authedFetch(`${server.url}/api/action`, cashierAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.order.overrideItemPrice',
            override_by_user_id: 'user_cashier_1',
            manager_pin: '1234',
            payload: {
              order_id: 'ord_dummy',
              order_item_id: 'oi_dummy',
              new_unit_price_piasters: 1,
              allow_below_cost: true,
              approved_by: 'user_owner_default',
            },
          }),
        });
        expect(selfOverrideRes.status).toBe(403);
        const selfOverrideJson = (await selfOverrideRes.json()) as { error?: string };
        expect(selfOverrideJson.error).toContain('OVERRIDE_ROLE_FORBIDDEN');

        const mismatchOverrideRes = await authedFetch(`${server.url}/api/action`, cashierAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.order.applyDiscount',
            override_by_user_id: 'user_manager_1',
            manager_pin: '9988',
            payload: {
              order_id: 'ord_dummy',
              discount_type: 'percentage',
              value: 10000,
              reason: 'forged owner attribution',
              approved_by: 'user_owner_default',
            },
          }),
        });
        expect(mismatchOverrideRes.status).toBe(403);
        const mismatchJson = (await mismatchOverrideRes.json()) as { error?: string };
        expect(mismatchJson.error).toContain('APPROVER_MISMATCH');

        const forgedApproverRes = await authedFetch(`${server.url}/api/action`, cashierAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.order.voidOrder',
            payload: {
              order_id: 'ord_dummy',
              reason: 'forged void without pin',
              approved_by_user_id: 'user_owner_default',
            },
          }),
        });
        expect(forgedApproverRes.status).toBe(403);
        const forgedApproverJson = (await forgedApproverRes.json()) as { error?: string };
        expect(forgedApproverJson.error).toContain('MANAGER_PIN_REQUIRED');

        // 7. Logout invalidates session cookie
        await authedFetch(`${server.url}/api/auth/logout`, cashierAuth.cookie, { method: 'POST' });
        expect((await authedFetch(`${server.url}/api/auth/me`, cashierAuth.cookie)).status).toBe(401);

        // 8. Owner-PIN reset validation + full session wipe
        const managerReset = await authedFetch(`${server.url}/api/system/reset`, managerAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'demo', owner_pin: '0000' }),
        });
        expect(managerReset.status).toBe(403);

        const wrongPinReset = await authedFetch(`${server.url}/api/system/reset`, ownerAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'demo', owner_pin: '1111' }),
        });
        expect(wrongPinReset.status).toBe(403);

        const validReset = await authedFetch(`${server.url}/api/system/reset`, ownerAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'demo', owner_pin: '0000' }),
        });
        expect(validReset.status).toBe(200);
        expect((await authedFetch(`${server.url}/api/bootstrap`, ownerAuth.cookie)).status).toBe(401);
        expect((await authedFetch(`${server.url}/api/bootstrap`, managerAuth.cookie)).status).toBe(401);

        // 9. Account PIN lockout (5 failed user_id attempts) + Quick-PIN IP rate limit (5 failed attempts -> 429)
        for (let i = 0; i < 5; i += 1) {
          const failUser = await loginWithSession(server.url, {
            user_id: 'user_cashier_1',
            pin_code: '0009',
          });
          expect(failUser.status).toBe(401);
        }
        // Even the real PIN '1234' is now locked out (both explicit and quick-PIN)!
        const lockedExplicit = await loginWithSession(server.url, {
          user_id: 'user_cashier_1',
          pin_code: '1234',
        });
        expect(lockedExplicit.status).toBe(401);
        expect(lockedExplicit.json.error).toContain('ACCOUNT_LOCKED');

        const lockedQuick = await loginWithSession(server.url, { pin_code: '1234' });
        expect(lockedQuick.status).toBe(401);
        expect(lockedQuick.json.error).toContain('ACCOUNT_LOCKED');

        // 5 wrong quick-PIN attempts trigger HTTP 429 rate-limit
        for (let i = 0; i < 4; i += 1) {
          const r = await loginWithSession(server.url, { pin_code: '7777' });
          expect(r.status).toBe(401);
        }
        const rateLimited = await loginWithSession(server.url, { pin_code: '7777' });
        expect(rateLimited.status).toBe(429);
      } finally {
        await server.close();
        try {
          db.close();
        } catch {
          // ignore if rotated during reset
        }
      }
    },
  );

  it(
    'P7-T05: executes atomic defineAction Purchase + VAT Input GL + Settlement with closed-period rollback, preserves Day-1 Blank Company across restart, and produces XLSX/CSV + AES-256 backup',
    { timeout: 120000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p7t05-'));
      tempDirs.push(dir);
      const dbPath = path.join(dir, 'p7t05.sqlite');
      const db = openDatabase({ dbPath });
      seedFreshCompanyDatabase(db, {
        organizationName: 'شركة الثبات المصرية',
        branchName: 'فرع المهندسين',
        ownerPin: '7777',
      });

      // Create a custom item in fresh mode
      executeRegisteredAction(
        'inventory.item.create',
        {
          sku: 'PERSIST-01',
          name: 'صنف مستمر بعد إعادة التشغيل',
          category_id: 'cat_default',
          item_type: 'ready_item',
          base_unit: 'piece',
          purchase_unit_name: 'piece',
          conversion_to_base: 1,
          avg_cost_milli_piasters: 10000000,
          sale_price_piasters: 25000,
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );

      // Simulate cli-start restart calling seedCairoDemoDatabase(db) — fresh company & custom PIN MUST persist!
      const restartSeed = seedCairoDemoDatabase(db);
      expect(restartSeed.already_seeded).toBe(true);
      expect(restartSeed.organization_name).toBe('شركة الثبات المصرية');
      expect(restartSeed.items_count).toBe(1);

      const server = await startWebShellServer({
        db,
        dbPath,
        backupDir: path.join(dir, 'backups'),
        host: '127.0.0.1',
        port: 0,
      });

      try {
        // Default demo PIN 0000 must fail; custom Owner PIN 7777 must succeed
        expect((await loginWithSession(server.url, { pin_code: '0000' })).status).toBe(401);
        const ownerLogin = await loginWithSession(server.url, { pin_code: '7777' });
        expect(ownerLogin.status).toBe(200);
        const ownerCookie = ownerLogin.cookie;

        // Create supplier + item for atomic purchase + closed-period rollback test
        const supRes = (await (
          await authedFetch(`${server.url}/api/action`, ownerCookie, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'inventory.supplier.create',
              payload: { name: 'مورد الاختبار الذري', phone: '01055544433' },
              device_id: 'device_srv_br1',
            }),
          })
        ).json()) as { result: { data: { id: string } } };
        const supplierId = supRes.result.data.id;

        const itemRow = db
          .prepare("SELECT id FROM items WHERE sku = 'PERSIST-01'")
          .get() as { id: string };

        // Close accounting period 2026-10 for branch_br1
        executeRegisteredAction(
          'accounting.period.close',
          {
            branch_id: 'branch_br1',
            year: 2026,
            month: 10,
            closed_by_user_id: 'user_owner_default',
          },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        );

        // Attempt purchase inside closed period 2026-10 -> MUST fail AND roll back stock + invoice atomically
        const closedPurchase = await authedFetch(`${server.url}/api/purchases/record`, ownerCookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            warehouse_id: 'wh_br1_main',
            supplier_id: supplierId,
            invoice_number: 'INV-CLOSED-10',
            invoice_date: '2026-10-15',
            lines: [
              {
                item_id: itemRow.id,
                purchase_qty: 5,
                quantity_base_units: 5,
                unit_cost_milli_piasters: 10000000,
                line_net_piasters: 50000,
                line_vat_piasters: 7000,
              },
            ],
          }),
        });
        expect(closedPurchase.ok).toBe(false);

        const invCountAfterFail = db
          .prepare("SELECT COUNT(*) AS cnt FROM purchase_invoices WHERE invoice_number = 'INV-CLOSED-10'")
          .get() as { cnt: number };
        const stockCountAfterFail = db
          .prepare('SELECT COALESCE(SUM(quantity_delta_base_units), 0) AS qty FROM stock_movements WHERE item_id = ?')
          .get(itemRow.id) as { qty: number };
        expect(invCountAfterFail.cnt).toBe(0);
        expect(stockCountAfterFail.qty).toBe(0);

        // Record valid purchase in open period 2026-11 + settle atomically
        const openPurchase = await authedFetch(`${server.url}/api/purchases/record`, ownerCookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            warehouse_id: 'wh_br1_main',
            supplier_id: supplierId,
            invoice_number: 'INV-OPEN-11',
            invoice_date: '2026-11-22',
            lines: [
              {
                item_id: itemRow.id,
                purchase_qty: 5,
                quantity_base_units: 5,
                unit_cost_milli_piasters: 10000000,
                line_net_piasters: 50000,
                line_vat_piasters: 7000,
              },
            ],
          }),
        });
        expect(openPurchase.status).toBe(200);
        const openPurchaseJson = (await openPurchase.json()) as {
          purchase: { purchase_invoice_id: string; total_piasters: number };
          journal_entry_id: string | null;
        };
        expect(openPurchaseJson.purchase.total_piasters).toBe(57000);
        expect(openPurchaseJson.journal_entry_id).toBeTruthy();

        const settleRes = await authedFetch(`${server.url}/api/purchases/settle`, ownerCookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            purchase_invoice_id: openPurchaseJson.purchase.purchase_invoice_id,
            amount_piasters: 57000,
            paid_from_account_role: 'main_safe',
          }),
        });
        expect(settleRes.status).toBe(200);
        const settleJson = (await settleRes.json()) as {
          settlement: { status: string };
          journal_entry_id: string | null;
        };
        expect(settleJson.settlement.status).toBe('paid');
        expect(settleJson.journal_entry_id).toBeTruthy();

        // Sanitized Content-Disposition + Binary XLSX / CSV + AES-256 backup
        const exportRes = await authedFetch(
          `${server.url}/api/accounting/export?branch_id=branch_br1&from_date=2026-11-01&to_date=2026-11-30&format=xlsx`,
          ownerCookie,
        );
        expect(exportRes.status).toBe(200);
        expect(exportRes.headers.get('content-disposition')).toContain('attachment; filename=');
        const xlsxBytes = new Uint8Array(await exportRes.arrayBuffer());
        expect(xlsxBytes[0]).toBe(0x50);
        expect(xlsxBytes[1]).toBe(0x4b);

        const csvRes = await authedFetch(
          `${server.url}/api/accounting/export?branch_id=branch_br1&from_date=2026-11-01&to_date=2026-11-30&format=csv`,
          ownerCookie,
        );
        expect(csvRes.status).toBe(200);
        expect(await csvRes.text()).toContain('entry_number');

        const backupRes = await authedFetch(`${server.url}/api/backups/run`, ownerCookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ branch_id: 'branch_br1', backup_type: 'daily_encrypted' }),
        });
        expect(backupRes.status).toBe(200);
      } finally {
        await server.close();
        db.close();
      }
    },
  );

  it(
    'P7-T06: serves offline RTL React/Vite bundle with PluginErrorBoundary & ui_slots integration, switches Retail<->Cafe presets live, and enforces PIN-approved + audited-rejected NexPilot proposals',
    { timeout: 60000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p7t06-'));
      tempDirs.push(dir);
      const db = openDatabase({ dbPath: path.join(dir, 'p7t06.sqlite') });
      seedCairoDemoDatabase(db);

      const server = await startWebShellServer({
        db,
        backupDir: path.join(dir, 'backups'),
        host: '127.0.0.1',
        port: 0,
        allowLegacyTestBypass: true,
      });

      try {
        // 1. Offline RTL bundle contains compiled PluginErrorBoundary & auth session endpoints
        const htmlRes = await fetch(`${server.url}/`);
        expect(htmlRes.status).toBe(200);
        const htmlText = await htmlRes.text();
        expect(htmlText).toContain('dir="rtl"');
        expect(htmlText).not.toMatch(/https?:\/\//i);

        const jsMatch = /src="(\/assets\/[^"]+\.js)"/.exec(htmlText);
        expect(jsMatch?.[1]).toBeTruthy();
        if (jsMatch?.[1]) {
          const jsRes = await fetch(`${server.url}${jsMatch[1]}`);
          expect(jsRes.status).toBe(200);
          const jsText = await jsRes.text();
          expect(jsText).toContain('data-plugin-error-boundary');
          expect(jsText).toContain('/api/auth/me');
          expect(jsText).toContain('/api/auth/users');
        }

        const ownerAuth = await loginWithSession(server.url, { pin_code: '0000' });
        const cashierAuth = await loginWithSession(server.url, { pin_code: '1234' });
        expect(ownerAuth.status).toBe(200);
        expect(cashierAuth.status).toBe(200);

        // 2. Retail <-> Cafe preset switching updates ui_slots live
        const toFnb = await authedFetch(`${server.url}/api/plugins/preset`, ownerAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ branch_id: 'branch_br1', preset: 'fnb' }),
        });
        expect(toFnb.status).toBe(200);
        const fnbData = (await toFnb.json()) as {
          active_preset: string;
          ui_slots: Array<{ route?: string }>;
        };
        expect(fnbData.active_preset).toBe('fnb');
        expect(fnbData.ui_slots.some((s) => s.route === '/kds')).toBe(true);

        const toRetail = await authedFetch(`${server.url}/api/plugins/preset`, ownerAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ branch_id: 'branch_br1', preset: 'retail' }),
        });
        expect(toRetail.status).toBe(200);
        const retailData = (await toRetail.json()) as {
          active_preset: string;
          ui_slots: Array<{ route?: string }>;
        };
        expect(retailData.active_preset).toBe('retail');
        expect(retailData.ui_slots.some((s) => s.route === '/kds')).toBe(false);

        // 3. NexPilot proposal creation + PIN approval + audited rejection
        const createProp1 = await authedFetch(`${server.url}/api/proposals/create`, ownerAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            action_name: 'inventory.transfer.dispatch',
            summary_ar: 'مقترح تحويل تجريبي للاعتماد',
            payload: {
              from_warehouse_id: 'wh_central',
              to_warehouse_id: 'wh_nasr',
              items: [{ item_id: 'item_acc_cap_01', quantity_base_units: 2 }],
            },
          }),
        });
        expect(createProp1.status).toBe(200);
        const prop1 = (
          (await createProp1.json()) as { proposal: { proposal_id: string } }
        ).proposal;

        // Cashier cannot reject or approve proposals
        const cashierReject = await authedFetch(
          `${server.url}/api/proposals/reject`,
          cashierAuth.cookie,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ proposal_id: prop1.proposal_id, reason: 'محاولة كاشير' }),
          },
        );
        expect(cashierReject.status).toBe(403);

        // Owner approves with PIN
        const approveProp1 = await authedFetch(
          `${server.url}/api/proposals/approve`,
          ownerAuth.cookie,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              proposal_id: prop1.proposal_id,
              approver_user_id: 'user_owner_default',
              approver_pin: '0000',
              reason: 'موافقة المالك في الاختبار',
            }),
          },
        );
        expect(approveProp1.status).toBe(200);
        const approvedJson = (await approveProp1.json()) as {
          proposal: {
            status: string;
            decided_by_user_id: string | null;
            decided_at: string | null;
            executed_audit_id: string | null;
          };
        };
        expect(approvedJson.proposal.status).toBe('executed');
        expect(approvedJson.proposal.decided_by_user_id).toBe('user_owner_default');
        expect(approvedJson.proposal.decided_at).toBeTruthy();
        expect(approvedJson.proposal.executed_audit_id).toBeTruthy();

        // Create second proposal & reject with reason
        const createProp2 = await authedFetch(`${server.url}/api/proposals/create`, ownerAuth.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            action_name: 'inventory.transfer.dispatch',
            summary_ar: 'مقترح تحويل تجريبي للرفض',
            payload: {
              from_warehouse_id: 'wh_central',
              to_warehouse_id: 'wh_nasr',
              items: [{ item_id: 'item_acc_cap_01', quantity_base_units: 1 }],
            },
          }),
        });
        expect(createProp2.status).toBe(200);
        const prop2 = (
          (await createProp2.json()) as { proposal: { proposal_id: string } }
        ).proposal;

        const rejectProp2 = await authedFetch(
          `${server.url}/api/proposals/reject`,
          ownerAuth.cookie,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              proposal_id: prop2.proposal_id,
              reason: 'الكمية غير مطلوبة حالياً',
            }),
          },
        );
        expect(rejectProp2.status).toBe(200);
        const rejectedJson = (await rejectProp2.json()) as {
          proposal: {
            status: string;
            decided_by_user_id: string | null;
            decided_at: string | null;
            decision_reason: string | null;
          };
        };
        expect(rejectedJson.proposal.status).toBe('rejected');
        expect(rejectedJson.proposal.decided_by_user_id).toBe('user_owner_default');
        expect(rejectedJson.proposal.decided_at).toBeTruthy();
        expect(rejectedJson.proposal.decision_reason).toBe('الكمية غير مطلوبة حالياً');
      } finally {
        await server.close();
        db.close();
      }
    },
  );
});
