import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import '@nexcore/accounting';
import '@nexcore/pos';
import { executeRegisteredAction } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  CloudSyncEngine,
  InMemoryCloudSyncTransport,
  captureBranchOperationsToSyncOutbox,
  computeLocalOwnerBranchSummary,
  verifyOwnerDashboardParity,
} from '@nexcore/sync-engine';
import { buildOwnerPwaViewModel, renderOwnerPwaHtml } from '@nexcore/owner-pwa';

const tempDirs: string[] = [];

function execAction<TData>(
  db: ReturnType<typeof openDatabase>,
  actionName: string,
  payload: Record<string, unknown>,
  idempotencyKey: string,
): TData {
  const result = executeRegisteredAction(actionName, payload, {
    db,
    actorType: 'user',
    actorId: 'user_cashier_1',
    deviceId: 'device_srv_br1',
    idempotencyKey,
  });
  return result.data as TData;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Owner Mobile PWA read-only view & offline bundle', () => {
  it('renders RTL offline Owner PWA view-model with exact-piaster cloud parity and valid static PWA assets', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-owner-pwa-'));
    tempDirs.push(dir);
    const db = openDatabase({ dbPath: path.join(dir, 'owner-pwa.sqlite') });

    try {
      applySchemaAndSeeds(db);
      db.prepare(
        `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
         VALUES ('user_cashier_1', 'org_default', 'branch_br1', 'Cashier One', 'pin_csh', 'role_cashier', 1, '2026-01-01T00:00:00Z')`,
      ).run();
      db.prepare(
        `INSERT INTO items (
          id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
          conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
          prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
        ) VALUES (
          'item_wrap', 'WRP-01', 'Chicken Wrap', 'cat_default', 'ready_item', 'piece', 'piece',
          1, 2000000, 5700, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z'
        )`,
      ).run();

      const shiftRes = execAction<{ shift_id: string }>(
        db,
        'pos.shift.open',
        {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_cashier_1',
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 15000,
        },
        'pwa-sh-open',
      );

      const ordRes = execAction<{ order_id: string }>(
        db,
        'pos.order.create',
        {
          branch_id: 'branch_br1',
          shift_id: shiftRes.shift_id,
          order_type: 'takeaway',
        },
        'pwa-ord-1',
      );

      execAction(
        db,
        'pos.order.addItems',
        {
          order_id: ordRes.order_id,
          items: [{ item_id: 'item_wrap', quantity: 1 }],
        },
        'pwa-add-1',
      );

      execAction(
        db,
        'pos.order.payAndComplete',
        {
          order_id: ordRes.order_id,
          payments: [{ payment_method: 'card', amount_piasters: 5700 }],
        },
        'pwa-pay-1',
      );

      captureBranchOperationsToSyncOutbox(db, {
        branchId: 'branch_br1',
        deviceId: 'device_srv_br1',
      });

      const transport = new InMemoryCloudSyncTransport();
      const engine = new CloudSyncEngine({ db, transport });
      await engine.syncOnce();

      const local = computeLocalOwnerBranchSummary(db, 'branch_br1');
      const model = buildOwnerPwaViewModel({
        cloudRecords: transport.getRecords(),
        branchId: 'branch_br1',
        branchName: 'الفرع الرئيسي — المعادي',
        generatedAt: '2026-04-10T22:00:00Z',
      });
      const parity = verifyOwnerDashboardParity(local, model.summary);
      expect(parity.ok).toBe(true);
      expect(parity.mismatches).toEqual([]);

      const modelWithParity = buildOwnerPwaViewModel({
        cloudRecords: transport.getRecords(),
        branchId: 'branch_br1',
        branchName: 'الفرع الرئيسي — المعادي',
        parity,
        generatedAt: '2026-04-10T22:00:00Z',
      });

      expect(modelWithParity.formatted.completed_sales_egp).toBe('57.00 EGP');
      expect(modelWithParity.formatted.expected_cash_egp).toBe('150.00 EGP');
      expect(modelWithParity.formatted.expected_card_egp).toBe('57.00 EGP');
      expect(modelWithParity.formatted.vat_output_egp).toBe('7.00 EGP');

      const html = renderOwnerPwaHtml(modelWithParity);
      expect(html).toContain('dir="rtl"');
      expect(html).toContain('تطابق كامل بالقرش (0 قرش فرق)');
      expect(html).toContain('57.00 EGP');
      expect(html).not.toMatch(/https?:\/\//i);

      const publicDir = path.resolve(process.cwd(), 'apps/owner-pwa/public');
      const manifest = JSON.parse(
        fs.readFileSync(path.join(publicDir, 'manifest.webmanifest'), 'utf8'),
      ) as { display: string; dir: string; lang: string };
      expect(manifest.display).toBe('standalone');
      expect(manifest.dir).toBe('rtl');
      expect(manifest.lang).toBe('ar-EG');

      const swJs = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');
      expect(swJs).toContain('nexcore-owner-pwa-v1');

      const staticHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
      expect(staticHtml).toContain('serviceWorker');
      expect(staticHtml).not.toMatch(/https?:\/\//i);
    } finally {
      db.close();
    }
  });
});
