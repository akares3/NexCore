import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '@nexcore/database';
import { seedCairoDemoDatabase, startWebShellServer } from '@nexcore/web-shell';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Milestone 2: Enterprise Web Shell, Local Branch Server & Cairo Multi-Branch Demo', () => {
  it(
    'serves minimalist RTL shell, enforces Argon2id PIN login, switches vertical plugins live, syncs POS->Stock->CRM->Owner parity, and executes PIN-approved NexPilot proposals',
    { timeout: 30000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-m2-'));
      tempDirs.push(dir);
      const db = openDatabase({ dbPath: path.join(dir, 'cairo-demo.sqlite') });
      seedCairoDemoDatabase(db);

      // Re-running seed must remain cleanly idempotent
      const secondSeed = seedCairoDemoDatabase(db);
      expect(secondSeed.already_seeded).toBe(true);

      const server = await startWebShellServer({ db, host: '127.0.0.1', port: 0 });
      try {
        // 1. Static Minimalist UI Assets (HTTP 200, offline-clean)
        const htmlRes = await fetch(`${server.url}/`);
        expect(htmlRes.status).toBe(200);
        const htmlText = await htmlRes.text();
        expect(htmlText).toContain('dir="rtl"');
        expect(htmlText).not.toMatch(/https?:\/\//i);

        const cssRes = await fetch(`${server.url}/assets/styles.css`);
        expect(cssRes.status).toBe(200);

        const jsRes = await fetch(`${server.url}/assets/app.js`);
        expect(jsRes.status).toBe(200);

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
            active_preset: string;
            ui_slots: Array<{ route?: string }>;
            stock_matrix: { warehouses: unknown[]; items: unknown[] };
            proposals: Array<{ proposal_id: string; status: string }>;
          };
        };
        expect(bootJson.data.active_preset).toBe('retail');
        expect(bootJson.data.stock_matrix.warehouses.length).toBe(3);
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
});
