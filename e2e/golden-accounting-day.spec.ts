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

interface ActionApiResponse<T> {
  ok: boolean;
  result?: {
    data?: T;
  };
  error?: string;
}

interface AccountingOverviewResponse {
  ok: boolean;
  balances: {
    total_debits_piasters: number;
    total_credits_piasters: number;
    trial_balance_debit_piasters: number;
    trial_balance_credit_piasters: number;
    is_balanced: boolean;
    accounts: Array<{
      account_id: string;
      code: string;
      net_balance_piasters: number;
    }>;
  };
  pnl: {
    total_revenue_piasters: number;
    total_expense_piasters: number;
    cogs_piasters: number;
    net_profit_piasters: number;
  };
  vat: {
    net_vat_output_piasters: number;
    net_vat_input_piasters: number;
    net_vat_payable_piasters: number;
  };
}

interface BalanceSheetReport {
  assets_piasters: number;
  liabilities_piasters: number;
  equity_base_piasters: number;
  unclosed_net_pnl_piasters: number;
  equity_with_pnl_piasters: number;
  variance_piasters: number;
  parity: { ok: boolean; variance_piasters: number };
}

interface StockLedgerReport {
  stock_ledger_valuation_piasters: number;
  gl_inventory_asset_piasters: number;
  variance_piasters: number;
  parity: { ok: boolean; variance_piasters: number };
}

interface PosRegisterReport {
  gross_sales_piasters: number;
  refunds_piasters: number;
  net_collected_piasters: number;
  order_vat_piasters: number;
  gl_vat_collected_piasters: number;
  vat_total_piasters: number;
}

interface AgingReport {
  total_outstanding_piasters: number;
  rows: Array<{
    party_type: string;
    party_id: string;
    party_name: string;
    direction: string;
    total_piasters: number;
  }>;
}

async function postAction<T>(
  request: APIRequestContext,
  baseUrl: string,
  action: string,
  payload: Record<string, unknown>,
  extraBody?: Record<string, unknown>,
): Promise<T> {
  const res = await request.post(`${baseUrl}/api/action`, {
    data: {
      action,
      payload,
      ...extraBody,
    },
  });
  const body = (await res.json()) as ActionApiResponse<T>;
  expect(
    res.status(),
    `Action ${action} failed (${String(res.status())}): ${JSON.stringify(body)}`,
  ).toBe(200);
  expect(body.ok, `Action ${action} returned ok=false: ${JSON.stringify(body)}`).toBe(true);
  const out = body.result?.data;
  if (out === undefined) {
    throw new Error(`Action ${action} returned empty payload: ${JSON.stringify(body)}`);
  }
  return out;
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
    throw new Error(`Report ${reportId} returned no report body`);
  }
  return body.report;
}

test.describe('Golden Accounting Day E2E (Zero-Piaster Parity Across 6 Live Reports)', () => {
  test.beforeAll(async () => {
    server = await startIsolatedNexCoreServer('fresh');
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test('executes full 10-step cafe day and verifies 0-piaster variance across all 6 reports', async ({
    page,
  }) => {
    const baseUrl = getServer().url;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const branchId = 'branch_br1';
    const warehouseId = 'wh_br1_main';
    const ownerUserId = 'user_owner_default';
    const today = new Date().toISOString().slice(0, 10);
    const nowYear = Number.parseInt(today.slice(0, 4), 10);
    const nowMonth = Number.parseInt(today.slice(5, 7), 10);

    // Log in via live PIN pad (session HttpOnly cookie shared with page.request)
    await loginViaPinPad(page, baseUrl, '0000');

    // Setup clean catalog: coffee beans (gram), milk (ml), and Golden Latte recipe item
    const coffeeCreateRes = await page.request.post(`${baseUrl}/api/items/create`, {
      data: {
        sku: 'RAW-COFFEE-01',
        name: 'حبوب بن محمصة',
        category_id: 'cat_default',
        item_type: 'raw_ingredient',
        base_unit: 'gram',
        purchase_unit_name: 'kg',
        conversion_to_base: 1000,
        avg_cost_milli_piasters: 50_000, // 50 piasters/g = 500.00 EGP/kg
        sale_price_piasters: 0,
        vat_applicable: 1,
      },
    });
    expect(coffeeCreateRes.status()).toBe(200);
    const coffeeItem = (
      (await coffeeCreateRes.json()) as { ok: boolean; item: { id: string } }
    ).item;

    const milkCreateRes = await page.request.post(`${baseUrl}/api/items/create`, {
      data: {
        sku: 'RAW-MILK-01',
        name: 'لبن طازج',
        category_id: 'cat_default',
        item_type: 'raw_ingredient',
        base_unit: 'ml',
        purchase_unit_name: 'kg',
        conversion_to_base: 1000,
        avg_cost_milli_piasters: 4_000, // 4 piasters/ml = 40.00 EGP/kg
        sale_price_piasters: 0,
        vat_applicable: 1,
      },
    });
    expect(milkCreateRes.status()).toBe(200);
    const milkItem = (
      (await milkCreateRes.json()) as { ok: boolean; item: { id: string } }
    ).item;

    const latteCreateRes = await page.request.post(`${baseUrl}/api/items/create`, {
      data: {
        sku: 'BEV-LATTE-01',
        name: 'لاتيه ذهبي',
        category_id: 'cat_default',
        item_type: 'recipe_item',
        base_unit: 'piece',
        purchase_unit_name: 'piece',
        conversion_to_base: 1,
        avg_cost_milli_piasters: 0,
        sale_price_piasters: 11_400, // 114.00 EGP tax-inclusive => 100.00 net + 14.00 VAT (14%)
        prep_station: 'bar',
        vat_applicable: 1,
      },
    });
    expect(latteCreateRes.status()).toBe(200);
    const latteItem = (
      (await latteCreateRes.json()) as { ok: boolean; item: { id: string } }
    ).item;

    // Recipe: 20g coffee (10.00 EGP) + 200ml milk (8.00 EGP) = 18.00 EGP COGS per cup
    await postAction(page.request, baseUrl, 'inventory.recipe.set', {
      parent_item_id: latteItem.id,
      lines: [
        { ingredient_item_id: coffeeItem.id, quantity_base_units: 20, yield_factor_bps: 10000 },
        { ingredient_item_id: milkItem.id, quantity_base_units: 200, yield_factor_bps: 10000 },
      ],
    });

    // =========================================================================
    // STEP 1: Opening Balance (10,000.00 EGP safe cash + 10kg coffee @ 500 EGP = 5,000.00 EGP)
    // =========================================================================
    await postAction(
      page.request,
      baseUrl,
      'accounting.openingBalance.set',
      {
        branch_id: branchId,
        account_id: 'acc_1020', // main_safe
        amount_piasters: 1_000_000, // 10,000.00 EGP
        as_of_date: today,
        description: 'رصيد افتتاحي نقدية الخزنة — اليوم الذهبي',
      },
      { owner_pin: '0000' },
    );

    await postAction(page.request, baseUrl, 'inventory.stock.opening', {
      warehouse_id: warehouseId,
      item_id: coffeeItem.id,
      qty_base_units: 10_000, // 10 kg = 10,000 g
      unit_cost_milli_piasters: 50_000, // 500.00 EGP/kg => 5,000.00 EGP total
    });

    // =========================================================================
    // STEP 2: Credit Purchase (5kg milk @ 40 EGP = 200.00 net + 28.00 VAT = 228.00 payable)
    // =========================================================================
    const supplier = await postAction<{ id: string }>(
      page.request,
      baseUrl,
      'inventory.supplier.create',
      {
        name: 'مورد ألبان النيل',
        phone: '01099998888',
      },
    );

    const purchaseRes = await page.request.post(`${baseUrl}/api/purchases/record`, {
      data: {
        branch_id: branchId,
        warehouse_id: warehouseId,
        supplier_id: supplier.id,
        invoice_number: 'GD-PUR-001',
        invoice_date: today,
        lines: [
          {
            item_id: milkItem.id,
            purchase_qty: 5, // 5 kg
            quantity_base_units: 5_000, // 5,000 ml
            unit_cost_milli_piasters: 4_000,
            line_net_piasters: 20_000, // 200.00 EGP
            line_vat_piasters: 2_800, // 28.00 EGP (14% input VAT)
          },
        ],
      },
    });
    const purchaseBody = (await purchaseRes.json()) as {
      ok: boolean;
      error?: string;
      purchase?: { purchase_invoice_id: string; total_piasters: number };
    };
    expect(
      purchaseRes.status(),
      `Purchase record failed: ${JSON.stringify(purchaseBody)}`,
    ).toBe(200);
    expect(purchaseBody.purchase?.total_piasters).toBe(22_800);
    const purchaseInvoiceId = purchaseBody.purchase?.purchase_invoice_id ?? '';

    // =========================================================================
    // STEP 3: Partial Supplier Settlement (100.00 EGP from main_safe => 128.00 EGP remaining)
    // =========================================================================
    const settleRes = await page.request.post(`${baseUrl}/api/purchases/settle`, {
      data: {
        purchase_invoice_id: purchaseInvoiceId,
        amount_piasters: 10_000, // 100.00 EGP
        paid_from_account_role: 'main_safe',
      },
    });
    const settleBody = (await settleRes.json()) as {
      ok: boolean;
      error?: string;
      settlement?: { remaining_payable_piasters: number };
    };
    expect(
      settleRes.status(),
      `Purchase settle failed: ${JSON.stringify(settleBody)}`,
    ).toBe(200);
    expect(settleBody.settlement?.remaining_payable_piasters).toBe(12_800);

    // =========================================================================
    // STEP 4: Open Cashier Shift with 1,000.00 EGP float
    // =========================================================================
    const shift = await postAction<{ shift_id: string }>(
      page.request,
      baseUrl,
      'pos.shift.open',
      {
        branch_id: branchId,
        device_id: 'device_srv_br1',
        cashier_user_id: ownerUserId,
        tax_policy_id: 'tax_policy_br1_v1',
        opening_float_piasters: 100_000, // 1,000.00 EGP
      },
    );

    // =========================================================================
    // STEP 5: 3 Recipe Sales Orders (Cash, Card, Split Cash+Card) with 14% output VAT
    // =========================================================================
    // Order 1 (Cash): 1x Golden Latte => 114.00 EGP (100 net + 14 VAT, 18 COGS)
    const order1 = await postAction<{ order_id: string }>(
      page.request,
      baseUrl,
      'pos.order.create',
      {
        branch_id: branchId,
        shift_id: shift.shift_id,
        order_type: 'takeaway',
      },
    );
    await postAction(page.request, baseUrl, 'pos.order.addItems', {
      order_id: order1.order_id,
      items: [{ item_id: latteItem.id, quantity: 1 }],
    });
    await postAction(page.request, baseUrl, 'pos.order.payAndComplete', {
      order_id: order1.order_id,
      payments: [{ payment_method: 'cash', amount_piasters: 11_400 }],
    });

    // Order 2 (Card/Visa): 2x Golden Latte => 228.00 EGP (200 net + 28 VAT, 36 COGS)
    const order2 = await postAction<{ order_id: string }>(
      page.request,
      baseUrl,
      'pos.order.create',
      {
        branch_id: branchId,
        shift_id: shift.shift_id,
        order_type: 'takeaway',
      },
    );
    await postAction(page.request, baseUrl, 'pos.order.addItems', {
      order_id: order2.order_id,
      items: [{ item_id: latteItem.id, quantity: 2 }],
    });
    await postAction(page.request, baseUrl, 'pos.order.payAndComplete', {
      order_id: order2.order_id,
      payments: [{ payment_method: 'card', amount_piasters: 22_800 }],
    });

    // Order 3 (Split Cash 114.00 + Card 114.00): 2x Golden Latte => 228.00 EGP
    const order3 = await postAction<{ order_id: string }>(
      page.request,
      baseUrl,
      'pos.order.create',
      {
        branch_id: branchId,
        shift_id: shift.shift_id,
        order_type: 'takeaway',
      },
    );
    await postAction(page.request, baseUrl, 'pos.order.addItems', {
      order_id: order3.order_id,
      items: [{ item_id: latteItem.id, quantity: 2 }],
    });
    await postAction(page.request, baseUrl, 'pos.order.payAndComplete', {
      order_id: order3.order_id,
      payments: [
        { payment_method: 'cash', amount_piasters: 11_400 },
        { payment_method: 'card', amount_piasters: 11_400 },
      ],
    });

    // =========================================================================
    // STEP 6: Full Refund (Order 1) + Partial Refund (1 item from Order 3)
    // =========================================================================
    await postAction(page.request, baseUrl, 'pos.order.refund', {
      order_id: order1.order_id,
      shift_id: shift.shift_id,
      amount_piasters: 11_400, // Full refund of Order 1 (Cash)
      restock: 1,
      reason: 'مرتجع كامل — اليوم الذهبي',
      approved_by_user_id: ownerUserId,
    });

    await postAction(page.request, baseUrl, 'pos.order.refund', {
      order_id: order3.order_id,
      shift_id: shift.shift_id,
      amount_piasters: 11_400, // Partial refund of 1x Golden Latte from Split Order 3 (Cash portion)
      restock: 1,
      reason: 'مرتجع جزئي لصنف واحد — اليوم الذهبي',
      approved_by_user_id: ownerUserId,
    });

    // =========================================================================
    // STEP 7: Waste 0.5 kg milk (500 ml => 20.00 EGP -> 5020)
    // =========================================================================
    await postAction(page.request, baseUrl, 'inventory.stock.recordWaste', {
      warehouse_id: warehouseId,
      item_id: milkItem.id,
      qty_base_units: 500, // 0.5 kg milk => 2,000 piasters = 20.00 EGP
      reason: 'هالك لبن — اليوم الذهبي',
    });

    // =========================================================================
    // STEP 8: Operating Expense 150.00 EGP from main_safe
    // =========================================================================
    await postAction(page.request, baseUrl, 'accounting.expense.record', {
      branch_id: branchId,
      shift_id: shift.shift_id,
      category_id: 'expcat_maint',
      amount_piasters: 15_000, // 150.00 EGP
      paid_from_account_role: 'main_safe',
      notes: 'مصروف تشغيل يومي — اليوم الذهبي',
    });

    // =========================================================================
    // STEP 9: Blind Shift Close with intentional 20.00 EGP cash shortage
    // Expected Cash = 1,000.00 float + 114.00 + 114.00 - 114.00 - 114.00 = 1,000.00 EGP
    // Counted Cash  = 980.00 EGP (98,000 piasters => -2,000 piasters shortage)
    // Expected Card = 228.00 + 114.00 = 342.00 EGP (34,200 piasters)
    // =========================================================================
    const closeRes = await postAction<{
      status: string;
      expected_cash_piasters: number;
      variance_cash_piasters: number;
    }>(page.request, baseUrl, 'pos.shift.closeBlind', {
      shift_id: shift.shift_id,
      counted_cash_piasters: 98_000, // 980.00 EGP
      counted_denominations_json: JSON.stringify([
        { denomination_piasters: 20_000, count: 4 }, // 800.00
        { denomination_piasters: 10_000, count: 1 }, // 100.00
        { denomination_piasters: 2_000, count: 4 }, // 80.00
      ]),
      counted_card_piasters: 34_200, // 342.00 EGP
      counted_wallet_piasters: 0,
      counted_instapay_piasters: 0,
    });
    expect(closeRes.expected_cash_piasters).toBe(100_000);
    expect(closeRes.variance_cash_piasters).toBe(-2_000);
    expect(closeRes.status).toBe('pending_manager_approval');

    // Resolve the 20.00 EGP shortage as shop expense (acc_6060) via Owner PIN
    const resolveRes = await postAction<{ status: string }>(
      page.request,
      baseUrl,
      'pos.shift.resolveDiscrepancy',
      {
        shift_id: shift.shift_id,
        resolution: 'write_off_to_shop',
        approver_user_id: ownerUserId,
        approver_pin: '0000',
        reason: 'اعتماد عجز الوردية المقصود 20 ج.م على المحل — اليوم الذهبي',
      },
    );
    expect(resolveRes.status).toBe('closed');

    // =========================================================================
    // STEP 10: Final Verification Gate — All 6 Live Reports with 0-Piaster Variance
    // =========================================================================
    const overviewRes = await page.request.get(
      `${baseUrl}/api/accounting/overview?branch_id=${branchId}&from_date=${today}&to_date=${today}&year=${String(nowYear)}&month=${String(nowMonth)}`,
    );
    expect(overviewRes.status()).toBe(200);
    const overview = (await overviewRes.json()) as AccountingOverviewResponse;

    // Report 1: Trial Balance (Debit === Credit, 0 variance)
    expect(overview.balances.is_balanced).toBe(true);
    expect(overview.balances.total_debits_piasters).toBeGreaterThan(0);
    expect(
      overview.balances.total_debits_piasters - overview.balances.total_credits_piasters,
    ).toBe(0);
    expect(
      overview.balances.trial_balance_debit_piasters -
        overview.balances.trial_balance_credit_piasters,
    ).toBe(0);

    // Report 2: Profit & Loss (P&L)
    // Net Revenue = 300.00 | COGS = 54.00 | Waste = 20.00 | OpEx = 150.00 | Shortage = 20.00
    // Net Profit = 300 - 54 - 20 - 150 - 20 = 56.00 EGP (5,600 piasters)
    expect(overview.pnl.total_revenue_piasters).toBe(30_000);
    expect(overview.pnl.cogs_piasters).toBe(5_400);
    expect(overview.pnl.total_expense_piasters).toBe(24_400);
    expect(overview.pnl.net_profit_piasters).toBe(5_600);

    // Report 3: Balance Sheet (Assets === Liabilities + Equity + Net Profit, 0 variance)
    const balanceSheet = await runReport<BalanceSheetReport>(
      page.request,
      baseUrl,
      'balance_sheet',
      { branch_id: branchId, as_of_date: today },
    );
    expect(balanceSheet.parity.ok).toBe(true);
    expect(balanceSheet.variance_piasters).toBe(0);
    expect(balanceSheet.assets_piasters).toBe(1_522_600); // 15,226.00 EGP
    expect(balanceSheet.liabilities_piasters).toBe(17_000); // 128 AP + 42 VAT = 170.00 EGP
    expect(balanceSheet.equity_base_piasters).toBe(1_500_000); // 15,000.00 EGP
    expect(balanceSheet.unclosed_net_pnl_piasters).toBe(5_600); // 56.00 EGP
    expect(balanceSheet.assets_piasters).toBe(
      balanceSheet.liabilities_piasters + balanceSheet.equity_with_pnl_piasters,
    );

    // Report 4: Stock-vs-GL Parity (Physical Inventory === GL 1210, 0 variance)
    const stockLedger = await runReport<StockLedgerReport>(
      page.request,
      baseUrl,
      'stock_ledger',
      { branch_id: branchId, from_date: today, to_date: today },
    );
    expect(stockLedger.parity.ok).toBe(true);
    expect(stockLedger.variance_piasters).toBe(0);
    expect(stockLedger.stock_ledger_valuation_piasters).toBe(512_600); // 5,126.00 EGP
    expect(stockLedger.gl_inventory_asset_piasters).toBe(512_600);

    // Report 5: POS Register VAT === GL 2020 Output VAT (0 variance after full + partial refunds)
    const posRegister = await runReport<PosRegisterReport>(
      page.request,
      baseUrl,
      'pos_register',
      { branch_id: branchId, from_date: today, to_date: today },
    );
    expect(posRegister.order_vat_piasters).toBe(4_200); // 42.00 EGP
    expect(posRegister.gl_vat_collected_piasters).toBe(4_200); // 42.00 EGP
    expect(posRegister.order_vat_piasters - posRegister.gl_vat_collected_piasters).toBe(0);
    expect(overview.vat.net_vat_output_piasters).toBe(4_200);
    expect(overview.vat.net_vat_input_piasters).toBe(2_800);
    expect(overview.vat.net_vat_payable_piasters).toBe(1_400); // 42 - 28 = 14.00 EGP net VAT due

    // Report 6: AP Aging (Supplier balance === 128.00 EGP exact)
    const aging = await runReport<AgingReport>(
      page.request,
      baseUrl,
      'ar_ap_aging',
      { branch_id: branchId, as_of_date: today, party_type: 'supplier', only_outstanding: true },
    );
    expect(aging.total_outstanding_piasters).toBe(12_800); // 128.00 EGP
    const supplierRow = aging.rows.find((r) => r.party_id === supplier.id);
    expect(supplierRow).toBeDefined();
    expect(supplierRow?.total_piasters).toBe(12_800);

    // Verify live UI renders Accounting & Reports cleanly with the Golden Day figures
    await page.goto(`${baseUrl}/accounting`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('300.00 ج.م').first()).toBeVisible();
    await expect(page.getByText('56.00 ج.م').first()).toBeVisible();
    await page.goto(`${baseUrl}/reports`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/الميزانية العمومية|Balance Sheet/).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
