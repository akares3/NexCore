import type { DatabaseSync } from 'node:sqlite';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import { executeRegisteredAction, hashPinOrPassword } from '@nexcore/core';
import {
  applySchemaAndSeeds,
  applyV26CoreMigrations,
  applyV27Phase14Migrations,
} from '@nexcore/database';
import { NexCorePluginHarness, createDryRunProposal } from '@nexcore/plugin-harness';

export interface CairoDemoSeedResult {
  already_seeded: boolean;
  organization_name: string;
  branches_count: number;
  items_count: number;
}

export interface FreshSeedOptions {
  organizationName?: string;
  branchName?: string;
  ownerPin?: string;
}

function seedDefaultExpenseCategories(db: DatabaseSync): void {
  const categories: Array<{ id: string; name: string; account_id: string }> = [
    { id: 'expcat_rent', name: 'إيجار ومرافق', account_id: 'acc_6010' },
    { id: 'expcat_shipping', name: 'شحن ونثريات فرع', account_id: 'acc_6010' },
    { id: 'expcat_maint', name: 'صيانة وتشغيل', account_id: 'acc_6010' },
  ];

  for (const cat of categories) {
    const exists = db
      .prepare('SELECT id FROM expense_categories WHERE id = ? OR name = ?')
      .get(cat.id, cat.name) as { id: string } | undefined;
    if (!exists) {
      executeRegisteredAction(
        'accounting.expenseCategory.create',
        { id: cat.id, name: cat.name, account_id: cat.account_id },
        {
          db,
          actorType: 'user',
          actorId: 'user_owner_default',
          deviceId: 'device_srv_br1',
          idempotencyKey: `seed-expcat:${cat.id}`,
        },
      );
    }
  }
}

/**
 * Initializes a clean Day-1 blank company (0 demo items, 0 suppliers, 0 orders) ready for real onboarding.
 */
export function seedFreshCompanyDatabase(
  db: DatabaseSync,
  options?: FreshSeedOptions,
): CairoDemoSeedResult {
  const versionRow = db.prepare('PRAGMA user_version;').get() as
    | { user_version: number }
    | undefined;
  if ((versionRow?.user_version ?? 0) < 2) {
    applySchemaAndSeeds(db);
  }
  applyV26CoreMigrations(db);
  applyV27Phase14Migrations(db);

  const orgName = options?.organizationName?.trim() || 'شركتي الجديدة — NexCore';
  const branchName = options?.branchName?.trim() || 'الفرع الرئيسي';
  const ownerPinHash = hashPinOrPassword(options?.ownerPin?.trim() || '0000');
  const nowIso = new Date().toISOString();

  db.prepare('UPDATE organizations SET name = ? WHERE id = ?').run(orgName, 'org_default');
  db.prepare('UPDATE branches SET name = ?, code = ? WHERE id = ?').run(
    branchName,
    'BR-MAIN',
    'branch_br1',
  );
  db.prepare('UPDATE warehouses SET name = ? WHERE id = ?').run('المخزن الرئيسي', 'wh_br1_main');
  db.prepare(
    "UPDATE users SET name = 'مدير النظام — المالك', pin_code_hash = ?, pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = 'user_owner_default'",
  ).run(ownerPinHash);

  seedDefaultExpenseCategories(db);

  const harness = new NexCorePluginHarness();
  const builtinOrdered = harness
    .listPlugins(db, 'branch_br1')
    .filter((p) => p.manifest.availability === 'builtin');
  for (const p of builtinOrdered) {
    harness.setPluginEnabled(db, 'branch_br1', p.manifest.id, true, {
      actorId: 'user_owner_default',
      deviceId: 'device_srv_br1',
      idempotencyKeyPrefix: `fresh_init_manual:${p.manifest.id}`,
    });
  }

  db.prepare(
    `INSERT OR REPLACE INTO settings (key, branch_id, value_json, updated_at)
     VALUES ('app:data_mode', 'GLOBAL', ?, ?)`,
  ).run(JSON.stringify({ mode: 'fresh' }), nowIso);

  const branchCounts = db
    .prepare('SELECT COUNT(*) AS cnt FROM branches WHERE is_active = 1')
    .get() as unknown as { cnt: number };

  return {
    already_seeded: false,
    organization_name: orgName,
    branches_count: Number(branchCounts.cnt),
    items_count: 0,
  };
}

/**
 * Idempotently initializes the database schema/seeds and populates the Cairo Multi-Branch Retail + Optional F&B Demo.
 */
export function seedCairoDemoDatabase(db: DatabaseSync): CairoDemoSeedResult {
  const versionRow = db.prepare('PRAGMA user_version;').get() as
    | { user_version: number }
    | undefined;
  if ((versionRow?.user_version ?? 0) < 2) {
    applySchemaAndSeeds(db);
  }
  applyV26CoreMigrations(db);
  applyV27Phase14Migrations(db);

  const modeRow = db
    .prepare("SELECT value_json FROM settings WHERE key = 'app:data_mode'")
    .get() as unknown as { value_json: string } | undefined;
  if (modeRow) {
    try {
      const parsed = JSON.parse(modeRow.value_json) as { mode?: unknown };
      if (parsed.mode === 'fresh') {
        const orgRow = db
          .prepare('SELECT name FROM organizations LIMIT 1')
          .get() as unknown as { name: string } | undefined;
        const counts = db
          .prepare('SELECT COUNT(*) AS cnt FROM items WHERE is_active = 1')
          .get() as unknown as { cnt: number };
        const branchCounts = db
          .prepare('SELECT COUNT(*) AS cnt FROM branches WHERE is_active = 1')
          .get() as unknown as { cnt: number };
        return {
          already_seeded: true,
          organization_name: orgRow?.name ?? 'NexCore',
          branches_count: Number(branchCounts.cnt),
          items_count: Number(counts.cnt),
        };
      }
    } catch {
      // fall through
    }
  }

  const marker = db
    .prepare("SELECT value_json FROM settings WHERE key = 'demo:cairo_studio_seeded_v1'")
    .get() as unknown as { value_json: string } | undefined;

  if (marker) {
    const counts = db
      .prepare('SELECT COUNT(*) AS cnt FROM items WHERE is_active = 1')
      .get() as unknown as { cnt: number };
    const branchCounts = db
      .prepare('SELECT COUNT(*) AS cnt FROM branches WHERE is_active = 1')
      .get() as unknown as { cnt: number };
    return {
      already_seeded: true,
      organization_name: 'NexSolutions — Cairo Studio',
      branches_count: Number(branchCounts.cnt),
      items_count: Number(counts.cnt),
    };
  }

  const ownerPinHash = hashPinOrPassword('0000');
  const managerPinHash = hashPinOrPassword('9988');
  const cashierPinHash = hashPinOrPassword('1234');
  const baristaPinHash = hashPinOrPassword('4321');
  const nowIso = new Date().toISOString();

  db.prepare("UPDATE organizations SET name = 'NexSolutions — Cairo Studio' WHERE id = 'org_default'").run();
  db.prepare(
    "UPDATE branches SET name = 'فرع المعادي', address = 'شارع 9، المعادي، القاهرة', phone = '01000000001' WHERE id = 'branch_br1'",
  ).run();
  db.prepare(
    "UPDATE warehouses SET name = 'مخزن فرع المعادي' WHERE id = 'wh_br1_main'",
  ).run();
  db.prepare(
    "UPDATE users SET name = 'أحمد — المالك', pin_code_hash = ?, pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = 'user_owner_default'",
  ).run(ownerPinHash);

  db.prepare(
    `INSERT OR IGNORE INTO users (
       id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at
     ) VALUES
       ('user_manager_1', 'org_default', 'branch_br1', 'كريم — مدير الفرع', ?, 'role_manager', 1, '2026-01-01T00:00:00Z'),
       ('user_cashier_1', 'org_default', 'branch_br1', 'سارة — كاشير المعادي', ?, 'role_cashier', 1, '2026-01-01T00:00:00Z'),
       ('user_barista_1', 'org_default', 'branch_br1', 'يوسف — باريستا', ?, 'role_barista', 1, '2026-01-01T00:00:00Z')`,
  ).run(managerPinHash, cashierPinHash, baristaPinHash);

  db.prepare(
    `INSERT OR IGNORE INTO branches (
       id, organization_id, code, name, address, phone,
       is_active, is_local_server, shift_shortage_tolerance_piasters,
       cashier_max_shift_discount_piasters, drawer_expense_max_piasters, created_at
     ) VALUES (
       'branch_nasr', 'org_default', 'BR-NASR', 'فرع مدينة نصر',
       'عباس العقاد، مدينة نصر، القاهرة', '01000000002',
       1, 0, 1000, 20000, 50000, '2026-01-01T00:00:00Z'
     )`,
  ).run();

  db.prepare(
    `INSERT OR IGNORE INTO branch_tax_policies (
       id, branch_id, policy_version, tax_rate_bps, service_charge_bps,
       service_charge_scope, service_base_config, price_includes_tax,
       cash_rounding_step_piasters, effective_from, created_by, created_at
     ) VALUES (
       'tax_policy_nasr_v1', 'branch_nasr', 1, 1400, 1200,
       'dine_in', 'net_after_discount', 1, 5, '2026-01-01T00:00:00Z',
       'SYSTEM_SEED', '2026-01-01T00:00:00Z'
     )`,
  ).run();

  db.prepare(
    `INSERT OR IGNORE INTO devices (
       id, branch_id, code, name, device_type, device_token_hash,
       last_sequence_number, is_active, created_at
     ) VALUES (
       'device_nasr_1', 'branch_nasr', 'DEV-NASR-SRV', 'سيرفر فرع مدينة نصر',
       'server', 'seeded_nasr_device_hash', 0, 1, '2026-01-01T00:00:00Z'
     )`,
  ).run();

  db.prepare(
    `INSERT OR IGNORE INTO warehouses (
       id, branch_id, name, is_default_prep_warehouse, is_active, created_at
     ) VALUES
       ('wh_central', 'branch_br1', 'المخزن الرئيسي (القاهرة)', 0, 1, '2026-01-01T00:00:00Z'),
       ('wh_nasr', 'branch_nasr', 'مخزن فرع مدينة نصر', 1, 1, '2026-01-01T00:00:00Z')`,
  ).run();

  db.prepare(
    `INSERT OR IGNORE INTO dining_tables (id, branch_id, table_code, section_name, capacity, status)
     VALUES
       ('tbl_1', 'branch_br1', 'T1', 'الصالة الداخلية', 4, 'available'),
       ('tbl_2', 'branch_br1', 'T2', 'الصالة الداخلية', 4, 'available'),
       ('tbl_3', 'branch_br1', 'T3', 'التراس', 2, 'available'),
       ('tbl_4', 'branch_br1', 'T4', 'التراس', 6, 'available')`,
  ).run();

  db.prepare(
    `INSERT OR IGNORE INTO categories (id, name, sort_order) VALUES
       ('cat_tees', 'تيشيرتات', 1),
       ('cat_hoodies', 'هوديز وسويت شيرت', 2),
       ('cat_shoes', 'أحذية وسنيكرز', 3),
       ('cat_acc', 'إكسسوارات', 4),
       ('cat_cafe', 'كافيه وحلويات (وضع F&B)', 5)`,
  ).run();

  db.prepare(
    `INSERT OR IGNORE INTO items (
       id, sku, barcode, name, category_id, item_type, base_unit, purchase_unit_name,
       conversion_to_base, avg_cost_milli_piasters, sale_price_piasters,
       reorder_level_base_units, prep_station, vat_applicable, auto_86_on_zero_stock,
       is_active, created_at
     ) VALUES
       ('item_tee_blk_l', 'TEE-BLK-L', '6220001000011', 'تيشيرت قطن أسود — L', 'cat_tees', 'ready_item', 'piece', 'piece', 1, 20000000, 45000, 5, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_tee_blk_m', 'TEE-BLK-M', '6220001000028', 'تيشيرت قطن أسود — M', 'cat_tees', 'ready_item', 'piece', 'piece', 1, 20000000, 45000, 5, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_tee_wht_l', 'TEE-WHT-L', '6220001000035', 'تيشيرت قطن أبيض — L', 'cat_tees', 'ready_item', 'piece', 'piece', 1, 19000000, 42000, 5, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_hdy_gry_xl', 'HDY-GRY-XL', '6220001000042', 'هودي ميلتون رمادي — XL', 'cat_hoodies', 'ready_item', 'piece', 'piece', 1, 42000000, 89000, 5, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_hdy_blk_l', 'HDY-BLK-L', '6220001000059', 'هودي ميلتون أسود — L', 'cat_hoodies', 'ready_item', 'piece', 'piece', 1, 42000000, 89000, 5, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_shu_wht_42', 'SHU-WHT-42', '6220001000066', 'سنيكرز جلد أبيض — 42', 'cat_shoes', 'ready_item', 'piece', 'piece', 1, 78000000, 145000, 4, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_shu_wht_43', 'SHU-WHT-43', '6220001000073', 'سنيكرز جلد أبيض — 43', 'cat_shoes', 'ready_item', 'piece', 'piece', 1, 78000000, 145000, 4, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_acc_cap_01', 'ACC-CAP-01', '6220001000080', 'كاب كتان بيج', 'cat_acc', 'ready_item', 'piece', 'piece', 1, 11000000, 26000, 6, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_caf_lat', 'CAF-LAT', '6220002000018', 'كافيه لاتيه ساخن', 'cat_cafe', 'ready_item', 'piece', 'piece', 1, 2500000, 9500, 5, 'bar', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_caf_esp', 'CAF-ESP', '6220002000025', 'دبل إسبريسو', 'cat_cafe', 'ready_item', 'piece', 'piece', 1, 1800000, 7000, 5, 'bar', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_caf_cak', 'CAF-CAK', '6220002000032', 'تشيز كيك لوتس', 'cat_cafe', 'ready_item', 'piece', 'piece', 1, 5500000, 14500, 4, 'kitchen', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_raw_beans', 'RAW-BEAN-G', '6220002000049', 'حبوب بن أرابيكا (جم)', 'cat_cafe', 'raw_ingredient', 'gram', 'kg', 1000, 120000, 250, 200, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_raw_milk', 'RAW-MILK-ML', '6220002000056', 'حليب طازج كامل الدسم (مل)', 'cat_cafe', 'raw_ingredient', 'ml', 'liter', 1000, 5000, 0, 500, 'none', 1, 0, 1, '2026-01-01T00:00:00Z'),
       ('item_spec_lat', 'SPEC-LAT', '6220002000063', 'سبشياليتي لاتيه (وصفة)', 'cat_cafe', 'recipe_item', 'piece', 'piece', 1, 3060000, 11000, 0, 'bar', 1, 0, 1, '2026-01-01T00:00:00Z')`,
  ).run();

  const swatches: Record<string, string> = {
    item_tee_blk_l: '#1E293B',
    item_tee_blk_m: '#0F172A',
    item_tee_wht_l: '#E2E8F0',
    item_hdy_gry_xl: '#64748B',
    item_hdy_blk_l: '#334155',
    item_shu_wht_42: '#0EA5E9',
    item_shu_wht_43: '#0284C7',
    item_acc_cap_01: '#D97706',
    item_caf_lat: '#B45309',
    item_caf_esp: '#78350F',
    item_caf_cak: '#E11D48',
  };
  for (const [itemId, color] of Object.entries(swatches)) {
    db.prepare(
      `INSERT OR REPLACE INTO settings (key, branch_id, value_json, updated_at)
       VALUES (?, 'GLOBAL', ?, ?)`,
    ).run(`item_swatch:${itemId}`, JSON.stringify({ color }), nowIso);
  }

  // Opening GL capital + cash drawer float
  executeRegisteredAction(
    'accounting.openingBalance.set',
    {
      branch_id: 'branch_br1',
      account_id: 'acc_1020',
      amount_piasters: 100000,
      as_of_date: '2026-11-20',
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_owner_default',
      deviceId: 'device_srv_br1',
      idempotencyKey: 'demo-ob-safe',
    },
  );

  executeRegisteredAction(
    'accounting.safe.transfer',
    {
      branch_id: 'branch_br1',
      from_account_role: 'main_safe',
      to_account_role: 'cash_drawer',
      amount_piasters: 20000,
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_owner_default',
      deviceId: 'device_srv_br1',
      idempotencyKey: 'demo-xfer-drawer',
    },
  );

  seedDefaultExpenseCategories(db);

  // Seed 2 real suppliers
  executeRegisteredAction(
    'inventory.supplier.create',
    {
      id: 'sup_nile_textiles',
      name: 'شركة النيل للنسيج والملابس',
      phone: '01022223333',
      tax_id: '301-445-812',
      payment_terms: 'آجل 30 يوم',
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_owner_default',
      deviceId: 'device_srv_br1',
      idempotencyKey: 'demo-sup-nile',
    },
  );

  executeRegisteredAction(
    'inventory.supplier.create',
    {
      id: 'sup_cairo_roastery',
      name: 'كايرو روستري للبن والخامات',
      phone: '01133334444',
      tax_id: '412-901-225',
      payment_terms: 'نقدي / أسبوعي',
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_owner_default',
      deviceId: 'device_srv_br1',
      idempotencyKey: 'demo-sup-roastery',
    },
  );

  const stockSeeds: Array<[string, string, number, number]> = [
    ['wh_central', 'item_tee_blk_l', 45, 20000000],
    ['wh_br1_main', 'item_tee_blk_l', 12, 20000000],
    ['wh_nasr', 'item_tee_blk_l', 2, 20000000], // Low stock in Nasr City

    ['wh_central', 'item_tee_blk_m', 38, 20000000],
    ['wh_br1_main', 'item_tee_blk_m', 9, 20000000],
    ['wh_nasr', 'item_tee_blk_m', 7, 20000000],

    ['wh_central', 'item_tee_wht_l', 30, 19000000],
    ['wh_br1_main', 'item_tee_wht_l', 11, 19000000],
    ['wh_nasr', 'item_tee_wht_l', 6, 19000000],

    ['wh_central', 'item_hdy_gry_xl', 24, 42000000],
    ['wh_br1_main', 'item_hdy_gry_xl', 7, 42000000],
    ['wh_nasr', 'item_hdy_gry_xl', 1, 42000000], // Low stock in Nasr City

    ['wh_central', 'item_hdy_blk_l', 22, 42000000],
    ['wh_br1_main', 'item_hdy_blk_l', 8, 42000000],
    ['wh_nasr', 'item_hdy_blk_l', 5, 42000000],

    ['wh_central', 'item_shu_wht_42', 16, 78000000],
    ['wh_br1_main', 'item_shu_wht_42', 6, 78000000],
    ['wh_nasr', 'item_shu_wht_42', 5, 78000000],

    ['wh_central', 'item_shu_wht_43', 14, 78000000],
    ['wh_br1_main', 'item_shu_wht_43', 5, 78000000],
    ['wh_nasr', 'item_shu_wht_43', 3, 78000000], // Low stock

    ['wh_central', 'item_acc_cap_01', 35, 11000000],
    ['wh_br1_main', 'item_acc_cap_01', 15, 11000000],
    ['wh_nasr', 'item_acc_cap_01', 10, 11000000],

    ['wh_br1_main', 'item_caf_lat', 40, 2500000],
    ['wh_br1_main', 'item_caf_esp', 50, 1800000],
    ['wh_br1_main', 'item_caf_cak', 18, 5500000],
    ['wh_br1_main', 'item_raw_beans', 3000, 120000],
    ['wh_br1_main', 'item_raw_milk', 6000, 5000],
    ['wh_nasr', 'item_raw_beans', 2000, 120000],
    ['wh_nasr', 'item_raw_milk', 4000, 5000],
  ];

  for (const [whId, itemId, qty, cost] of stockSeeds) {
    executeRegisteredAction(
      'inventory.stock.opening',
      {
        warehouse_id: whId,
        item_id: itemId,
        qty_base_units: qty,
        unit_cost_milli_piasters: cost,
      },
      {
        db,
        actorType: 'user',
        actorId: 'user_owner_default',
        deviceId: 'device_srv_br1',
        idempotencyKey: `demo-open:${whId}:${itemId}`,
      },
    );
  }

  // Record 1 real posted supplier purchase invoice (+5 caps in wh_central = 40 total) with GL + VAT Input
  executeRegisteredAction(
    'inventory.stock.recordPurchase',
    {
      id: 'pinv_demo_001',
      branch_id: 'branch_br1',
      warehouse_id: 'wh_central',
      supplier_id: 'sup_nile_textiles',
      invoice_number: 'INV-2026-001',
      invoice_date: new Date().toISOString().slice(0, 10),
      created_by: 'user_owner_default',
      lines: [
        {
          item_id: 'item_acc_cap_01',
          purchase_qty: 5,
          quantity_base_units: 5,
          unit_cost_milli_piasters: 11000000,
          line_net_piasters: 55000,
          line_vat_piasters: 7700,
        },
      ],
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_owner_default',
      deviceId: 'device_srv_br1',
      idempotencyKey: 'demo-purch-001',
    },
  );

  // Seed recipe on recipe_item (item_spec_lat) 100% through defineAction
  executeRegisteredAction(
    'inventory.recipe.set',
    {
      parent_item_id: 'item_spec_lat',
      variant_key: 'BASE',
      lines: [
        { ingredient_item_id: 'item_raw_beans', quantity_base_units: 18, yield_factor_bps: 10000 },
        { ingredient_item_id: 'item_raw_milk', quantity_base_units: 180, yield_factor_bps: 10000 },
      ],
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_owner_default',
      deviceId: 'device_srv_br1',
      idempotencyKey: 'demo-recipe-spec-lat',
    },
  );

  // Seed sample retail customers for NexCRM lookup
  const demoCust1 = executeRegisteredAction(
    'crm.customer.upsert',
    {
      name: 'أحمد محمود',
      phone: '01012345678',
      address: 'المعادي، القاهرة',
      tax_id: '310-445-882',
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_cashier_1',
      deviceId: 'device_srv_br1',
      idempotencyKey: 'demo-cust-1',
    },
  ).data as { customer_id: string };

  executeRegisteredAction(
    'crm.customer.upsert',
    {
      name: 'نور حسن',
      phone: '01198765432',
      address: 'مدينة نصر، القاهرة',
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_cashier_1',
      deviceId: 'device_srv_br1',
      idempotencyKey: 'demo-cust-2',
    },
  );

  // Realistic sample operational cycle in branch_nasr 100% through defineAction (and closed cleanly -> 0 open shifts)
  const demoShift = executeRegisteredAction(
    'pos.shift.open',
    {
      branch_id: 'branch_nasr',
      device_id: 'device_nasr_1',
      cashier_user_id: 'user_cashier_1',
      tax_policy_id: 'tax_policy_nasr_v1',
      opening_float_piasters: 10000,
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_cashier_1',
      deviceId: 'device_nasr_1',
      idempotencyKey: 'demo-shift-open-1',
    },
  ).data as { shift_id: string };

  const demoOrder = executeRegisteredAction(
    'pos.order.create',
    {
      branch_id: 'branch_nasr',
      shift_id: demoShift.shift_id,
      order_type: 'takeaway',
      customer_id: demoCust1.customer_id,
      customer_name: 'أحمد محمود',
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_cashier_1',
      deviceId: 'device_nasr_1',
      idempotencyKey: 'demo-ord-create-1',
    },
  ).data as { order_id: string };

  const addedOrder = executeRegisteredAction(
    'pos.order.addItems',
    {
      order_id: demoOrder.order_id,
      items: [{ item_id: 'item_spec_lat', quantity: 1 }],
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_cashier_1',
      deviceId: 'device_nasr_1',
      idempotencyKey: 'demo-ord-add-1',
    },
  ).data as { added_order_item_ids: string[]; total_piasters: number };

  executeRegisteredAction(
    'pos.order.fireItems',
    {
      order_id: demoOrder.order_id,
      order_item_ids: [addedOrder.added_order_item_ids[0]!],
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_cashier_1',
      deviceId: 'device_nasr_1',
      idempotencyKey: 'demo-ord-fire-1',
    },
  );

  executeRegisteredAction(
    'pos.order.payAndComplete',
    {
      order_id: demoOrder.order_id,
      payments: [{ payment_method: 'cash', amount_piasters: addedOrder.total_piasters }],
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_cashier_1',
      deviceId: 'device_nasr_1',
      idempotencyKey: 'demo-ord-pay-1',
    },
  );

  const expectedShiftCash = 10000 + addedOrder.total_piasters;
  executeRegisteredAction(
    'pos.shift.closeBlind',
    {
      shift_id: demoShift.shift_id,
      counted_cash_piasters: expectedShiftCash,
      counted_denominations_json: JSON.stringify([
        { denomination_piasters: expectedShiftCash, count: 1 },
      ]),
    },
    {
      db,
      actorType: 'user',
      actorId: 'user_cashier_1',
      deviceId: 'device_nasr_1',
      idempotencyKey: 'demo-shift-close-1',
    },
  );

  // Set default vertical preset to Retail Multi-Branch
  const harness = new NexCorePluginHarness();
  harness.applyVerticalPreset(db, 'branch_br1', 'retail', {
    actorId: 'user_owner_default',
    deviceId: 'device_srv_br1',
    idempotencyKeyPrefix: 'demo_init_retail',
  });

  // Seed 1 live NexPilot AI Dry-Run proposal ready for Owner PIN approval
  createDryRunProposal(db, {
    branchId: 'branch_br1',
    actionName: 'inventory.transfer.dispatch',
    payload: {
      from_warehouse_id: 'wh_central',
      to_warehouse_id: 'wh_nasr',
      items: [
        { item_id: 'item_tee_blk_l', quantity_base_units: 10 },
        { item_id: 'item_hdy_gry_xl', quantity_base_units: 6 },
      ],
      notes: 'تغذية آلية مقترحة لنواقص فرع مدينة نصر',
    },
    proposedByAgentId: 'nexpilot_stock_watcher',
    summaryAr:
      'فرع مدينة نصر وصل للحد الأدنى (2 تيشيرت أسود L و1 هودي رمادي XL). اقتراح تحويل 10 تيشيرت + 6 هودي من المخزن الرئيسي.',
  });

  db.prepare(
    `INSERT OR REPLACE INTO settings (key, branch_id, value_json, updated_at)
     VALUES ('demo:cairo_studio_seeded_v1', 'GLOBAL', ?, ?)`,
  ).run(JSON.stringify({ seeded_at: nowIso }), nowIso);

  db.prepare(
    `INSERT OR REPLACE INTO settings (key, branch_id, value_json, updated_at)
     VALUES ('app:data_mode', 'GLOBAL', ?, ?)`,
  ).run(JSON.stringify({ mode: 'demo' }), nowIso);

  const finalItems = db
    .prepare('SELECT COUNT(*) AS cnt FROM items WHERE is_active = 1')
    .get() as unknown as { cnt: number };
  const finalBranches = db
    .prepare('SELECT COUNT(*) AS cnt FROM branches WHERE is_active = 1')
    .get() as unknown as { cnt: number };

  return {
    already_seeded: false,
    organization_name: 'NexSolutions — Cairo Studio',
    branches_count: Number(finalBranches.cnt),
    items_count: Number(finalItems.cnt),
  };
}
