import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  DesktopCashierController,
  InMemoryPrintTransport,
  ThermalPrintWorker,
  getCashierScreenDescriptor,
  recoverStuckPrintJobs,
} from '@nexcore/desktop';

const tempDirs: string[] = [];

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p5-t01-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase({ dbPath });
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
      'item_coffee', 'COF-01', 'Americano', 'cat_default', 'ready_item', 'piece', 'piece',
      1, 1000000, 5700, 'bar', 1, 0, 1, '2026-01-01T00:00:00Z'
    )`,
  ).run();

  return db;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('P5-T01: Desktop cashier shell, ESC/POS ThermalPrintWorker & idempotent stuck job recovery', () => {
  it('P5-T01: claims queued jobs with printing_started_at, marks printed once, recovers only stale printing jobs without duplication, and verifies thin cashier controller', async () => {
    const db = createTestEnv();
    try {
      const descriptor = getCashierScreenDescriptor();
      expect(descriptor.locale).toBe('ar-EG');
      expect(descriptor.actions).toContain('pos.order.payAndComplete');

      const controller = new DesktopCashierController({
        db,
        actorId: 'user_cashier_1',
        deviceId: 'device_srv_br1',
      });

      const shift = controller.openShift({
        branchId: 'branch_br1',
        cashierUserId: 'user_cashier_1',
        taxPolicyId: 'tax_policy_br1_v1',
        openingFloatPiasters: 10000,
        idempotencyKey: 'p5-sh-open',
      });

      const ord = controller.createOrder({
        branchId: 'branch_br1',
        shiftId: shift.data.shift_id,
        orderType: 'takeaway',
        idempotencyKey: 'p5-ord-1',
      });

      const added = controller.addOrderItems({
        orderId: ord.data.order_id,
        items: [{ item_id: 'item_coffee', quantity: 1 }],
        idempotencyKey: 'p5-add-1',
      });

      controller.fireOrderItems({
        orderId: ord.data.order_id,
        orderItemIds: added.data.added_order_item_ids,
        idempotencyKey: 'p5-fire-1',
      });

      controller.payAndComplete({
        orderId: ord.data.order_id,
        payments: [{ payment_method: 'cash', amount_piasters: 5700 }],
        idempotencyKey: 'p5-pay-1',
      });

      const transport = new InMemoryPrintTransport();
      const worker = new ThermalPrintWorker({
        db,
        transport,
        staleThresholdMs: 60_000,
        maxAttempts: 3,
      });

      const baseMs = Date.parse('2026-05-01T10:00:00.000Z');
      const tick1 = await worker.tick(baseMs);
      expect(tick1.claimed).toBe(2); // prep_ticket + receipt
      expect(tick1.printed).toBe(2);
      expect(transport.deliveries).toHaveLength(2);
      expect(transport.deliveries[0]?.payloadBytes.subarray(0, 2)).toEqual(Buffer.from([0x1b, 0x40]));

      // Printed jobs must never be re-printed on subsequent ticks
      const tick2 = await worker.tick(baseMs + 10_000);
      expect(tick2.claimed).toBe(0);
      expect(tick2.printed).toBe(0);
      expect(transport.deliveries).toHaveLength(2);

      const printedRows = db
        .prepare("SELECT status, printing_started_at, printed_at FROM print_jobs WHERE status = 'printed'")
        .all() as Array<{ status: string; printing_started_at: string | null; printed_at: string | null }>;
      expect(printedRows).toHaveLength(2);
      expect(printedRows.every((r) => r.printing_started_at !== null && r.printed_at !== null)).toBe(
        true,
      );

      // Simulate crash recovery: insert 1 stale 'printing' job (180s old) and 1 recent active 'printing' job (10s old)
      const nowMs = Date.parse('2026-05-01T10:05:00.000Z');
      const staleStartedAt = new Date(nowMs - 180_000).toISOString();
      const freshStartedAt = new Date(nowMs - 10_000).toISOString();

      db.prepare(
        `INSERT INTO print_jobs (
          id, order_id, round_number, printer_name, document_type, payload_json,
          status, attempts, idempotency_key, created_by, printing_started_at, created_at
        ) VALUES
          ('prt_stale_crash', ?, 10, 'receipt_printer_1', 'reprint', '{"job":"stale"}', 'printing', 1, 'idem_stale_1', 'user_cashier_1', ?, ?),
          ('prt_fresh_active', ?, 11, 'receipt_printer_1', 'reprint', '{"job":"fresh"}', 'printing', 1, 'idem_fresh_1', 'user_cashier_1', ?, ?)`,
      ).run(
        ord.data.order_id,
        staleStartedAt,
        staleStartedAt,
        ord.data.order_id,
        freshStartedAt,
        freshStartedAt,
      );

      const totalCountBefore = (
        db.prepare('SELECT COUNT(*) AS cnt FROM print_jobs').get() as { cnt: number }
      ).cnt;
      expect(totalCountBefore).toBe(4);

      // Idempotent recovery run #1: resets ONLY prt_stale_crash to 'queued'
      const rec1 = recoverStuckPrintJobs(db, 60_000, nowMs);
      expect(rec1.recoveredCount).toBe(1);
      expect(rec1.recoveredJobIds).toEqual(['prt_stale_crash']);

      // Idempotent recovery run #2: zero additional changes and zero duplicates
      const rec2 = recoverStuckPrintJobs(db, 60_000, nowMs);
      expect(rec2.recoveredCount).toBe(0);
      expect(rec2.recoveredJobIds).toEqual([]);

      const totalCountAfter = (
        db.prepare('SELECT COUNT(*) AS cnt FROM print_jobs').get() as { cnt: number }
      ).cnt;
      expect(totalCountAfter).toBe(4);

      const freshStillPrinting = db
        .prepare("SELECT status, printing_started_at FROM print_jobs WHERE id = 'prt_fresh_active'")
        .get() as { status: string; printing_started_at: string | null };
      expect(freshStillPrinting.status).toBe('printing');
      expect(freshStillPrinting.printing_started_at).toBe(freshStartedAt);

      // Next worker tick prints ONLY the recovered job once
      const tick3 = await worker.tick(nowMs + 5000);
      expect(tick3.claimed).toBe(1);
      expect(tick3.printed).toBe(1);
      expect(transport.deliveries).toHaveLength(3);
      expect(transport.deliveries[2]?.jobId).toBe('prt_stale_crash');

      // Retry + fail path test on simulated printer error
      db.prepare(
        `INSERT INTO print_jobs (
          id, order_id, round_number, printer_name, document_type, payload_json,
          status, attempts, idempotency_key, created_by, created_at
        ) VALUES (
          'prt_flaky', ?, 12, 'receipt_printer_1', 'reprint', '{"job":"flaky"}', 'queued', 0, 'idem_flaky', 'user_cashier_1', ?
        )`,
      ).run(ord.data.order_id, new Date(nowMs).toISOString());

      transport.failNextAttemptForJob('prt_flaky');
      const retryTick = await worker.tick(nowMs + 6000);
      expect(retryTick.retried).toBe(1);
      expect(retryTick.printed).toBe(0);

      const successRetryTick = await worker.tick(nowMs + 7000);
      expect(successRetryTick.printed).toBe(1);
      expect(transport.deliveries).toHaveLength(4);

      // Close shift cleanly via thin desktop controller
      const closed = controller.closeShiftBlind({
        shiftId: shift.data.shift_id,
        countedCashPiasters: 15700,
        countedDenominationsJson: JSON.stringify([
          { denomination_piasters: 10000, count: 1 },
          { denomination_piasters: 5000, count: 1 },
          { denomination_piasters: 500, count: 1 },
          { denomination_piasters: 200, count: 1 },
        ]),
        idempotencyKey: 'p5-close',
      });
      expect(closed.data.status).toBe('closed');
      expect(closed.data.variance_cash_piasters).toBe(0);
    } finally {
      db.close();
    }
  });
});
