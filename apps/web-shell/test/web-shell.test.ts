import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Milestone 2+: Enterprise React ERP Web Shell, Full Day-1 Lifecycle & Cairo Demo', () => {
  it(
    'serves compiled offline React/Vite RTL bundle, enforces Argon2id PIN login, switches vertical plugins live, syncs POS->Stock->CRM->Owner parity, and executes PIN-approved NexPilot proposals',
    { timeout: 30000 },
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

        // 2. Real Argon2id PIN authentication (wrong PIN fails with 401, 1234 succeeds)
        const badLogin = await fetch(`${server.url}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin_code: '9999' }),
        });
        expect(badLogin.status).toBe(401);

        const goodLogin = await fetch(`${server.url}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin_code: '1234' }),
        });
        expect(goodLogin.status).toBe(200);
        const loginJson = (await goodLogin.json()) as {
          ok: boolean;
          user: { id: string; role_code: string };
        };
        expect(loginJson.ok).toBe(true);
        expect(loginJson.user.id).toBe('user_cashier_1');
        expect(loginJson.user.role_code).toBe('cashier');

        // 3. Bootstrap & Vertical Preset switching (retail vs fnb)
        const bootRes = await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`);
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

        const switchFnb = await fetch(`${server.url}/api/plugins/preset`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ branch_id: 'branch_br1', preset: 'fnb' }),
        });
        const fnbJson = (await switchFnb.json()) as {
          ok: boolean;
          active_preset: string;
          ui_slots: Array<{ route?: string }>;
        };
        expect(fnbJson.active_preset).toBe('fnb');
        expect(fnbJson.ui_slots.some((s) => s.route === '/kds')).toBe(true);

        await fetch(`${server.url}/api/plugins/preset`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ branch_id: 'branch_br1', preset: 'retail' }),
        });

        // 4. End-to-End POS Sale over HTTP: CRM Lookup -> Shift Open -> Create Order -> Add Items -> Price Lock Check -> Pay -> Owner Parity & Stock Deduction
        const callAction = async <T>(
          action: string,
          payload: Record<string, unknown>,
          expectedStatus = 200,
        ): Promise<{ ok: boolean; error?: string; result?: { data: T } }> => {
          const r = await fetch(`${server.url}/api/action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action,
              payload,
              actor_id: 'user_cashier_1',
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

        // Verify NexPulse Cloud Sync + Exact Piaster & Branch Stock Matrix Parity
        const ownerRes = await fetch(`${server.url}/api/owner/summary?branch_id=branch_br1`);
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

        // Maadi stock for item_tee_blk_l must drop cleanly from 12 -> 10 after selling 2 pieces
        const teeRow = ownerJson.stock_matrix.items.find((i) => i.item_id === 'item_tee_blk_l');
        const maadiCell = teeRow?.by_warehouse.find((w) => w.warehouse_id === 'wh_br1_main');
        expect(maadiCell?.on_hand_base_units).toBe(10);

        // 5. Approve seeded NexPilot AI Proposal with Manager PIN 9988
        const proposalId = bootJson.data.proposals[0]?.proposal_id ?? '';
        const approveRes = await fetch(`${server.url}/api/proposals/approve`, {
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
    { timeout: 30000 },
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
        // 1. Fresh company starts completely empty of demo items/suppliers
        const initBoot = (await (
          await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`)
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

        // 2. Owner PIN 0000 login works cleanly
        const ownerLogin = await fetch(`${server.url}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin_code: '0000' }),
        });
        expect(ownerLogin.status).toBe(200);

        // 3. Create Branch #2 + Extra Warehouse + Category + Product (with opening qty 4)
        const brRes = (await (
          await fetch(`${server.url}/api/branches/setup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'فرع الزمالك',
              code: 'BR-ZMK',
              address: 'الزمالك، القاهرة',
              actor_id: 'user_owner_default',
            }),
          })
        ).json()) as { ok: boolean; branch: { id: string }; warehouse_id: string };
        expect(brRes.ok).toBe(true);
        expect(brRes.branch.id).toBeTruthy();

        const whRes = (await (
          await fetch(`${server.url}/api/warehouses`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ branch_id: 'branch_br1', name: 'مخزن الفائض' }),
          })
        ).json()) as { ok: boolean; warehouse: { id: string } };
        expect(whRes.ok).toBe(true);

        const catRes = (await (
          await fetch(`${server.url}/api/categories`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'ملابس صيفية' }),
          })
        ).json()) as { ok: boolean; category: { id: string } };
        expect(catRes.ok).toBe(true);

        const itemRes = (await (
          await fetch(`${server.url}/api/items/create`, {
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
              actor_id: 'user_owner_default',
            }),
          })
        ).json()) as { ok: boolean; item: { id: string } };
        expect(itemRes.ok).toBe(true);
        const itemId = itemRes.item.id;

        const editRes = await fetch(`${server.url}/api/items/${encodeURIComponent(itemId)}`, {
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
        });
        expect(editRes.status).toBe(200);

        // 4. Create Supplier + Record Purchase Invoice (+6 qty, net 120,000 + VAT 16,800 = 136,800 piasters)
        const supRes = (await (
          await fetch(`${server.url}/api/action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'inventory.supplier.create',
              payload: { name: 'مصنع القاهرة للنسيج', phone: '01099988877' },
              actor_id: 'user_owner_default',
              device_id: 'device_srv_br1',
            }),
          })
        ).json()) as { ok: boolean; result: { data: { id: string } } };
        const supplierId = supRes.result.data.id;

        const purchRes = (await (
          await fetch(`${server.url}/api/purchases/record`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              warehouse_id: 'wh_br1_main',
              supplier_id: supplierId,
              invoice_number: 'INV-FRESH-101',
              invoice_date: '2026-11-22',
              actor_id: 'user_owner_default',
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

        // Settle the supplier invoice from main_safe
        const settleRes = (await (
          await fetch(`${server.url}/api/purchases/settle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              purchase_invoice_id: purchRes.purchase.purchase_invoice_id,
              amount_piasters: 136800,
              paid_from_account_role: 'main_safe',
              actor_id: 'user_owner_default',
              device_id: 'device_srv_br1',
            }),
          })
        ).json()) as { ok: boolean; settlement: { status: string } };
        expect(settleRes.ok).toBe(true);
        expect(settleRes.settlement.status).toBe('paid');

        // Verify opening 4 + purchased 6 = 10 pcs on hand
        const afterPurchaseBoot = (await (
          await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`)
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
            await fetch(`${server.url}/api/action`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action,
                payload,
                actor_id: 'user_owner_default',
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
          await fetch(`${server.url}/api/orders?branch_id=branch_br1`)
        ).json()) as { ok: boolean; orders: Array<{ id: string; status: string }> };
        expect(ordersJson.orders.some((o) => o.id === ord.order_id && o.status === 'completed')).toBe(
          true,
        );

        // Refund with restock = 1
        await callOwnerAction('pos.order.refund', {
          order_id: ord.order_id,
          amount_piasters: 110000,
          restock: 1,
          reason: 'إلغاء ومرتجع كامل للمخزون',
          approved_by_user_id: 'user_owner_default',
        });

        const afterRefundBoot = (await (
          await fetch(`${server.url}/api/bootstrap?branch_id=branch_br1`)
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
          await fetch(
            `${server.url}/api/accounting/overview?branch_id=branch_br1&from_date=2026-01-01&to_date=${today}&year=2026&month=11`,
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

        const xlsxRes = await fetch(
          `${server.url}/api/accounting/export?branch_id=branch_br1&from_date=2026-01-01&to_date=${today}&format=xlsx`,
        );
        expect(xlsxRes.status).toBe(200);
        const xlsxBytes = new Uint8Array(await xlsxRes.arrayBuffer());
        // Valid OOXML ZIP header 'PK' (0x50 0x4B)
        expect(xlsxBytes[0]).toBe(0x50);
        expect(xlsxBytes[1]).toBe(0x4b);

        const csvRes = await fetch(
          `${server.url}/api/accounting/export?branch_id=branch_br1&from_date=2026-01-01&to_date=${today}&format=csv`,
        );
        expect(csvRes.status).toBe(200);
        const csvText = await csvRes.text();
        expect(csvText).toContain('entry_number');

        const backupRes = (await (
          await fetch(`${server.url}/api/backups/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              branch_id: 'branch_br1',
              backup_type: 'daily_encrypted',
              actor_id: 'user_owner_default',
            }),
          })
        ).json()) as { ok: boolean };
        expect(backupRes.ok).toBe(true);

        const backupsList = (await (
          await fetch(`${server.url}/api/backups?branch_id=branch_br1`)
        ).json()) as {
          ok: boolean;
          backups: Array<{ encryption_verified: number }>;
        };
        expect(backupsList.backups.length).toBe(1);
        expect(backupsList.backups[0]?.encryption_verified).toBe(1);

        // 7. System Reset to Demo restores Cairo Studio cleanly
        const resetDemo = (await (
          await fetch(`${server.url}/api/system/reset`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'demo' }),
          })
        ).json()) as {
          ok: boolean;
          mode: string;
          bootstrap: {
            data_mode: string;
            stock_matrix: { items: unknown[] };
          };
        };
        expect(resetDemo.ok).toBe(true);
        expect(resetDemo.mode).toBe('demo');
        expect(resetDemo.bootstrap.data_mode).toBe('demo');
        expect(resetDemo.bootstrap.stock_matrix.items.length).toBe(11);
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
