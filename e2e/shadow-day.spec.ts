import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { buildMultiSheetXlsxBuffer } from '../packages/core/dist/index.js';
import {
  loginViaPinPad,
  startIsolatedNexCoreServer,
  type LiveServerHandle,
} from './helpers/live-server.js';

let server: LiveServerHandle | undefined;
let tempXlsxPath = '';

function getServer(): LiveServerHandle {
  if (!server) {
    throw new Error('Isolated E2E server did not start');
  }
  return server;
}

test.describe('Station 3 — Shadow Day Live UI E2E (Data Import, Open Tables, Modifiers, Fixed EGP Discount, Phase 13 Polish)', () => {
  test.beforeAll(async () => {
    server = await startIsolatedNexCoreServer('fresh');
    const wb = buildMultiSheetXlsxBuffer([
      {
        name: 'الفئات',
        headers: ['الاسم', 'الترتيب'],
        rows: [
          ['مشروبات', 1],
          ['مأكولات', 2],
        ],
      },
      {
        name: 'الخامات',
        headers: ['الاسم', 'الكود', 'الفئة', 'الوحدة', 'التكلفة_جنيه', 'حد_الطلب'],
        rows: [
          ['بن عربي فاخر', 'RAW-COF-E2E', 'مشروبات', 'gram', 0.5, 200],
          ['حليب طازج', 'RAW-MLK-E2E', 'مشروبات', 'ml', 0.04, 1000],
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
        ],
        rows: [
          ['كابتشينو اليوم الموازي', 'BEV-CAP-E2E', 'مشروبات', 'recipe_item', 90, 0, 'bar', 'نعم'],
          ['كرواسون زبدة', 'FOOD-CRO-E2E', 'مأكولات', 'ready_item', 60, 20, 'kitchen', 'نعم'],
        ],
      },
      {
        name: 'التعديلات',
        headers: ['اسم_المجموعة', 'اسم_الصنف', 'اسم_التعديل', 'السلوك', 'السعر_جنيه', 'الحد_الأدنى', 'الحد_الأقصى'],
        rows: [
          ['إضافات الكابتشينو', 'كابتشينو اليوم الموازي', 'فانيليا إضافية', 'add', 15, 0, 2],
          ['إضافات الكابتشينو', 'كابتشينو اليوم الموازي', 'بدون سكر', 'free_note', 0, 0, 2],
        ],
      },
      {
        name: 'الوصفات',
        headers: ['اسم_الصنف', 'اسم_الخامة', 'الكمية_بالوحدة_الأساسية', 'نسبة_الهالك_نقطة_أساس'],
        rows: [
          ['كابتشينو اليوم الموازي', 'بن عربي فاخر', 20, 10000],
          ['كابتشينو اليوم الموازي', 'حليب طازج', 200, 10000],
        ],
      },
      {
        name: 'الطاولات',
        headers: ['كود_الطاولة', 'القسم', 'عدد_المقاعد'],
        rows: [['T-10', 'الصالة الرئيسية', 4]],
      },
      {
        name: 'العملاء',
        headers: ['الاسم', 'الهاتف', 'العنوان'],
        rows: [['كريم حسام', '01099887766', '10 شارع الهرم، الجيزة']],
      },
      {
        name: 'الموردين',
        headers: ['الاسم', 'الهاتف', 'شروط_الدفع'],
        rows: [['مورد القهوة الذهبية', '01288776655', 'نقدي']],
      },
      {
        name: 'الأرصدة_الافتتاحية',
        headers: ['النوع', 'الاسم_أو_كود_الحساب', 'الكمية', 'التكلفة_أو_المبلغ_جنيه', 'ملاحظات'],
        rows: [
          ['مخزون', 'بن عربي فاخر', 2000, 0.5, 'رصيد افتتاحي بن'],
          ['مخزون', 'حليب طازج', 5000, 0.04, 'رصيد افتتاحي حليب'],
          ['مخزون', 'كرواسون زبدة', 30, 20, 'رصيد افتتاحي كرواسون'],
          ['نقدية', '1020', 5000, 5000, 'رصيد افتتاحي خزنة'],
        ],
      },
    ]);
    tempXlsxPath = path.join(os.tmpdir(), `nexcore-shadow-e2e-${String(Date.now())}.xlsx`);
    fs.writeFileSync(tempXlsxPath, wb);
  });

  test.afterAll(async () => {
    await server?.stop();
    if (tempXlsxPath && fs.existsSync(tempXlsxPath)) {
      fs.rmSync(tempXlsxPath, { force: true });
    }
  });

  test('runs live Settings Excel Import, POS open table + modifiers + KDS + Pre-Check + fixed EGP discount + delivery lookup + NexBooks dynamic Trial Balance', async ({
    page,
  }) => {
    const baseUrl = getServer().url;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await loginViaPinPad(page, baseUrl, '0000');

    // Handle mandatory first-login default PIN rotation (0000 -> 4321) on fresh company mode
    let ownerPin = '0000';
    const changePinModal = page.locator('[data-testid="change-default-pin-modal"]');
    if (await changePinModal.isVisible({ timeout: 3_000 }).catch(() => false)) {
      const pinInputs = changePinModal.locator('input[type="password"]');
      await pinInputs.nth(0).fill('0000');
      await pinInputs.nth(1).fill('4321');
      await pinInputs.nth(2).fill('4321');
      await changePinModal.locator('button[type="submit"]').click();
      await expect(changePinModal).toHaveCount(0, { timeout: 10_000 });
      ownerPin = '4321';
    }

    // 1. Settings -> Owner Data Import tab -> upload .xlsx -> Dry-Run preview -> Import with Owner PIN
    await page.goto(`${baseUrl}/settings/import`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('استيراد بيانات النشاط من Excel')).toBeVisible();
    // Ensure zero legacy branding appears anywhere on the import screen
    await expect(page.locator('body')).not.toContainText('NexCash.xlsm');

    const fileInput = page.locator('[data-testid="onboarding-excel-input"]');
    await fileInput.setInputFiles(tempXlsxPath);

    await expect(page.getByText('معاينة قبل الحفظ')).toBeVisible({ timeout: 15_000 });
    const pinField = page.locator('input[type="password"][placeholder="••••"]');
    await expect(pinField).toBeVisible();
    await pinField.fill(ownerPin);

    await page.getByRole('button', { name: 'تنفيذ الاستيراد' }).click();
    await expect(page.getByText('تم اكتمال الاستيراد بنجاح!')).toBeVisible({
      timeout: 20_000,
    });

    // 2. Open Cashier Shift via official action so POS is immediately ready
    const shiftRes = await page.request.post(`${baseUrl}/api/action`, {
      data: {
        action: 'pos.shift.open',
        payload: {
          branch_id: 'branch_br1',
          device_id: 'device_srv_br1',
          cashier_user_id: 'user_owner_default',
          tax_policy_id: 'tax_policy_br1_v1',
          opening_float_piasters: 50_000,
        },
      },
    });
    expect(shiftRes.status()).toBe(200);

    // 3. POS -> Dine-In Table T-10 -> Touch Modifiers Modal + Kitchen Note -> Send to Kitchen
    await page.goto(`${baseUrl}/pos`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('كابتشينو اليوم الموازي')).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: 'صالة' }).click();
    const tableSelect = page.locator('select').filter({ hasText: 'T-10' }).first();
    await expect(tableSelect).toBeVisible();
    const t10Val = await tableSelect
      .locator('option', { hasText: 'T-10' })
      .first()
      .getAttribute('value');
    expect(t10Val).toBeTruthy();
    await tableSelect.selectOption(t10Val ?? '');

    // Clicking item with attached modifiers opens Touch Modifiers & Notes Modal
    await page.getByRole('button', { name: /كابتشينو اليوم الموازي/ }).first().click();
    await expect(page.getByText('إضافات الكابتشينو')).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /فانيليا إضافية/ }).click();
    const noteInput = page.locator('input[placeholder*="سكر زيادة"]');
    await noteInput.fill('ساخن جداً');
    await page.getByRole('button', { name: /إضافة للسلة/ }).click();

    // Send Round 1 to Kitchen (leaves table T-10 open!)
    await page.getByRole('button', { name: 'إرسال للمطبخ' }).click();
    await expect(page.getByText('طاولة مفتوحة')).toBeVisible({ timeout: 15_000 });

    // 4. Verify KDS shows modifier + note, then click "فتح بالكاشير" from Floor Plan
    await page.goto(`${baseUrl}/kds`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('كابتشينو اليوم الموازي')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('فانيليا إضافية')).toBeVisible();
    await expect(page.getByText(/ساخن جداً/)).toBeVisible();

    await page.getByRole('button', { name: /خريطة الطاولات/ }).click();
    await expect(page.getByRole('button', { name: 'فتح بالكاشير', exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await page.getByRole('button', { name: 'فتح بالكاشير', exact: true }).click();

    // 5. Back on POS with Table T-10 auto-loaded -> Add Round 2 item + Fixed EGP discount + Checkout
    await expect(page.getByText('طاولة مفتوحة')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: /كرواسون زبدة/ }).first().click();

    // Verify Pre-Check button exists on open table
    await expect(page.getByRole('button', { name: 'شيك مبدئي' })).toBeVisible();

    // Apply Fixed EGP Discount (10 EGP) via the new مبلغ (ج.م) toggle in Discount Modal
    await page.getByRole('button', { name: /إضافة خصم على الفاتورة/ }).click();
    await page.getByRole('button', { name: 'مبلغ (ج.م)' }).click();
    const discDialog = page.locator('[role="dialog"]').last();
    await discDialog.locator('input[type="number"]').fill('10');
    await discDialog.getByRole('button', { name: 'تطبيق الخصم' }).click();

    // Pay & close the open dine-in table
    await page.getByRole('button', { name: 'إتمام البيع' }).click();
    await expect(page.getByText('طاولة مفتوحة')).toHaveCount(0, { timeout: 15_000 });

    // 6. Delivery phone auto-lookup test (3+ digits -> matches imported customer "كريم حسام")
    await page.getByRole('button', { name: 'دليفري' }).click();
    const phoneInput = page.locator('input[type="tel"]').first();
    await expect(phoneInput).toBeVisible({ timeout: 10_000 });
    await phoneInput.fill('0109988');
    await expect(page.getByText('كريم حسام')).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /كريم حسام/ }).click();
    await expect(phoneInput.locator('..').locator('input').nth(2)).toHaveValue(
      '10 شارع الهرم، الجيزة',
    );

    // 7. Phase 13 Cosmetic Fixes & NexBooks UI check (dynamic Trial Balance account count — NOT hardcoded "35 حساب")
    await page.goto(`${baseUrl}/accounting/trial`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/ميزان المراجعة \(\d+ حساب\)/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('ميزان المراجعة (35 حساب)')).toHaveCount(0);

    // Check NexBooks Manual Journal Voucher & Cost Center UI (Phase 13 wiring in Operations tab)
    await page.goto(`${baseUrl}/accounting/operations`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'حفظ كمسودة' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('مركز التكلفة (اختياري)').first()).toBeVisible({ timeout: 15_000 });

    // 8. Verify 0-piaster Stock-vs-GL and Balance Sheet parity via live Reports API
    const today = new Date().toISOString().slice(0, 10);
    const bsRes = await page.request.post(`${baseUrl}/api/reports/run`, {
      data: {
        report_id: 'balance_sheet',
        filters: { branch_id: 'branch_br1', as_of_date: today },
      },
    });
    expect(bsRes.status()).toBe(200);
    const bsBody = (await bsRes.json()) as { ok: boolean; report: { variance_piasters: number } };
    expect(bsBody.ok).toBe(true);
    expect(bsBody.report.variance_piasters).toBe(0);

    const stockRes = await page.request.post(`${baseUrl}/api/reports/run`, {
      data: {
        report_id: 'stock_ledger',
        filters: { branch_id: 'branch_br1' },
      },
    });
    expect(stockRes.status()).toBe(200);
    const stockBody = (await stockRes.json()) as {
      ok: boolean;
      report: { variance_piasters: number };
    };
    expect(stockBody.ok).toBe(true);
    expect(stockBody.report.variance_piasters).toBe(0);

    expect(pageErrors).toEqual([]);
  });
});
