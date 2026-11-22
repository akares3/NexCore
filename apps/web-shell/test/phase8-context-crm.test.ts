import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '@nexcore/database';
import { buildOwnerPwaViewModel, renderOwnerPwaHtml } from '@nexcore/owner-pwa';
import { computeCloudOwnerBranchSummary } from '@nexcore/sync-engine';
import { seedCairoDemoDatabase, startWebShellServer } from '@nexcore/web-shell';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

interface ContextConnection {
  type: string;
  id: string;
  label_ar: string;
  route: string;
  badge?: string;
  tone?: string;
}

interface ContextTimelineItem {
  id: string;
  timestamp: string;
  title_ar: string;
  detail_ar?: string;
  actor_name: string;
  override_by_name?: string;
  kind: string;
}

interface ContextResponse {
  ok: boolean;
  error?: string;
  doc_type?: string;
  doc_id?: string;
  connections?: ContextConnection[];
  timeline?: ContextTimelineItem[];
}

async function loginWithSession(
  baseUrl: string,
  body: { pin_code: string; user_id?: string },
): Promise<{ status: number; cookie: string }> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = /nexcore_sid=([^;]+)/.exec(setCookie);
  const cookie = match ? `nexcore_sid=${match[1]}` : '';
  return { status: res.status, cookie };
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

describe('Phase 8 Server Context API, Batch CRM Balance & Offline Espresso-Fiori Surfaces', () => {
  it(
    'P8-T02 & P8-T03: enforces RBAC + ledger redaction on /api/documents/:docType/:docId/context, serves SPA deep-links offline, and returns batch outstanding_balance_piasters on GET /api/customers',
    { timeout: 60000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p8-ctx-'));
      tempDirs.push(dir);
      const db = openDatabase({ dbPath: path.join(dir, 'p8-ctx.sqlite') });
      seedCairoDemoDatabase(db);

      const server = await startWebShellServer({
        db,
        backupDir: path.join(dir, 'backups'),
        host: '127.0.0.1',
        port: 0,
      });

      try {
        // 1. SPA deep-links must serve offline HTML without external CDN links
        for (const deepLink of ['/orders/ord_1', '/settings/plugins']) {
          const spaRes = await fetch(`${server.url}${deepLink}`);
          expect(spaRes.status).toBe(200);
          const spaHtml = await spaRes.text();
          expect(spaHtml).toContain('dir="rtl"');
          expect(spaHtml).not.toMatch(/https?:\/\//i);
        }

        // 2. Unauthenticated request must return 401
        const unauthRes = await fetch(`${server.url}/api/documents/order/ord_missing/context`);
        expect(unauthRes.status).toBe(401);

        // 3. Authenticate cashier (1234), manager (9988), and owner (0000)
        const cashierLogin = await loginWithSession(server.url, { pin_code: '1234' });
        expect(cashierLogin.status).toBe(200);

        const managerLogin = await loginWithSession(server.url, { pin_code: '9988' });
        expect(managerLogin.status).toBe(200);

        const ownerLogin = await loginWithSession(server.url, { pin_code: '0000' });
        expect(ownerLogin.status).toBe(200);

        // 4. Unknown docType -> 400 INVALID_DOC_TYPE, missing document -> 404 DOCUMENT_NOT_FOUND
        const badTypeRes = await authedFetch(
          `${server.url}/api/documents/unknown_kind/123/context`,
          ownerLogin.cookie,
        );
        expect(badTypeRes.status).toBe(400);
        const badTypeJson = (await badTypeRes.json()) as ContextResponse;
        expect(badTypeJson.error).toContain('INVALID_DOC_TYPE');

        const missingOrderRes = await authedFetch(
          `${server.url}/api/documents/order/ord_does_not_exist/context`,
          ownerLogin.cookie,
        );
        expect(missingOrderRes.status).toBe(404);
        const missingOrderJson = (await missingOrderRes.json()) as ContextResponse;
        expect(missingOrderJson.error).toContain('DOCUMENT_NOT_FOUND');

        // 5. Lookup seeded purchase invoice & its journal entry
        const purchaseRow = db
          .prepare('SELECT id, journal_entry_id FROM purchase_invoices LIMIT 1')
          .get() as unknown as { id: string; journal_entry_id: string };
        expect(purchaseRow.id).toBeTruthy();
        expect(purchaseRow.journal_entry_id).toBeTruthy();

        // Cashier receives 403 on purchase and journal_entry context
        const cashierPurchaseRes = await authedFetch(
          `${server.url}/api/documents/purchase/${purchaseRow.id}/context`,
          cashierLogin.cookie,
        );
        expect(cashierPurchaseRes.status).toBe(403);

        const cashierJeRes = await authedFetch(
          `${server.url}/api/documents/journal_entry/${purchaseRow.journal_entry_id}/context`,
          cashierLogin.cookie,
        );
        expect(cashierJeRes.status).toBe(403);

        // Owner/Manager receives full purchase & journal_entry context
        const ownerPurchaseRes = await authedFetch(
          `${server.url}/api/documents/purchase/${purchaseRow.id}/context`,
          ownerLogin.cookie,
        );
        expect(ownerPurchaseRes.status).toBe(200);
        const ownerPurchaseJson = (await ownerPurchaseRes.json()) as ContextResponse;
        expect(ownerPurchaseJson.connections?.some((c) => c.type === 'supplier')).toBe(true);
        expect(ownerPurchaseJson.connections?.some((c) => c.type === 'warehouse')).toBe(true);
        expect(ownerPurchaseJson.connections?.some((c) => c.type === 'journal_entry')).toBe(true);
        expect((ownerPurchaseJson.timeline ?? []).length).toBeGreaterThan(0);

        const ownerJeRes = await authedFetch(
          `${server.url}/api/documents/journal_entry/${purchaseRow.journal_entry_id}/context`,
          ownerLogin.cookie,
        );
        expect(ownerJeRes.status).toBe(200);
        const ownerJeJson = (await ownerJeRes.json()) as ContextResponse;
        expect(
          ownerJeJson.connections?.some(
            (c) => c.type === 'purchase' && c.id === purchaseRow.id,
          ),
        ).toBe(true);

        // 6. Create shift + completed order + partial/credit order for customer to test order context & batch balance
        const customersRes = await authedFetch(`${server.url}/api/customers`, cashierLogin.cookie);
        expect(customersRes.status).toBe(200);
        const initialCustomersJson = (await customersRes.json()) as {
          ok: boolean;
          customers: Array<{
            id: string;
            name: string;
            outstanding_balance_piasters: number;
            refunded_orders_count: number;
          }>;
        };
        expect(initialCustomersJson.customers.length).toBeGreaterThanOrEqual(2);
        const targetCustomer = initialCustomersJson.customers[0];
        expect(targetCustomer).toBeDefined();
        const customerId = targetCustomer?.id ?? '';

        const shiftRes = await authedFetch(`${server.url}/api/action`, cashierLogin.cookie, {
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
        expect(shiftRes.status).toBe(200);
        const shiftJson = (await shiftRes.json()) as { result: { data: { shift_id: string } } };
        const shiftId = shiftJson.result.data.shift_id;

        // Completed order (paid in full -> 0 due, creates GL journal_entries)
        const ord1Res = await authedFetch(`${server.url}/api/action`, cashierLogin.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.order.create',
            payload: {
              branch_id: 'branch_br1',
              shift_id: shiftId,
              order_type: 'takeaway',
              customer_id: customerId,
            },
            device_id: 'device_srv_br1',
          }),
        });
        expect(ord1Res.status).toBe(200);
        const ord1Id = ((await ord1Res.json()) as { result: { data: { order_id: string } } }).result
          .data.order_id;

        const add1Res = await authedFetch(`${server.url}/api/action`, cashierLogin.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.order.addItems',
            payload: {
              order_id: ord1Id,
              items: [{ item_id: 'item_tee_blk_l', quantity: 1 }],
            },
            device_id: 'device_srv_br1',
          }),
        });
        expect(add1Res.status).toBe(200);
        const ord1Total = ((await add1Res.json()) as { result: { data: { total_piasters: number } } })
          .result.data.total_piasters;

        const pay1Res = await authedFetch(`${server.url}/api/action`, cashierLogin.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.order.payAndComplete',
            payload: {
              order_id: ord1Id,
              payments: [{ payment_method: 'cash', amount_piasters: ord1Total }],
            },
            device_id: 'device_srv_br1',
          }),
        });
        expect(pay1Res.status).toBe(200);

        // Cashier sees order context WITHOUT journal_entry connections
        const cashierOrderCtxRes = await authedFetch(
          `${server.url}/api/documents/order/${ord1Id}/context`,
          cashierLogin.cookie,
        );
        expect(cashierOrderCtxRes.status).toBe(200);
        const cashierOrderCtx = (await cashierOrderCtxRes.json()) as ContextResponse;
        expect(cashierOrderCtx.connections?.some((c) => c.type === 'shift')).toBe(true);
        expect(cashierOrderCtx.connections?.some((c) => c.type === 'customer')).toBe(true);
        expect(cashierOrderCtx.connections?.some((c) => c.type === 'journal_entry')).toBe(false);

        // Manager/Owner sees full order context WITH journal_entry connections + audit_logs timeline
        const managerOrderCtxRes = await authedFetch(
          `${server.url}/api/documents/order/${ord1Id}/context`,
          managerLogin.cookie,
        );
        expect(managerOrderCtxRes.status).toBe(200);
        const managerOrderCtx = (await managerOrderCtxRes.json()) as ContextResponse;
        expect(managerOrderCtx.connections?.some((c) => c.type === 'journal_entry')).toBe(true);
        expect(
          managerOrderCtx.timeline?.some((t) => t.kind === 'audit' && t.actor_name.length > 0),
        ).toBe(true);

        // Verify sanitized customer context (zero raw HMAC or pin hashes)
        const custCtxRes = await authedFetch(
          `${server.url}/api/documents/customer/${customerId}/context`,
          cashierLogin.cookie,
        );
        expect(custCtxRes.status).toBe(200);
        const custCtxRaw = await custCtxRes.text();
        expect(custCtxRaw).not.toContain('phone_search_hmac');
        expect(custCtxRaw).not.toContain('pin_code_hash');
        const custCtx = JSON.parse(custCtxRaw) as ContextResponse;
        expect(custCtx.connections?.some((c) => c.type === 'order' && c.id === ord1Id)).toBe(true);
        expect((custCtx.timeline ?? []).length).toBeGreaterThan(0);

        // 7. Create an open unpaid order with amount_due_piasters > 0 and verify GET /api/customers batch balance
        const ord2Res = await authedFetch(`${server.url}/api/action`, cashierLogin.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.order.create',
            payload: {
              branch_id: 'branch_br1',
              shift_id: shiftId,
              order_type: 'takeaway',
              customer_id: customerId,
            },
            device_id: 'device_srv_br1',
          }),
        });
        expect(ord2Res.status).toBe(200);
        const ord2Id = ((await ord2Res.json()) as { result: { data: { order_id: string } } }).result
          .data.order_id;

        const add2Res = await authedFetch(`${server.url}/api/action`, cashierLogin.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'pos.order.addItems',
            payload: {
              order_id: ord2Id,
              items: [{ item_id: 'item_acc_cap_01', quantity: 2 }],
            },
            device_id: 'device_srv_br1',
          }),
        });
        expect(add2Res.status).toBe(200);
        const ord2Total = ((await add2Res.json()) as { result: { data: { total_piasters: number } } })
          .result.data.total_piasters;
        expect(ord2Total).toBeGreaterThan(0);

        const updatedCustomersRes = await authedFetch(
          `${server.url}/api/customers`,
          cashierLogin.cookie,
        );
        expect(updatedCustomersRes.status).toBe(200);
        const updatedCustomersJson = (await updatedCustomersRes.json()) as {
          ok: boolean;
          customers: Array<{
            id: string;
            outstanding_balance_piasters: number;
            refunded_orders_count: number;
          }>;
        };
        const matchedCustomer = updatedCustomersJson.customers.find((c) => c.id === customerId);
        expect(matchedCustomer).toBeDefined();
        expect(Number.isInteger(matchedCustomer?.outstanding_balance_piasters)).toBe(true);
        expect(matchedCustomer?.outstanding_balance_piasters).toBe(ord2Total);
        expect(Number.isInteger(matchedCustomer?.refunded_orders_count)).toBe(true);

        // 8. Dispatch transfer & verify /api/documents/transfer/:id/context redaction
        const trfRes = await authedFetch(`${server.url}/api/action`, ownerLogin.cookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'inventory.transfer.dispatch',
            payload: {
              from_warehouse_id: 'wh_central',
              to_warehouse_id: 'wh_nasr',
              items: [{ item_id: 'item_tee_blk_l', quantity_base_units: 2 }],
              notes: 'تحويل تجريبي',
            },
            device_id: 'device_srv_br1',
          }),
        });
        expect(trfRes.status).toBe(200);
        const trfId = ((await trfRes.json()) as { result: { data: { transfer_id: string } } })
          .result.data.transfer_id;

        const cashierTrfCtxRes = await authedFetch(
          `${server.url}/api/documents/transfer/${trfId}/context`,
          cashierLogin.cookie,
        );
        expect(cashierTrfCtxRes.status).toBe(200);
        const cashierTrfCtx = (await cashierTrfCtxRes.json()) as ContextResponse;
        expect(cashierTrfCtx.connections?.some((c) => c.type === 'warehouse')).toBe(true);
        expect(cashierTrfCtx.connections?.some((c) => c.type === 'journal_entry')).toBe(false);
      } finally {
        await server.close();
        db.close();
      }
    },
  );

  it('P8-T05: renders offline Espresso-Fiori Light & Dark tokens in Owner PWA and Desktop UI with zero external CDNs', () => {
    const emptySummary = computeCloudOwnerBranchSummary([], 'branch_br1');
    const pwaHtml = renderOwnerPwaHtml(
      buildOwnerPwaViewModel({
        cloudRecords: [],
        branchId: 'branch_br1',
        branchName: 'فرع المعادي',
        generatedAt: '2026-11-22T00:00:00Z',
      }),
    );

    expect(emptySummary.branch_id).toBe('branch_br1');
    expect(pwaHtml).toContain('#f8f8f8');
    expect(pwaHtml).toContain('#101419');
    expect(pwaHtml).toContain('prefers-color-scheme: dark');
    expect(pwaHtml).toContain('44px');
    expect(pwaHtml).toContain('Cairo');
    expect(pwaHtml).toContain('tabular-nums');
    expect(pwaHtml).not.toMatch(/https?:\/\//i);

    const desktopHtmlPath = path.resolve(process.cwd(), 'apps/desktop/src/ui/index.html');
    const desktopHtml = fs.readFileSync(desktopHtmlPath, 'utf8');
    expect(desktopHtml).toContain('#f8f8f8');
    expect(desktopHtml).toContain('#101419');
    expect(desktopHtml).toContain('prefers-color-scheme: dark');
    expect(desktopHtml).toContain('44px');
    expect(desktopHtml).toContain('Cairo');
    expect(desktopHtml).not.toMatch(/https?:\/\//i);

    for (const requiredId of [
      'cashier-id',
      'opening-float',
      'shift-id',
      'counted-cash',
      'order-type',
      'order-id',
      'item-id',
      'pay-amount',
      'action-log',
      'connection-status',
    ]) {
      expect(desktopHtml).toContain(`id="${requiredId}"`);
    }
    expect(desktopHtml).toContain('window.nexcoreBridge');
  });
});
