import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildMultiSheetXlsxBuffer,
  executeRegisteredAction,
  hashPinOrPassword,
  parseOnboardingWorkbook,
  type OnboardingImportResult,
  type OnboardingPreviewResult,
  type OnboardingTemplateOutput,
} from '@nexcore/core';
import { openDatabase } from '@nexcore/database';
import { computeStockVsGlParity } from '@nexcore/inventory';
import { computeShiftExpectedTotals } from '@nexcore/pos';
import { NexCorePluginHarness } from '@nexcore/plugin-harness';
import { seedFreshCompanyDatabase } from '../src/demo-seed.js';
import { startWebShellServer, type RunningWebShellServer } from '../src/server.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

function setupFreshCafeDb(): { db: DatabaseSync; workDir: string; dbPath: string } {
  const workDir = createTempDir('nexcore-shadow-day-');
  const dbPath = path.join(workDir, 'shadow.sqlite');
  const db = openDatabase({ dbPath });
  seedFreshCompanyDatabase(db, {
    organizationName: 'مقهى ومطعم اليوم الموازي',
    branchName: 'الفرع الرئيسي',
    ownerPin: '0000',
  });
  const harness = new NexCorePluginHarness();
  harness.applyVerticalPreset(db, 'branch_br1', 'fnb', {
    actorId: 'user_owner_default',
    deviceId: 'device_srv_br1',
    idempotencyKeyPrefix: 'shadow_fnb_preset',
  });

  // Add a cashier user so we can verify Owner-only import and blind Z-Report masking
  db.prepare(
    `INSERT INTO users (
      id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at
    ) VALUES (?, 'org_default', 'branch_br1', ?, ?, 'role_cashier', 1, ?)`,
  ).run('user_cashier_shadow', 'كاشير الفترة الصباحية', hashPinOrPassword('2222'), new Date().toISOString());

  return { db, workDir, dbPath };
}

function buildRealisticCafeRestaurantWorkbook(): Buffer {
  // Realistic Cafe + Restaurant workbook matching the generic NexCore template + multi-size expansion
  return buildMultiSheetXlsxBuffer([
    {
      name: 'الفئات',
      headers: ['الاسم', 'الترتيب'],
      rows: [
        ['مشروبات ساخنة', 1],
        ['مشويات وساندويتشات', 2],
        ['حلويات', 3],
      ],
    },
    {
      name: 'الخامات',
      headers: ['الاسم', 'الكود', 'الفئة', 'الوحدة', 'التكلفة_جنيه', 'حد_الطلب'],
      rows: [
        ['حبوب بن مختص', 'RAW-ESP-01', 'مشروبات ساخنة', 'gram', 0.5, 500], // 500 EGP/kg = 0.50 EGP/g
        ['حليب كامل الدسم', 'RAW-MLK-01', 'مشروبات ساخنة', 'ml', 0.04, 2000], // 40 EGP/L = 0.04 EGP/ml
        ['برجر لحم بلدي', 'RAW-BRG-01', 'مشويات وساندويتشات', 'piece', 35, 20], // 35 EGP/patty
        ['خبز بريوش', 'RAW-BUN-01', 'مشويات وساندويتشات', 'piece', 8, 20], // 8 EGP/bun
      ],
    },
    {
      name: 'الأصناف',
      headers: [
        'الاسم',
        'الكود',
        'الفئة',
        'النوع',
        'سعر_البيع_جنيه',
        'التكلفة_جنيه',
        'محطة_التحضير',
        'خاضع_للضريبة',
        'الأحجام',
      ],
      rows: [
        // Multi-size expansion test -> creates 2 independent SKU items ("لاتيه - وسط" & "لاتيه - كبير")
        ['لاتيه', 'BEV-LAT', 'مشروبات ساخنة', 'recipe_item', 80, 0, 'bar', 'نعم', 'وسط:80|كبير:100'],
        ['ساندويتش برجر كلاسيك', 'FOOD-BRG-01', 'مشويات وساندويتشات', 'recipe_item', 150, 0, 'kitchen', 'نعم', ''],
        ['تشيز كيك فراولة', 'DES-CHK-01', 'حلويات', 'ready_item', 90, 30, 'none', 'نعم', ''],
      ],
    },
    {
      name: 'التعديلات',
      headers: ['اسم_المجموعة', 'اسم_الصنف', 'اسم_التعديل', 'السلوك', 'السعر_جنيه', 'الحد_الأدنى', 'الحد_الأقصى'],
      rows: [
        ['إضافات القهوة', 'لاتيه - وسط', 'شوت إسبريسو إضافي', 'add', 20, 0, 3],
        ['إضافات القهوة', 'لاتيه - وسط', 'بدون سكر', 'free_note', 0, 0, 3],
        ['إضافات البرجر', 'ساندويتش برجر كلاسيك', 'جبنة شيدر إضافية', 'add', 25, 0, 3],
        ['إضافات البرجر', 'ساندويتش برجر كلاسيك', 'بدون بصل', 'exclude', 0, 0, 3],
      ],
    },
    {
      name: 'الوصفات',
      headers: ['اسم_الصنف', 'اسم_الخامة', 'الكمية_بالوحدة_الأساسية', 'نسبة_الهالك_نقطة_أساس'],
      rows: [
        // لاتيه - وسط: 20g coffee (10 EGP) + 200ml milk (8 EGP) = 18.00 EGP COGS
        ['لاتيه - وسط', 'حبوب بن مختص', 20, 10000],
        ['لاتيه - وسط', 'حليب كامل الدسم', 200, 10000],
        // ساندويتش برجر كلاسيك: 1 patty (35 EGP) + 1 bun (8 EGP) = 43.00 EGP COGS
        ['ساندويتش برجر كلاسيك', 'برجر لحم بلدي', 1, 10000],
        ['ساندويتش برجر كلاسيك', 'خبز بريوش', 1, 10000],
      ],
    },
    {
      name: 'الطاولات',
      headers: ['كود_الطاولة', 'القسم', 'عدد_المقاعد'],
      rows: [
        ['T-01', 'الصالة الرئيسية', 4],
        ['T-02', 'التراس', 2],
      ],
    },
    {
      name: 'العملاء',
      headers: ['الاسم', 'الهاتف', 'العنوان'],
      rows: [
        ['أحمد منصور', '01012345678', '15 شارع التحرير، الدقي'],
        ['سارة محمود', '01198765432', '22 شارع النيل، المعادي'],
      ],
    },
    {
      name: 'الموردين',
      headers: ['الاسم', 'الهاتف', 'شروط_الدفع'],
      rows: [
        ['شركة بن الشرق للتوريدات', '01233445566', 'آجل 15 يوم'],
        ['مزارع النيل للألبان واللحوم', '01544556677', 'نقدي'],
      ],
    },
    {
      name: 'الأرصدة_الافتتاحية',
      headers: ['النوع', 'الاسم_أو_كود_الحساب', 'الكمية', 'التكلفة_أو_المبلغ_جنيه', 'ملاحظات'],
      rows: [
        ['مخزون', 'حبوب بن مختص', 5000, 0.5, 'رصيد افتتاحي 5 كجم بن'], // 2,500 EGP
        ['مخزون', 'حليب كامل الدسم', 10000, 0.04, 'رصيد افتتاحي 10 لتر حليب'], // 400 EGP
        ['مخزون', 'برجر لحم بلدي', 50, 35, 'رصيد افتتاحي 50 قطعة برجر'], // 1,750 EGP
        ['مخزون', 'خبز بريوش', 50, 8, 'رصيد افتتاحي 50 خبز'], // 400 EGP
        ['مخزون', 'تشيز كيك فراولة', 20, 30, 'رصيد افتتاحي 20 قطعة حلوى'], // 600 EGP
        ['نقدية', '1020', 10000, 10000, 'رصيد افتتاحي الخزنة الرئيسية'], // 10,000 EGP
      ],
    },
  ]);
}

function getTrialBalanceVariance(db: DatabaseSync, branchId: string): {
  debits: number;
  credits: number;
  variance: number;
} {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_piasters), 0) AS dr,
              COALESCE(SUM(jl.credit_piasters), 0) AS cr
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       WHERE je.branch_id = ?`,
    )
    .get(branchId) as { dr: number; cr: number };
  return {
    debits: Number(row.dr),
    credits: Number(row.cr),
    variance: Number(row.dr) - Number(row.cr),
  };
}

describe('Station 3 — Generic Excel Data Importer & Full Cafe/Restaurant Shadow Day (0-Piaster Parity)', () => {
  it('generates template, previews Dry-Run, enforces Owner + PIN, imports idempotently with 0-piaster variance', () => {
    const { db } = setupFreshCafeDb();
    try {
      // 1. Generate blank offline Excel template via registered action
      const tplRes = executeRegisteredAction('core.onboarding.template', {}, {
        db,
        actorType: 'user',
        actorId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      });
      const tpl = tplRes.data as OnboardingTemplateOutput;
      expect(tpl.filename).toBe('NexCore-Data-Import-Template.xlsx');
      expect(tpl.sheets.length).toBeGreaterThanOrEqual(8);
      const decodedTpl = Buffer.from(tpl.base64_xlsx, 'base64');
      // Must be a valid ZIP/OOXML workbook parseable by our zero-dep parser
      expect(decodedTpl.subarray(0, 2).toString('ascii')).toBe('PK');
      const parsedTpl = parseOnboardingWorkbook(decodedTpl);
      expect(parsedTpl.categories.length).toBeGreaterThanOrEqual(1);

      // 2. Build realistic Cafe & Restaurant workbook (with multi-size expansion)
      const wbBuffer = buildRealisticCafeRestaurantWorkbook();
      const wbBase64 = wbBuffer.toString('base64');

      // 3. Dry-Run Preview — zero DB writes
      const beforeItemCount = (db.prepare('SELECT COUNT(*) AS c FROM items').get() as { c: number }).c;
      const prevRes = executeRegisteredAction(
        'core.onboarding.preview',
        { branch_id: 'branch_br1', base64_xlsx: wbBase64 },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
        },
      );
      const preview = prevRes.data as OnboardingPreviewResult;
      const afterPreviewItemCount = (db.prepare('SELECT COUNT(*) AS c FROM items').get() as { c: number }).c;
      expect(afterPreviewItemCount).toBe(beforeItemCount);

      expect(preview.counts.categories.to_create).toBe(3);
      expect(preview.counts.raw_ingredients.to_create).toBe(4);
      // 2 expanded sizes for لاتيه + 1 burger + 1 cheesecake = 4 sellable items
      expect(preview.counts.items.to_create).toBe(4);
      expect(preview.counts.modifier_groups.to_create).toBe(2);
      expect(preview.counts.recipes.to_create).toBe(2);
      expect(preview.counts.tables.to_create).toBe(2);
      expect(preview.counts.customers.to_create).toBe(2);
      expect(preview.counts.suppliers.to_create).toBe(2);
      expect(preview.counts.opening_stock.to_create).toBe(5);
      expect(preview.counts.opening_cash.to_create).toBe(1);
      expect(preview.opening_summary.requires_owner_pin).toBe(true);
      // Opening stock total = 2500 + 400 + 1750 + 400 + 600 = 5,650.00 EGP = 565,000 piasters
      expect(preview.opening_summary.total_stock_value_piasters).toBe(565_000);
      expect(preview.opening_summary.total_cash_value_piasters).toBe(1_000_000);

      // 4. Security: non-owner cashier cannot run import
      expect(() =>
        executeRegisteredAction(
          'core.onboarding.import',
          { branch_id: 'branch_br1', base64_xlsx: wbBase64, owner_pin: '2222' },
          {
            db,
            actorType: 'user',
            actorId: 'user_cashier_shadow',
            deviceId: 'device_srv_br1',
          },
        ),
      ).toThrow(/RBAC_DENIED|OWNER_ONLY_IMPORT/);

      // 5. Security: opening cash requires valid Owner PIN
      expect(() =>
        executeRegisteredAction(
          'core.onboarding.import',
          { branch_id: 'branch_br1', base64_xlsx: wbBase64 },
          {
            db,
            actorType: 'user',
            actorId: 'user_owner_default',
            deviceId: 'device_srv_br1',
          },
        ),
      ).toThrow(/OWNER_PIN_REQUIRED/);

      // 6. Execute Import with Owner PIN
      const importRes1 = executeRegisteredAction(
        'core.onboarding.import',
        { branch_id: 'branch_br1', base64_xlsx: wbBase64, owner_pin: '0000' },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
        },
      );
      const out1 = importRes1.data as OnboardingImportResult;
      expect(out1.created.categories).toBe(3);
      expect(out1.created.raw_ingredients).toBe(4);
      expect(out1.created.items).toBe(4);
      expect(out1.created.modifier_groups).toBe(2);
      expect(out1.created.recipes).toBe(2);
      expect(out1.created.tables).toBe(2);
      expect(out1.created.customers).toBe(2);
      expect(out1.created.suppliers).toBe(2);
      expect(out1.created.opening_stock).toBe(5);
      expect(out1.created.opening_cash).toBe(1);
      expect(out1.trial_balance_variance_piasters).toBe(0);
      expect(out1.stock_vs_gl_variance_piasters).toBe(0);

      // 7. Re-running the EXACT same workbook must be 100% idempotent (0 duplicates created)
      const importRes2 = executeRegisteredAction(
        'core.onboarding.import',
        { branch_id: 'branch_br1', base64_xlsx: wbBase64, owner_pin: '0000' },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
        },
      );
      const out2 = importRes2.data as OnboardingImportResult;
      expect(out2.created).toEqual({
        categories: 0,
        raw_ingredients: 0,
        items: 0,
        modifier_groups: 0,
        recipes: 0,
        tables: 0,
        customers: 0,
        suppliers: 0,
        opening_stock: 0,
        opening_cash: 0,
        accounts: 0,
        custody_wallets: 0,
        revenue_sources: 0,
        fixed_assets: 0,
        supplier_opening_balances: 0,
      });
      expect(out2.skipped.items).toBe(4);
      expect(out2.skipped.opening_stock).toBe(5);
      expect(out2.skipped.opening_cash).toBe(1);
      expect(out2.trial_balance_variance_piasters).toBe(0);
      expect(out2.stock_vs_gl_variance_piasters).toBe(0);
    } finally {
      db.close();
    }
  });

  it('executes a full realistic Cafe & Restaurant Shadow Day on imported data with 0-piaster parity across all reports & Z-Report', async () => {
    const { db, workDir, dbPath } = setupFreshCafeDb();
    let server: RunningWebShellServer | undefined;
    try {
      const backupDir = path.join(workDir, 'backups');
      fs.mkdirSync(backupDir, { recursive: true });
      server = await startWebShellServer({
        db,
        dbPath,
        backupDir,
        host: '127.0.0.1',
        port: 0,
        requireLicense: false,
      });

      const branchId = 'branch_br1';
      const warehouseId = 'wh_br1_main';
      const ownerId = 'user_owner_default';
      const cashierId = 'user_cashier_shadow';
      const deviceId = 'device_srv_br1';
      const today = new Date().toISOString().slice(0, 10);

      const execOwner = <T>(action: string, payload: Record<string, unknown>): T =>
        executeRegisteredAction(action, payload, {
          db,
          actorType: 'user',
          actorId: ownerId,
          deviceId,
        }).data as T;

      // Step 1: Import realistic Cafe & Restaurant data via official action
      const wbBase64 = buildRealisticCafeRestaurantWorkbook().toString('base64');
      const imported = execOwner<OnboardingImportResult>('core.onboarding.import', {
        branch_id: branchId,
        base64_xlsx: wbBase64,
        owner_pin: '0000',
        as_of_date: today,
      });
      expect(imported.trial_balance_variance_piasters).toBe(0);
      expect(imported.stock_vs_gl_variance_piasters).toBe(0);

      // Lookup imported entities
      const latteRow = db
        .prepare("SELECT id FROM items WHERE name = 'لاتيه - وسط' LIMIT 1")
        .get() as { id: string };
      const burgerRow = db
        .prepare("SELECT id FROM items WHERE name = 'ساندويتش برجر كلاسيك' LIMIT 1")
        .get() as { id: string };
      const cakeRow = db
        .prepare("SELECT id FROM items WHERE name = 'تشيز كيك فراولة' LIMIT 1")
        .get() as { id: string };
      const milkRow = db
        .prepare("SELECT id FROM items WHERE name = 'حليب كامل الدسم' LIMIT 1")
        .get() as { id: string };
      const espressoShotMod = db
        .prepare("SELECT id FROM modifiers WHERE name = 'شوت إسبريسو إضافي' LIMIT 1")
        .get() as { id: string };
      const cheddarMod = db
        .prepare("SELECT id FROM modifiers WHERE name = 'جبنة شيدر إضافية' LIMIT 1")
        .get() as { id: string };
      const table1 = db
        .prepare("SELECT id FROM dining_tables WHERE table_code = 'T-01' AND branch_id = ? LIMIT 1")
        .get(branchId) as { id: string };
      const table2 = db
        .prepare("SELECT id FROM dining_tables WHERE table_code = 'T-02' AND branch_id = ? LIMIT 1")
        .get(branchId) as { id: string };

      // Step 2: Open shift with 1,000.00 EGP float
      const shift = execOwner<{ shift_id: string }>('pos.shift.open', {
        branch_id: branchId,
        device_id: deviceId,
        cashier_user_id: cashierId,
        tax_policy_id: 'tax_policy_br1_v1',
        opening_float_piasters: 100_000,
      });

      // Step 3: Dine-In Table T-01 — Round 1 with Modifiers + Kitchen Notes -> Fire to KDS
      const dineInOrder = execOwner<{ order_id: string }>('pos.order.create', {
        branch_id: branchId,
        shift_id: shift.shift_id,
        order_type: 'dine_in',
        table_id: table1.id,
        device_id: deviceId,
      });
      const r1Added = execOwner<{ added_order_item_ids: string[] }>('pos.order.addItems', {
        order_id: dineInOrder.order_id,
        items: [
          {
            item_id: latteRow.id,
            quantity: 1,
            modifier_ids: [espressoShotMod.id],
            notes: 'حليب قليل الدسم وساخن جداً',
          },
          {
            item_id: burgerRow.id,
            quantity: 1,
            modifier_ids: [cheddarMod.id],
            notes: 'تسوية متوسطة بدون بصل',
          },
        ],
      });
      execOwner('pos.order.fireItems', {
        order_id: dineInOrder.order_id,
        order_item_ids: r1Added.added_order_item_ids,
      });

      // Verify KDS tickets carry both modifiers AND notes!
      const kdsList = execOwner<{
        tickets: Array<{
          station: string;
          items: Array<{ item_name: string; notes: string | null; modifiers?: string[] }>;
        }>;
      }>('kds.ticket.list', { branch_id: branchId });
      const allKdsItems = kdsList.tickets.flatMap((t) => t.items);
      const kdsLatte = allKdsItems.find((i) => i.item_name === 'لاتيه - وسط');
      const kdsBurger = allKdsItems.find((i) => i.item_name === 'ساندويتش برجر كلاسيك');
      expect(kdsLatte?.notes).toBe('حليب قليل الدسم وساخن جداً');
      expect(kdsLatte?.modifiers).toContain('شوت إسبريسو إضافي');
      expect(kdsBurger?.notes).toBe('تسوية متوسطة بدون بصل');
      expect(kdsBurger?.modifiers).toContain('جبنة شيدر إضافية');

      // Step 4: Reopen SAME Dine-In Table T-01 -> Add Round 2 item -> Apply Fixed EGP Discount (25 EGP) -> Pay Mixed Cash + Card
      execOwner('pos.order.addItems', {
        order_id: dineInOrder.order_id,
        items: [{ item_id: cakeRow.id, quantity: 1 }],
      });
      const afterDiscount = execOwner<{
        grand_total_piasters: number;
        discount_piasters: number;
      }>('pos.order.applyDiscount', {
        order_id: dineInOrder.order_id,
        discount_type: 'amount',
        value: 2500, // 25.00 EGP fixed discount
        reason: 'خصم ترحيبي لطاولة اليوم الموازي',
      });
      const dineInRowAfterDisc = db
        .prepare('SELECT total_piasters, discount_piasters, service_charge_piasters FROM orders WHERE id = ?')
        .get(dineInOrder.order_id) as {
        total_piasters: number;
        discount_piasters: number;
        service_charge_piasters: number;
      };
      expect(afterDiscount.discount_piasters).toBe(2500);
      expect(dineInRowAfterDisc.service_charge_piasters).toBeGreaterThan(0);

      const dineInCashPart = Math.floor(dineInRowAfterDisc.total_piasters / 2);
      const dineInCardPart = dineInRowAfterDisc.total_piasters - dineInCashPart;
      execOwner('pos.order.payAndComplete', {
        order_id: dineInOrder.order_id,
        payments: [
          { payment_method: 'cash', amount_piasters: dineInCashPart },
          { payment_method: 'card', amount_piasters: dineInCardPart },
        ],
      });

      // Verify table T-01 is automatically freed after payment
      const t1After = db
        .prepare('SELECT status, current_order_id FROM dining_tables WHERE id = ?')
        .get(table1.id) as { status: string; current_order_id: string | null };
      expect(t1After.status).toBe('available');
      expect(t1After.current_order_id).toBeNull();

      // Step 5: Takeaway Order (2x Latte) paid Cash
      const takeawayOrder = execOwner<{ order_id: string }>('pos.order.create', {
        branch_id: branchId,
        shift_id: shift.shift_id,
        order_type: 'takeaway',
        device_id: deviceId,
      });
      const twAdded = execOwner<{ total_piasters: number }>('pos.order.addItems', {
        order_id: takeawayOrder.order_id,
        items: [{ item_id: latteRow.id, quantity: 2 }],
      });
      execOwner('pos.order.payAndComplete', {
        order_id: takeawayOrder.order_id,
        payments: [{ payment_method: 'cash', amount_piasters: twAdded.total_piasters }],
      });

      // Step 6: Delivery Order with Customer auto-upsert + 20.00 EGP Delivery Fee (Cash)
      const delivCust = execOwner<{ id: string }>('crm.customer.upsert', {
        name: 'عميل توصيل جديد',
        phone: '01055667788',
        address: '45 شارع مصدق، الدقي',
      });
      const deliveryOrder = execOwner<{ order_id: string }>('pos.order.create', {
        branch_id: branchId,
        shift_id: shift.shift_id,
        order_type: 'delivery',
        customer_id: delivCust.id,
        delivery_address: '45 شارع مصدق، الدقي',
        delivery_fee_piasters: 2000, // 20.00 EGP delivery fee
        device_id: deviceId,
      });
      const dlvAdded = execOwner<{ total_piasters: number }>('pos.order.addItems', {
        order_id: deliveryOrder.order_id,
        items: [{ item_id: burgerRow.id, quantity: 1 }],
      });
      execOwner('pos.order.payAndComplete', {
        order_id: deliveryOrder.order_id,
        payments: [{ payment_method: 'cash', amount_piasters: dlvAdded.total_piasters }],
      });

      // Step 7: Open Table T-02 then Void Open Order -> frees table T-02 cleanly
      const voidTarget = execOwner<{ order_id: string }>('pos.order.create', {
        branch_id: branchId,
        shift_id: shift.shift_id,
        order_type: 'dine_in',
        table_id: table2.id,
        device_id: deviceId,
      });
      execOwner('pos.order.addItems', {
        order_id: voidTarget.order_id,
        items: [{ item_id: cakeRow.id, quantity: 1 }],
      });
      execOwner('pos.order.voidOrder', {
        order_id: voidTarget.order_id,
        reason: 'العميل غادر قبل التحضير',
      });
      const t2After = db
        .prepare('SELECT status, current_order_id FROM dining_tables WHERE id = ?')
        .get(table2.id) as { status: string; current_order_id: string | null };
      expect(t2After.status).toBe('available');
      expect(t2After.current_order_id).toBeNull();

      // Step 8: Partial Refund on Takeaway Order (1x Latte = 80.00 EGP) with restock
      execOwner('pos.order.refund', {
        order_id: takeawayOrder.order_id,
        shift_id: shift.shift_id,
        amount_piasters: 8_000,
        restock: 1,
        reason: 'مرتجع كوب واحد للعميل',
        approved_by_user_id: ownerId,
      });

      // Step 9: Raw Material Waste (500 ml milk = 20.00 EGP) + Daily Operating Expense (120.00 EGP)
      execOwner('inventory.stock.recordWaste', {
        warehouse_id: warehouseId,
        item_id: milkRow.id,
        qty_base_units: 500,
        reason: 'تلف عبوة حليب أثناء التشغيل',
      });
      execOwner('accounting.expense.record', {
        branch_id: branchId,
        shift_id: shift.shift_id,
        category_id: 'expcat_maint',
        amount_piasters: 12_000,
        paid_from_account_role: 'main_safe',
        notes: 'صيانة سريعة لماكينة القهوة',
      });

      // Step 10: Verify Blind Z-Report masking BEFORE close (strict blind-close protection)
      const cashierZ = executeRegisteredAction(
        'pos.shift.zReportSummary',
        { shift_id: shift.shift_id },
        { db, actorType: 'user', actorId: cashierId, deviceId },
      ).data as {
        blind_masked: boolean;
        payment_totals: { cash_piasters: number | null };
        channel_totals: { dine_in_piasters: number | null; paid_orders_count: number | null };
      };
      expect(cashierZ.blind_masked).toBe(true);
      expect(cashierZ.payment_totals.cash_piasters).toBeNull();
      expect(cashierZ.channel_totals.dine_in_piasters).toBeNull();
      expect(cashierZ.channel_totals.paid_orders_count).toBeNull();

      // Step 11: Close Shift cleanly with exact counted amounts (0 variance)
      const expected = computeShiftExpectedTotals(db, shift.shift_id);
      const closedShift = execOwner<{
        status: string;
        variance_cash_piasters: number;
      }>('pos.shift.closeBlind', {
        shift_id: shift.shift_id,
        counted_cash_piasters: expected.expected_cash_piasters,
        counted_denominations_json: JSON.stringify([
          { denomination_piasters: 1, count: expected.expected_cash_piasters },
        ]),
        counted_card_piasters: expected.expected_card_piasters,
        counted_wallet_piasters: expected.expected_wallet_piasters,
        counted_instapay_piasters: expected.expected_instapay_piasters,
      });
      expect(closedShift.variance_cash_piasters).toBe(0);
      expect(closedShift.status).toBe('closed');

      // Step 11b: After shift close, Owner Z-Report reveals exact channel_totals breakdown
      const ownerZClosed = execOwner<{
        blind_masked: boolean;
        channel_totals: {
          dine_in_piasters: number;
          takeaway_piasters: number;
          delivery_piasters: number;
          delivery_fees_piasters: number;
          service_charge_piasters: number;
          discounts_piasters: number;
          paid_orders_count: number;
          voided_orders_count: number;
          open_orders_count: number;
        };
      }>('pos.shift.zReportSummary', { shift_id: shift.shift_id });
      expect(ownerZClosed.blind_masked).toBe(false);
      expect(ownerZClosed.channel_totals.dine_in_piasters).toBe(dineInRowAfterDisc.total_piasters);
      expect(ownerZClosed.channel_totals.takeaway_piasters).toBe(twAdded.total_piasters);
      expect(ownerZClosed.channel_totals.delivery_piasters).toBe(dlvAdded.total_piasters);
      expect(ownerZClosed.channel_totals.delivery_fees_piasters).toBe(2000);
      expect(ownerZClosed.channel_totals.service_charge_piasters).toBe(
        dineInRowAfterDisc.service_charge_piasters,
      );
      expect(ownerZClosed.channel_totals.discounts_piasters).toBe(2500);
      expect(ownerZClosed.channel_totals.paid_orders_count).toBe(3);
      expect(ownerZClosed.channel_totals.voided_orders_count).toBe(1);
      expect(ownerZClosed.channel_totals.open_orders_count).toBe(0);

      // Step 12: ZERO-PIASTER PARITY VERIFICATION ACROSS ALL FINANCIAL & INVENTORY LEDGERS
      const tb = getTrialBalanceVariance(db, branchId);
      expect(tb.debits).toBeGreaterThan(0);
      expect(tb.variance).toBe(0);

      const stockParity = computeStockVsGlParity(db, { branchId });
      expect(stockParity.variance_piasters).toBe(0);

      // Verify Reports Engine (Balance Sheet, Stock Ledger, POS Register, Aging) via registered actions
      const balanceSheet = execOwner<{
        variance_piasters: number;
        parity: { ok: boolean; variance_piasters: number };
      }>('reports.builtin.balanceSheet', {
        branch_id: branchId,
        as_of_date: today,
      });
      expect(balanceSheet.variance_piasters).toBe(0);
      expect(balanceSheet.parity.ok).toBe(true);

      const stockReport = execOwner<{
        variance_piasters: number;
        parity: { ok: boolean; variance_piasters: number };
      }>('reports.builtin.stockLedger', {
        branch_id: branchId,
      });
      expect(stockReport.variance_piasters).toBe(0);
      expect(stockReport.parity.ok).toBe(true);

      const posReg = execOwner<{
        order_vat_piasters: number;
        gl_vat_collected_piasters: number;
      }>('reports.builtin.posRegister', {
        branch_id: branchId,
        from_date: today,
        to_date: today,
      });
      expect(posReg.order_vat_piasters - posReg.gl_vat_collected_piasters).toBe(0);

      const aging = execOwner<{
        gl_reconciliation?: { ok: boolean; ap_variance_piasters: number; ar_variance_piasters: number };
      }>('reports.builtin.aging', {
        branch_id: branchId,
        as_of_date: today,
      });
      if (aging.gl_reconciliation) {
        expect(aging.gl_reconciliation.ok).toBe(true);
        expect(aging.gl_reconciliation.ap_variance_piasters).toBe(0);
        expect(aging.gl_reconciliation.ar_variance_piasters).toBe(0);
      }
    } finally {
      if (server) {
        await server.close();
      }
      db.close();
    }
  });
});
