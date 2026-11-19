import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { executeRegisteredAction } from './define-action.js';

export interface PosBenchmarkResult {
  ok: boolean;
  action: 'pos.order.payAndComplete';
  count: number;
  p50_ms: number;
  p95_ms: number;
  min_ms: number;
  max_ms: number;
  mean_ms: number;
  threshold_ms: number;
}

async function loadBuiltModules(): Promise<void> {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const entrypoints = [
    path.resolve(currentDir, '../../../modules/inventory/dist/index.js'),
    path.resolve(currentDir, '../../../modules/accounting/dist/index.js'),
    path.resolve(currentDir, '../../../modules/pos/dist/index.js'),
  ];
  for (const entry of entrypoints) {
    if (!fs.existsSync(entry)) {
      throw new Error(`Missing built workspace module for bench:pos: ${entry} (run pnpm build first)`);
    }
    await import(pathToFileURL(entry).href);
  }
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Executes a real 300-order POS payment benchmark measuring P50 and P95 latency
 * of `pos.order.payAndComplete` against an isolated temporary SQLite database.
 */
export async function runPosBenchmark(orderCount = 300): Promise<PosBenchmarkResult> {
  if (!Number.isInteger(orderCount) || orderCount < 300) {
    throw new Error(`POS benchmark requires at least 300 orders, got ${orderCount}`);
  }

  await loadBuiltModules();

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-bench-pos-'));
  const dbPath = path.join(tempDir, 'bench.sqlite');
  const db = openDatabase({ dbPath });

  try {
    applySchemaAndSeeds(db);

    db.prepare(
      `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
       VALUES
         ('user_bench_mgr', 'org_default', 'branch_br1', 'Bench Manager', 'pin_mgr', 'role_manager', 1, '2026-01-01T00:00:00Z'),
         ('user_bench_csh', 'org_default', 'branch_br1', 'Bench Cashier', 'pin_csh', 'role_cashier', 1, '2026-01-01T00:00:00Z')`,
    ).run();

    db.prepare(
      `INSERT INTO items (
        id, sku, name, category_id, item_type, base_unit, purchase_unit_name,
        conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
        prep_station, vat_applicable, auto_86_on_zero_stock, is_active, created_at
      ) VALUES (
        'item_bench_latte', 'BENCH-01', 'Bench Latte', 'cat_default', 'ready_item', 'piece', 'piece',
        1, 1500000, 11400, 'bar', 1, 0, 1, '2026-01-01T00:00:00Z'
      )`,
    ).run();

    const shiftRes = executeRegisteredAction(
      'pos.shift.open',
      {
        branch_id: 'branch_br1',
        device_id: 'device_srv_br1',
        cashier_user_id: 'user_bench_csh',
        tax_policy_id: 'tax_policy_br1_v1',
        opening_float_piasters: 10000,
      },
      {
        db,
        actorType: 'user',
        actorId: 'user_bench_csh',
        deviceId: 'device_srv_br1',
        idempotencyKey: `bench_shift_${crypto.randomUUID()}`,
      },
    );
    const shiftData = shiftRes.data as { shift_id: string };
    const shiftId = shiftData.shift_id;

    const samplesMs: number[] = [];

    for (let i = 0; i < orderCount; i += 1) {
      const created = executeRegisteredAction(
        'pos.order.create',
        {
          branch_id: 'branch_br1',
          shift_id: shiftId,
          order_type: 'takeaway',
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_bench_csh',
          deviceId: 'device_srv_br1',
          idempotencyKey: `bench_ord_${i}`,
        },
      );
      const orderId = (created.data as { order_id: string }).order_id;

      executeRegisteredAction(
        'pos.order.addItems',
        {
          order_id: orderId,
          items: [{ item_id: 'item_bench_latte', quantity: 1 }],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_bench_csh',
          deviceId: 'device_srv_br1',
          idempotencyKey: `bench_add_${i}`,
        },
      );

      const t0 = performance.now();
      executeRegisteredAction(
        'pos.order.payAndComplete',
        {
          order_id: orderId,
          payments: [{ payment_method: 'cash', amount_piasters: 11400 }],
        },
        {
          db,
          actorType: 'user',
          actorId: 'user_bench_csh',
          deviceId: 'device_srv_br1',
          idempotencyKey: `bench_pay_${i}`,
        },
      );
      const elapsed = performance.now() - t0;
      samplesMs.push(elapsed);
    }

    const sorted = [...samplesMs].sort((a, b) => a - b);
    const p50Index = Math.max(0, Math.ceil(0.5 * sorted.length) - 1);
    const p95Index = Math.max(0, Math.ceil(0.95 * sorted.length) - 1);
    const sum = sorted.reduce((acc, v) => acc + v, 0);

    const p50Ms = roundMs(sorted[p50Index] ?? 0);
    const p95Ms = roundMs(sorted[p95Index] ?? 0);
    const thresholdMs = 300;
    const ok = p95Ms < thresholdMs;

    return {
      ok,
      action: 'pos.order.payAndComplete',
      count: sorted.length,
      p50_ms: p50Ms,
      p95_ms: p95Ms,
      min_ms: roundMs(sorted[0] ?? 0),
      max_ms: roundMs(sorted[sorted.length - 1] ?? 0),
      mean_ms: roundMs(sum / sorted.length),
      threshold_ms: thresholdMs,
    };
  } finally {
    db.close();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  runPosBenchmark(300)
    .then((result) => {
      console.log(JSON.stringify(result));
      if (!result.ok) {
        process.exitCode = 1;
      }
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
