import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  loginViaPinPad,
  startIsolatedNexCoreServer,
  type LiveServerHandle,
} from './helpers/live-server.js';

let server: LiveServerHandle | undefined;
let isolatedHomeDir: string | undefined;

test.describe('Phase 14 — Non-POS NexCore & NexCustody Live E2E', () => {
  test.beforeAll(async () => {
    isolatedHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-e2e-p14-home-'));
    server = await startIsolatedNexCoreServer('demo', {
      NEXCORE_HOME: isolatedHomeDir,
      NEXCORE_DEV_PIN: '999999',
    });
  });

  test.afterAll(async () => {
    await server?.stop();
    if (isolatedHomeDir && fs.existsSync(isolatedHomeDir)) {
      fs.rmSync(isolatedHomeDir, { recursive: true, force: true });
    }
  });

  test('disables NexCash & NexKitchen manually, verifies adaptive Dashboard, 0 403s in Ctrl+K, NexCustody 5 tabs & 0-variance Settlement', async ({
    page,
  }) => {
    if (!server) {
      throw new Error('E2E server not started');
    }
    const srv = server;
    const forbiddenResponses: string[] = [];
    page.on('response', (res) => {
      if (res.status() === 403) {
        forbiddenResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    await loginViaPinPad(page, srv.url, '0000');

    // 1. Settings -> Plugins: confirm Presets grid is removed (pure Manual Mode) & disable NexCash + NexKitchen
    await page.goto(`${srv.url}/settings/plugins`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('اختيار نوع النشاط (Presets)')).toHaveCount(0);

    // Disable NexCash via authenticated API with Developer PIN (ensures clean toggle for non-POS mode)
    const toggleOffRes = await page.evaluate(async () => {
      const r1 = await fetch('/api/plugins/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: 'nexcore.plugin.nexcash',
          enabled: false,
          cascade_dependents: true,
          developer_pin: '999999',
        }),
      });
      return r1.status;
    });
    expect(toggleOffRes).toBe(200);

    // 2. Dashboard adapts cleanly with NexCash disabled
    await page.goto(`${srv.url}/dashboard`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('إجمالي السيولة والخزائن')).toBeVisible();

    // 3. Ctrl+K AwesomeBar triggers ZERO 403 errors
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    expect(forbiddenResponses).toEqual([]);

    // 4. NexCustody 5 tabs workflow
    await page.goto(`${srv.url}/custody/wallets`, { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('مثال: عهدة التشغيل الرئيسية').fill('عهدة E2E الاختبارية');
    await page.getByRole('button', { name: 'حفظ العهدة' }).click();
    await expect(page.locator('span', { hasText: 'عهدة E2E الاختبارية' }).first()).toBeVisible();

    // P1-R3-01 E2E: create a second custody wallet with non-zero opening balance + live Owner PIN
    await page.getByPlaceholder('مثال: عهدة التشغيل الرئيسية').fill('خزينة افتتاحية E2E');
    await page.getByPlaceholder('0.00').fill('2500');
    await page.getByPlaceholder('••••').fill('0000');
    await page.getByRole('button', { name: 'حفظ العهدة' }).click();
    await expect(page.locator('span', { hasText: 'خزينة افتتاحية E2E' }).first()).toBeVisible();
    await expect(page.locator('span', { hasText: /2,500\.00/ }).first()).toBeVisible();

    // Add revenue source + daily revenue
    await page.locator('[data-testid="custody-tab-revenues"]').click();
    await page.getByPlaceholder('اسم المصدر (مثال: تذاكر الدخول / إيجار)').fill('مصدر إيراد E2E');
    await page.getByRole('button', { name: 'إضافة مصدر' }).click();
    await expect(page.locator('p', { hasText: 'مصدر إيراد E2E' }).first()).toBeVisible();

    await page.getByPlaceholder('المبلغ (ج.م)').first().fill('5000');
    await page.getByRole('button', { name: 'توريد الإيراد' }).click();
    await expect(page.getByText(/5,000/).first()).toBeVisible();

    // Spend tab
    await page.locator('[data-testid="custody-tab-spend"]').click();
    await page.getByPlaceholder('المبلغ (ج.م)').first().fill('1200');
    await page.getByPlaceholder('البيان').fill('صيانة اختبارية E2E');
    await page.getByRole('button', { name: 'تسجيل الصرف' }).click();
    await expect(page.getByText('صيانة اختبارية E2E').first()).toBeVisible();

    // Overview & Settlement tabs -> verify 0 variance
    await page.locator('[data-testid="custody-tab-overview"]').click();
    await expect(page.getByText('إجمالي السيولة').first()).toBeVisible();

    await page.locator('[data-testid="custody-tab-settlement"]').click();
    await expect(page.getByText('كشف تصفية العهدة:').first()).toBeVisible();
    await expect(page.getByText(/فرق التطابق:\s*0\.00/).first()).toBeVisible();

    // 5. Accounting shift-free backoffice expense & supplier bill tabs accessible without POS
    await page.goto(`${srv.url}/accounting/bills`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'فاتورة مورد' })).toBeVisible();
    expect(forbiddenResponses).toEqual([]);
  });
});
