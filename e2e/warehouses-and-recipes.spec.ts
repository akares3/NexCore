import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  loginViaPinPad,
  startIsolatedNexCoreServer,
  type LiveServerHandle,
} from './helpers/live-server.js';

let server: LiveServerHandle | undefined;

function getServer(): LiveServerHandle {
  if (!server) {
    throw new Error('Isolated E2E server did not start');
  }
  return server;
}

interface ActionEnvelope<T> {
  ok: boolean;
  result?: { data?: T };
  error?: string;
}

interface BranchMatrixOutput {
  warehouses: Array<{
    warehouse_id: string;
    branch_id: string;
    warehouse_name: string;
    is_default_prep_warehouse: boolean;
  }>;
  items: Array<{
    item_id: string;
    sku: string;
    name: string;
    total_on_hand_base_units: number;
    by_warehouse: Array<{
      warehouse_id: string;
      on_hand_base_units: number;
      in_transit_in_base_units: number;
    }>;
  }>;
  in_transit_transfers_count: number;
}

interface StockLedgerReport {
  stock_ledger_valuation_piasters: number;
  gl_inventory_asset_piasters: number;
  variance_piasters: number;
  parity: { ok: boolean; variance_piasters: number };
}

interface BalanceSheetReport {
  assets_piasters: number;
  liabilities_piasters: number;
  equity_with_pnl_piasters: number;
  variance_piasters: number;
  parity: { ok: boolean; variance_piasters: number };
}

interface AccountingOverviewResponse {
  ok: boolean;
  balances: {
    total_debits_piasters: number;
    total_credits_piasters: number;
    is_balanced: boolean;
  };
  pnl: {
    total_revenue_piasters: number;
    cogs_piasters: number;
    total_expense_piasters: number;
    net_profit_piasters: number;
  };
}

async function postAction<T>(
  request: APIRequestContext,
  baseUrl: string,
  action: string,
  payload: Record<string, unknown>,
  extraBody?: Record<string, unknown>,
): Promise<T> {
  const res = await request.post(`${baseUrl}/api/action`, {
    data: { action, payload, ...extraBody },
  });
  const body = (await res.json()) as ActionEnvelope<T>;
  expect(
    res.status(),
    `Action ${action} failed (${String(res.status())}): ${JSON.stringify(body)}`,
  ).toBe(200);
  expect(body.ok, `Action ${action} returned ok=false: ${JSON.stringify(body)}`).toBe(true);
  const data = body.result?.data;
  if (data === undefined) {
    throw new Error(`Action ${action} returned empty data: ${JSON.stringify(body)}`);
  }
  return data;
}

async function runReport<T>(
  request: APIRequestContext,
  baseUrl: string,
  reportId: string,
  filters: Record<string, unknown>,
): Promise<T> {
  const res = await request.post(`${baseUrl}/api/reports/run`, {
    data: { report_id: reportId, filters },
  });
  const body = (await res.json()) as { ok: boolean; report?: T; error?: string };
  expect(
    res.status(),
    `Report ${reportId} failed (${String(res.status())}): ${JSON.stringify(body)}`,
  ).toBe(200);
  expect(body.ok).toBe(true);
  if (!body.report) {
    throw new Error(`Report ${reportId} missing body`);
  }
  return body.report;
}

function getWarehouseQty(
  matrix: BranchMatrixOutput,
  itemId: string,
  warehouseId: string,
): { qty: number; inTransitIn: number } {
  const itemRow = matrix.items.find((it) => it.item_id === itemId);
  expect(itemRow, `Item ${itemId} missing from branchMatrix`).toBeDefined();
  const whRow = itemRow?.by_warehouse.find((w) => w.warehouse_id === warehouseId);
  expect(whRow, `Warehouse ${warehouseId} missing for item ${itemId}`).toBeDefined();
  return {
    qty: whRow?.on_hand_base_units ?? 0,
    inTransitIn: whRow?.in_transit_in_base_units ?? 0,
  };
}

test.describe('Multi-Warehouse, Recipes, Modifiers, Transfers & Stock-vs-GL E2E', () => {
  test.beforeAll(async () => {
    server = await startIsolatedNexCoreServer('fresh');
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test('verifies multi-warehouse isolation, moving-average cost, recipe/yield/modifier deductions, transfers, reconciliation, auto-86, and 0-piaster Stock-vs-GL parity', async ({
    page,
  }) => {
    const baseUrl = getServer().url;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const branch1Id = 'branch_br1';
    const whBr1PrepId = 'wh_br1_main'; // default prep warehouse for branch 1
    const ownerUserId = 'user_owner_default';
    const today = new Date().toISOString().slice(0, 10);
    const nowYear = Number.parseInt(today.slice(0, 4), 10);
    const nowMonth = Number.parseInt(today.slice(5, 7), 10);

    await loginViaPinPad(page, baseUrl, '0000');

    // =========================================================================
    // 1. Setup 3 Warehouses across 2 Branches:
    //    - wh_br1_main (Branch 1 Prep Warehouse — default prep)
    //    - whCentral (Branch 1 Central Storage — non-prep)
    //    - whBranch2 (Branch 2 Zamalek Warehouse)
    // =========================================================================
    const centralWhRes = await page.request.post(`${baseUrl}/api/warehouses`, {
      data: {
        branch_id: branch1Id,
        name: 'مخزن التخزين المركزي',
        is_default_prep_warehouse: 0,
      },
    });
    const centralWhBody = (await centralWhRes.json()) as {
      ok: boolean;
      warehouse?: { id: string; name: string };
      error?: string;
    };
    expect(
      centralWhRes.status(),
      `Create central warehouse failed: ${JSON.stringify(centralWhBody)}`,
    ).toBe(200);
    const whCentralId = centralWhBody.warehouse?.id ?? '';
    expect(whCentralId.length).toBeGreaterThan(0);

    const branch2Res = await page.request.post(`${baseUrl}/api/branches/setup`, {
      data: {
        code: 'BR-ZAM',
        name: 'فرع الزمالك',
        warehouse_name: 'مخزن فرع الزمالك',
        preset: 'fnb',
        tax_rate_bps: 1400,
        price_includes_tax: 1,
      },
    });
    const branch2Body = (await branch2Res.json()) as {
      ok: boolean;
      branch?: { id: string };
      warehouse_id?: string;
      error?: string;
    };
    expect(
      branch2Res.status(),
      `Setup branch 2 failed: ${JSON.stringify(branch2Body)}`,
    ).toBe(200);
    const branch2Id = branch2Body.branch?.id ?? '';
    const whBranch2Id = branch2Body.warehouse_id ?? '';
    expect(branch2Id.length).toBeGreaterThan(0);
    expect(whBranch2Id.length).toBeGreaterThan(0);

    // =========================================================================
    // 2. Create Raw Ingredients, Ready Item (Auto-86), Recipes (100% & 80% Yield) & Modifier
    // =========================================================================
    const createItem = async (payload: Record<string, unknown>): Promise<string> => {
      const r = await page.request.post(`${baseUrl}/api/items/create`, { data: payload });
      const b = (await r.json()) as { ok: boolean; item?: { id: string }; error?: string };
      expect(r.status(), `Item create failed: ${JSON.stringify(b)}`).toBe(200);
      return b.item?.id ?? '';
    };

    const coffeeId = await createItem({
      sku: 'WH-COFFEE',
      name: 'حبوب بن إسبريسو',
      category_id: 'cat_default',
      item_type: 'raw_ingredient',
      base_unit: 'gram',
      purchase_unit_name: 'kg',
      conversion_to_base: 1000,
      avg_cost_milli_piasters: 60_000, // 600.00 EGP/kg initially
      sale_price_piasters: 0,
      vat_applicable: 1,
    });

    const milkId = await createItem({
      sku: 'WH-MILK',
      name: 'لبن كامل الدسم',
      category_id: 'cat_default',
      item_type: 'raw_ingredient',
      base_unit: 'ml',
      purchase_unit_name: 'kg',
      conversion_to_base: 1000,
      avg_cost_milli_piasters: 4_000, // 40.00 EGP/kg
      sale_price_piasters: 0,
      vat_applicable: 1,
    });

    const syrupId = await createItem({
      sku: 'WH-SYRUP',
      name: 'سيرب كراميل',
      category_id: 'cat_default',
      item_type: 'raw_ingredient',
      base_unit: 'ml',
      purchase_unit_name: 'liter',
      conversion_to_base: 1000,
      avg_cost_milli_piasters: 10_000, // 100.00 EGP/L
      sale_price_piasters: 0,
      vat_applicable: 1,
    });

    const waterId = await createItem({
      sku: 'WH-WATER',
      name: 'مياه معدنية',
      category_id: 'cat_default',
      item_type: 'ready_item',
      base_unit: 'piece',
      purchase_unit_name: 'piece',
      conversion_to_base: 1,
      avg_cost_milli_piasters: 500_000, // 5.00 EGP/bottle
      sale_price_piasters: 1_140, // 11.40 EGP tax-inclusive => 10.00 net + 1.40 VAT
      vat_applicable: 1,
      auto_86_on_zero_stock: 1,
    });

    const mochaId = await createItem({
      sku: 'WH-MOCHA',
      name: 'موكا كراميل',
      category_id: 'cat_default',
      item_type: 'recipe_item',
      base_unit: 'piece',
      purchase_unit_name: 'piece',
      conversion_to_base: 1,
      avg_cost_milli_piasters: 0,
      sale_price_piasters: 11_400, // 114.00 EGP (100 net + 14 VAT)
      prep_station: 'bar',
      vat_applicable: 1,
    });

    const icedLatteId = await createItem({
      sku: 'WH-ICED-LATTE',
      name: 'آيس لاتيه خاص',
      category_id: 'cat_default',
      item_type: 'recipe_item',
      base_unit: 'piece',
      purchase_unit_name: 'piece',
      conversion_to_base: 1,
      avg_cost_milli_piasters: 0,
      sale_price_piasters: 11_400, // 114.00 EGP (100 net + 14 VAT)
      prep_station: 'bar',
      vat_applicable: 1,
    });

    // Recipe 1 (Standard 100% yield): 20g coffee + 200ml milk + 30ml syrup
    await postAction(page.request, baseUrl, 'inventory.recipe.set', {
      parent_item_id: mochaId,
      lines: [
        { ingredient_item_id: coffeeId, quantity_base_units: 20, yield_factor_bps: 10000 },
        { ingredient_item_id: milkId, quantity_base_units: 200, yield_factor_bps: 10000 },
        { ingredient_item_id: syrupId, quantity_base_units: 30, yield_factor_bps: 10000 },
      ],
    });

    // Recipe 2 (80% yield factor on milk -> 160ml / 0.80 = 200ml actual warehouse deduction!)
    await postAction(page.request, baseUrl, 'inventory.recipe.set', {
      parent_item_id: icedLatteId,
      lines: [
        { ingredient_item_id: coffeeId, quantity_base_units: 20, yield_factor_bps: 10000 },
        { ingredient_item_id: milkId, quantity_base_units: 160, yield_factor_bps: 8000 },
      ],
    });

    // Modifier: Extra Espresso Shot (+10g coffee beans, price 22.80 EGP = 20.00 net + 2.80 VAT)
    const modGroup = await postAction<{ group_id: string; modifier_ids: string[] }>(
      page.request,
      baseUrl,
      'inventory.modifierGroup.create',
      {
        name: 'إضافات القهوة',
        min_select: 0,
        max_select: 2,
        item_id: mochaId,
        modifiers: [
          {
            name: 'إكسترا شوت إسبريسو',
            modifier_behavior: 'add',
            price_piasters: 2_280,
            linked_ingredient_item_id: coffeeId,
            linked_quantity_base_units: 10,
          },
        ],
      },
    );
    const extraShotModId = modGroup.modifier_ids[0] ?? '';
    expect(extraShotModId.length).toBeGreaterThan(0);

    // =========================================================================
    // 3. Opening Stock in Central Storage + Weighted-Average Cost Recalculation via Purchase
    // =========================================================================
    // Central Storage opening: 5kg coffee @ 600 EGP/kg (3,000 EGP), 10L milk @ 40 (400), 2L syrup @ 100 (200)
    await postAction(page.request, baseUrl, 'inventory.stock.opening', {
      warehouse_id: whCentralId,
      item_id: coffeeId,
      qty_base_units: 5_000,
      unit_cost_milli_piasters: 60_000,
    });
    await postAction(page.request, baseUrl, 'inventory.stock.opening', {
      warehouse_id: whCentralId,
      item_id: milkId,
      qty_base_units: 10_000,
      unit_cost_milli_piasters: 4_000,
    });
    await postAction(page.request, baseUrl, 'inventory.stock.opening', {
      warehouse_id: whCentralId,
      item_id: syrupId,
      qty_base_units: 2_000,
      unit_cost_milli_piasters: 10_000,
    });
    // Branch 1 Prep Warehouse opening: 2 bottles of mineral water @ 5.00 EGP (10.00 EGP)
    await postAction(page.request, baseUrl, 'inventory.stock.opening', {
      warehouse_id: whBr1PrepId,
      item_id: waterId,
      qty_base_units: 2,
      unit_cost_milli_piasters: 500_000,
    });

    // Purchase 5kg coffee @ 400 EGP/kg into Central Storage => Weighted Avg MUST become 500.00 EGP/kg!
    const supplier = await postAction<{ id: string }>(
      page.request,
      baseUrl,
      'inventory.supplier.create',
      { name: 'محمصة النيل للبن', phone: '01011223344' },
    );
    const purRes = await page.request.post(`${baseUrl}/api/purchases/record`, {
      data: {
        branch_id: branch1Id,
        warehouse_id: whCentralId,
        supplier_id: supplier.id,
        invoice_number: 'WH-PUR-101',
        invoice_date: today,
        lines: [
          {
            item_id: coffeeId,
            purchase_qty: 5,
            quantity_base_units: 5_000,
            unit_cost_milli_piasters: 40_000, // 400.00 EGP/kg
            line_net_piasters: 200_000, // 2,000.00 EGP
            line_vat_piasters: 28_000, // 280.00 EGP VAT
          },
        ],
      },
    });
    expect(purRes.status()).toBe(200);

    // Verify coffee balance in Central Storage = 10,000g and avg_cost = 50,000 milli-piasters (500 EGP/kg)
    const balancesAfterPur = await postAction<{
      items: Array<{
        itemId: string;
        onHandBaseUnits: number;
        avgCostMilliPiasters: number | null;
      }>;
    }>(page.request, baseUrl, 'inventory.stock.getBalances', {
      warehouse_id: whCentralId,
    });
    const coffeeBal = balancesAfterPur.items.find((i) => i.itemId === coffeeId);
    expect(coffeeBal?.onHandBaseUnits).toBe(10_000);
    expect(coffeeBal?.avgCostMilliPiasters).toBe(50_000);

    // =========================================================================
    // 4. Two-Step Warehouse Transfers:
    //    (A) Central -> Branch 1 Prep (Full receipt, verifying in-transit first)
    //    (B) Central -> Branch 2 Zamalek (Inter-branch with 100g coffee transit shortage = 50.00 EGP)
    // =========================================================================
    const trf1 = await postAction<{ transfer_id: string; status: string }>(
      page.request,
      baseUrl,
      'inventory.transfer.dispatch',
      {
        from_warehouse_id: whCentralId,
        to_warehouse_id: whBr1PrepId,
        items: [
          { item_id: coffeeId, quantity_base_units: 2_000 },
          { item_id: milkId, quantity_base_units: 3_000 },
          { item_id: syrupId, quantity_base_units: 500 },
        ],
        notes: 'تموين مخزن البار اليومي',
      },
    );
    expect(trf1.status).toBe('in_transit');

    // Verify in-transit snapshot before confirmReceive
    const matrixInTransit = await postAction<BranchMatrixOutput>(
      page.request,
      baseUrl,
      'inventory.stock.branchMatrix',
      {},
    );
    expect(matrixInTransit.in_transit_transfers_count).toBe(1);
    expect(getWarehouseQty(matrixInTransit, coffeeId, whCentralId).qty).toBe(8_000);
    expect(getWarehouseQty(matrixInTransit, coffeeId, whBr1PrepId)).toEqual({
      qty: 0,
      inTransitIn: 2_000,
    });

    // Confirm full receipt into Branch 1 Prep Warehouse
    await postAction(page.request, baseUrl, 'inventory.transfer.confirmReceive', {
      transfer_id: trf1.transfer_id,
      notes: 'تم الاستلام بالكامل في مخزن البار',
    });

    // Inter-branch transfer: Central (Branch 1) -> Zamalek (Branch 2) with 100g coffee shortage
    const trf2 = await postAction<{ transfer_id: string }>(
      page.request,
      baseUrl,
      'inventory.transfer.dispatch',
      {
        from_warehouse_id: whCentralId,
        to_warehouse_id: whBranch2Id,
        items: [
          { item_id: coffeeId, quantity_base_units: 1_000 },
          { item_id: milkId, quantity_base_units: 1_000 },
        ],
        notes: 'توريد لفرع الزمالك',
      },
    );

    const trf2Recv = await postAction<{
      status: string;
      total_shortage_units: number;
      shortage_journal_entry_id: string | null;
    }>(page.request, baseUrl, 'inventory.transfer.confirmReceive', {
      transfer_id: trf2.transfer_id,
      received_items: [
        { item_id: coffeeId, received_quantity_base_units: 900 }, // 100g short = 50.00 EGP
        { item_id: milkId, received_quantity_base_units: 1_000 },
      ],
      notes: 'عجز 100 جم بن أثناء النقل لفرع الزمالك',
    });
    expect(trf2Recv.total_shortage_units).toBe(100);
    expect(trf2Recv.shortage_journal_entry_id).not.toBeNull();

    // =========================================================================
    // 5. POS Sales in Branch 1 — Recipe + 80% Yield + Modifier + Ready Item (Auto-86)
    //    Expected deductions ONLY from wh_br1_main (Branch 1 Prep Warehouse):
    //    - 3x Mocha Caramel (1 with Extra Shot +10g coffee):
    //        Coffee: 3*20 + 10 = 70g | Milk: 3*200 = 600ml | Syrup: 3*30 = 90ml
    //    - 2x Iced Latte (80% yield on 160ml milk => 200ml actual each):
    //        Coffee: 2*20 = 40g      | Milk: 2*200 = 400ml
    //    - 2x Mineral Water (ready_item, auto_86_on_zero_stock):
    //        Water: 2 pieces => balance drops to 0 => auto-86 triggered!
    //    Total deducted from wh_br1_main:
    //      Coffee = 110g (55.00 EGP) | Milk = 1,000ml (40.00 EGP)
    //      Syrup  = 90ml (9.00 EGP)  | Water = 2 pcs (10.00 EGP)
    //      TOTAL COGS = 55 + 40 + 9 + 10 = 114.00 EGP (11,400 piasters)
    // =========================================================================
    const shift = await postAction<{ shift_id: string }>(
      page.request,
      baseUrl,
      'pos.shift.open',
      {
        branch_id: branch1Id,
        device_id: 'device_srv_br1',
        cashier_user_id: ownerUserId,
        tax_policy_id: 'tax_policy_br1_v1',
        opening_float_piasters: 50_000,
      },
    );

    const order = await postAction<{ order_id: string }>(
      page.request,
      baseUrl,
      'pos.order.create',
      {
        branch_id: branch1Id,
        shift_id: shift.shift_id,
        order_type: 'takeaway',
      },
    );

    await postAction(page.request, baseUrl, 'pos.order.addItems', {
      order_id: order.order_id,
      items: [
        { item_id: mochaId, quantity: 2 }, // 228.00 EGP
        { item_id: mochaId, quantity: 1, modifier_ids: [extraShotModId] }, // 114.00 + 22.80 = 136.80 EGP
        { item_id: icedLatteId, quantity: 2 }, // 228.00 EGP
        { item_id: waterId, quantity: 2 }, // 22.80 EGP
      ],
    });
    // Total gross = 228 + 136.80 + 228 + 22.80 = 615.60 EGP (61,560 piasters)
    // Net revenue = 540.00 EGP (54,000 piasters) + 14% VAT = 75.60 EGP (7,560 piasters)
    await postAction(page.request, baseUrl, 'pos.order.payAndComplete', {
      order_id: order.order_id,
      payments: [{ payment_method: 'cash', amount_piasters: 61_560 }],
    });

    // Verify exact balances across ALL 3 WAREHOUSES immediately after POS sale
    const matrixAfterSale = await postAction<BranchMatrixOutput>(
      page.request,
      baseUrl,
      'inventory.stock.branchMatrix',
      {},
    );
    // Branch 1 Prep Warehouse (DEDUCTED accurately)
    expect(getWarehouseQty(matrixAfterSale, coffeeId, whBr1PrepId).qty).toBe(1_890); // 2,000 - 110
    expect(getWarehouseQty(matrixAfterSale, milkId, whBr1PrepId).qty).toBe(2_000); // 3,000 - 1,000
    expect(getWarehouseQty(matrixAfterSale, syrupId, whBr1PrepId).qty).toBe(410); // 500 - 90
    expect(getWarehouseQty(matrixAfterSale, waterId, whBr1PrepId).qty).toBe(0); // 2 - 2

    // Branch 1 Central Storage (COMPLETELY UNTOUCHED by POS sale!)
    expect(getWarehouseQty(matrixAfterSale, coffeeId, whCentralId).qty).toBe(7_000);
    expect(getWarehouseQty(matrixAfterSale, milkId, whCentralId).qty).toBe(6_000);
    expect(getWarehouseQty(matrixAfterSale, syrupId, whCentralId).qty).toBe(1_500);

    // Branch 2 Zamalek Warehouse (COMPLETELY UNTOUCHED by Branch 1 POS sale!)
    expect(getWarehouseQty(matrixAfterSale, coffeeId, whBranch2Id).qty).toBe(900);
    expect(getWarehouseQty(matrixAfterSale, milkId, whBranch2Id).qty).toBe(1_000);

    // Verify auto-86 blocked selling mineral water again while stock is 0
    const blockedOrder = await postAction<{ order_id: string }>(
      page.request,
      baseUrl,
      'pos.order.create',
      {
        branch_id: branch1Id,
        shift_id: shift.shift_id,
        order_type: 'takeaway',
      },
    );
    const blockedAddRes = await page.request.post(`${baseUrl}/api/action`, {
      data: {
        action: 'pos.order.addItems',
        payload: {
          order_id: blockedOrder.order_id,
          items: [{ item_id: waterId, quantity: 1 }],
        },
      },
    });
    expect(blockedAddRes.status()).toBeGreaterThanOrEqual(400);

    // =========================================================================
    // 6. Physical Reconciliation (Shortage + Overage) in Branch 1 + Waste in Branch 2
    // =========================================================================
    // Reconcile wh_br1_main:
    //   Coffee: system 1,890g -> counted 1,840g (-50g shortage = 25.00 EGP DR 5030 / CR 1210)
    //   Milk:   system 2,000ml -> counted 2,050ml (+50ml overage = 2.00 EGP DR 1210 / CR 5030)
    const reconRes = await postAction<{ journal_entry_id: string | null }>(
      page.request,
      baseUrl,
      'inventory.stock.reconcile',
      {
        warehouse_id: whBr1PrepId,
        counted_lines: [
          { item_id: coffeeId, counted_qty_base_units: 1_840 },
          { item_id: milkId, counted_qty_base_units: 2_050 },
        ],
        approved_by_user_id: ownerUserId,
        as_of_date: today,
      },
    );
    expect(reconRes.journal_entry_id).not.toBeNull();

    // Record 100ml milk waste in Branch 2 Zamalek (4.00 EGP DR 5020 / CR 1210)
    await postAction(page.request, baseUrl, 'inventory.stock.recordWaste', {
      warehouse_id: whBranch2Id,
      item_id: milkId,
      qty_base_units: 100,
      reason: 'هالك لبن — فرع الزمالك',
    });

    // Final Multi-Warehouse Matrix Verification
    const finalMatrix = await postAction<BranchMatrixOutput>(
      page.request,
      baseUrl,
      'inventory.stock.branchMatrix',
      {},
    );
    expect(finalMatrix.warehouses.length).toBe(3);
    expect(getWarehouseQty(finalMatrix, coffeeId, whBr1PrepId).qty).toBe(1_840);
    expect(getWarehouseQty(finalMatrix, milkId, whBr1PrepId).qty).toBe(2_050);
    expect(getWarehouseQty(finalMatrix, syrupId, whBr1PrepId).qty).toBe(410);
    expect(getWarehouseQty(finalMatrix, coffeeId, whCentralId).qty).toBe(7_000);
    expect(getWarehouseQty(finalMatrix, milkId, whCentralId).qty).toBe(6_000);
    expect(getWarehouseQty(finalMatrix, syrupId, whCentralId).qty).toBe(1_500);
    expect(getWarehouseQty(finalMatrix, coffeeId, whBranch2Id).qty).toBe(900);
    expect(getWarehouseQty(finalMatrix, milkId, whBranch2Id).qty).toBe(900); // 1,000 - 100 waste

    // =========================================================================
    // 7. Financial & Stock-vs-GL Parity Verification (0-Piaster Variance Everywhere!)
    //    Total physical inventory value across all 3 warehouses:
    //    - Coffee: (1,840 + 7,000 + 900) = 9,740g * 0.50 = 4,870.00 EGP
    //    - Milk:   (2,050 + 6,000 + 900) = 8,950ml * 0.04 = 358.00 EGP
    //    - Syrup:  (410 + 1,500)         = 1,910ml * 0.10 = 191.00 EGP
    //    - Water:  0 pieces                               =   0.00 EGP
    //    GLOBAL TOTAL INVENTORY = 4,870 + 358 + 191 = 5,419.00 EGP (541,900 piasters)
    //    - Branch 1 (Prep + Central):
    //        Coffee 8,840g (4,420) + Milk 8,050ml (322) + Syrup 1,910ml (191) = 4,933.00 EGP (493,300)
    //    - Branch 2 (Zamalek):
    //        Coffee 900g (450) + Milk 900ml (36) = 486.00 EGP (48,600)
    // =========================================================================
    const stockLedgerBr1 = await runReport<StockLedgerReport>(
      page.request,
      baseUrl,
      'stock_ledger',
      { branch_id: branch1Id, from_date: today, to_date: today },
    );
    expect(stockLedgerBr1.parity.ok).toBe(true);
    expect(stockLedgerBr1.variance_piasters).toBe(0);
    expect(stockLedgerBr1.stock_ledger_valuation_piasters).toBe(493_300);
    expect(stockLedgerBr1.gl_inventory_asset_piasters).toBe(493_300);

    const stockLedgerBr2 = await runReport<StockLedgerReport>(
      page.request,
      baseUrl,
      'stock_ledger',
      { branch_id: branch2Id, from_date: today, to_date: today },
    );
    expect(stockLedgerBr2.parity.ok).toBe(true);
    expect(stockLedgerBr2.variance_piasters).toBe(0);
    expect(stockLedgerBr2.stock_ledger_valuation_piasters).toBe(48_600);
    expect(stockLedgerBr2.gl_inventory_asset_piasters).toBe(48_600);

    const stockLedgerAll = await runReport<StockLedgerReport>(
      page.request,
      baseUrl,
      'stock_ledger',
      { branch_id: 'all', from_date: today, to_date: today },
    );
    expect(stockLedgerAll.parity.ok).toBe(true);
    expect(stockLedgerAll.variance_piasters).toBe(0);
    expect(stockLedgerAll.stock_ledger_valuation_piasters).toBe(541_900);
    expect(stockLedgerAll.gl_inventory_asset_piasters).toBe(541_900);

    // Check Branch 1 P&L (COGS === 114.00 EGP exact, Revenue === 540.00 EGP, Recon Net === 23.00 EGP)
    const overviewBr1Res = await page.request.get(
      `${baseUrl}/api/accounting/overview?branch_id=${branch1Id}&from_date=${today}&to_date=${today}&year=${String(nowYear)}&month=${String(nowMonth)}`,
    );
    expect(overviewBr1Res.status()).toBe(200);
    const overviewBr1 = (await overviewBr1Res.json()) as AccountingOverviewResponse;
    expect(overviewBr1.balances.is_balanced).toBe(true);
    expect(
      overviewBr1.balances.total_debits_piasters - overviewBr1.balances.total_credits_piasters,
    ).toBe(0);
    expect(overviewBr1.pnl.total_revenue_piasters).toBe(54_000); // 540.00 EGP
    expect(overviewBr1.pnl.cogs_piasters).toBe(11_400); // 114.00 EGP exact!
    expect(overviewBr1.pnl.total_expense_piasters).toBe(13_700); // 114 COGS + 25 shortage - 2 overage = 137.00 EGP
    expect(overviewBr1.pnl.net_profit_piasters).toBe(40_300); // 540 - 137 = 403.00 EGP exact!

    // Check Global Balance Sheet across ALL branches (0 variance!)
    const globalBs = await runReport<BalanceSheetReport>(
      page.request,
      baseUrl,
      'balance_sheet',
      { branch_id: 'all', as_of_date: today },
    );
    expect(globalBs.parity.ok).toBe(true);
    expect(globalBs.variance_piasters).toBe(0);

    // =========================================================================
    // 8. Live Browser UI Verification across Stock, Catalog, Purchases & Reports
    // =========================================================================
    await page.goto(`${baseUrl}/stock`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('مخزن التخزين المركزي').first()).toBeVisible();
    await expect(page.getByText('حبوب بن إسبريسو').first()).toBeVisible();

    await page.goto(`${baseUrl}/catalog`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('موكا كراميل').first()).toBeVisible();
    await expect(page.getByText('آيس لاتيه خاص').first()).toBeVisible();

    await page.goto(`${baseUrl}/purchases`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('WH-PUR-101').first()).toBeVisible();

    await page.goto(`${baseUrl}/reports`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/حركة المخزون ومطابقة الدفتر|Stock Ledger/).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
