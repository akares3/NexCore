import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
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

test.describe('NexCore Core Live Flows (Auth, Auto-Lock, Backups, NexPilot Chat)', () => {
  test.beforeAll(async () => {
    server = await startIsolatedNexCoreServer('demo');
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test('1. PIN login, Auto-Lock, background 401 stays on lock modal (no double-logout), and unlock', async ({
    page,
  }) => {
    const srv = getServer();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await loginViaPinPad(page, srv.url, '0000');

    // Lock screen via topbar lock button
    await page.locator('[data-testid="instant-lock-btn"]').click();
    const lockModal = page.locator('[data-testid="auto-lock-modal"]');
    await expect(lockModal).toBeVisible();

    // Trigger a background 401 while locked — must NOT bounce user to LoginScreen
    const bgStatus = await page.evaluate(async () => {
      const res = await fetch('/api/bootstrap', { credentials: 'include' });
      return res.status;
    });
    expect(bgStatus).toBe(401);

    // Still on Auto-Lock modal, NOT kicked back to the full LoginScreen PIN pad
    await expect(lockModal).toBeVisible();
    await expect(page.locator('#auto-lock-pin')).toBeVisible();

    // Unlock cleanly with Owner PIN
    await page.locator('#auto-lock-pin').fill('0000');
    await lockModal.locator('button[type="submit"]').click();
    await expect(lockModal).toBeHidden();
    await expect(page.locator('[data-testid="instant-lock-btn"]')).toBeVisible();

    // Verify authenticated session is restored
    const meRes = await page.request.get(`${srv.url}/api/auth/me`);
    expect(meRes.status()).toBe(200);
    expect(pageErrors).toEqual([]);
  });

  test('2. Create encrypted backup in adjacent directory and verify integrity via UI', async ({
    page,
  }) => {
    const srv = getServer();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await loginViaPinPad(page, srv.url, '0000');

    // Navigate to Settings -> Backups tab
    await page.goto(`${srv.url}/settings/backups`, { waitUntil: 'domcontentloaded' });
    const createBtn = page.getByRole('button', { name: /أخذ نسخة احتياطية مشفّرة الآن/ });
    await expect(createBtn).toBeVisible();
    await createBtn.click();

    // Wait for backup row to appear with AES-256 badge
    await expect(page.getByText('AES-256 محقق').first()).toBeVisible();

    // Confirm physical .nxcbk file exists in the backups/ folder adjacent to active SQLite DB
    const expectedBackupDir = path.resolve(path.dirname(srv.dbPath), 'backups');
    expect(path.resolve(srv.backupDir)).toBe(expectedBackupDir);
    const files = fs.readdirSync(expectedBackupDir).filter((f) => f.endsWith('.nxcbk'));
    expect(files.length).toBeGreaterThanOrEqual(1);

    // Trigger deep backup verification from the UI
    const verifyBtn = page.getByRole('button', { name: /فحص النسخة|Verify/ }).first();
    await expect(verifyBtn).toBeVisible();
    await verifyBtn.click();

    // Expect integrity verification success badge
    await expect(page.getByText(/سليم \(\d+\)|OK \(\d+\)/).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('3. NexPilot chat opens with fixed viewport-bounded height and clean layout', async ({
    page,
  }) => {
    const srv = getServer();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await loginViaPinPad(page, srv.url, '0000');

    await page.goto(`${srv.url}/pilot`, { waitUntil: 'domcontentloaded' });
    const chatInput = page.getByPlaceholder(/اكتب رسالتك هنا|Type your message/);
    await expect(chatInput).toBeVisible();
    await expect(page.getByRole('button', { name: /المساعد الذكي|Copilot/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /المقترحات|Proposals/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /الإعدادات|Config/ }).last()).toBeVisible();

    // Locate the fixed-height chat card container holding the input & message stream
    const chatMetrics = await chatInput.evaluate((el) => {
      let cur: HTMLElement | null = el.parentElement;
      while (cur) {
        const cls = cur.className;
        if (typeof cls === 'string' && cls.includes('overflow-hidden') && cls.includes('flex-col')) {
          const rect = cur.getBoundingClientRect();
          const style = getComputedStyle(cur);
          return {
            height: rect.height,
            overflowY: style.overflowY,
            found: true,
          };
        }
        cur = cur.parentElement;
      }
      return { height: 0, overflowY: '', found: false };
    });

    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    expect(chatMetrics.found).toBe(true);
    if (viewport) {
      // h-[calc(100vh-220px)] min-h-[460px] on 820px viewport => ~600px
      expect(chatMetrics.height).toBeGreaterThanOrEqual(450);
      expect(chatMetrics.height).toBeLessThanOrEqual(viewport.height - 100);
    }
    expect(chatMetrics.overflowY).toBe('hidden');
    expect(pageErrors).toEqual([]);
  });

  test('4. Owner switches active branch without session reload, persists across AR/EN toggle & reload, and syncs Reports filter', async ({
    page,
  }) => {
    const srv = getServer();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await loginViaPinPad(page, srv.url, '0000');
    await page.goto(`${srv.url}/dashboard`, { waitUntil: 'domcontentloaded' });

    const branchSelect = page.locator('header select').first();
    await expect(branchSelect).toBeVisible({ timeout: 10_000 });
    await expect(branchSelect).toHaveValue('branch_br1');

    // Track any accidental /api/auth/me re-calls (must remain 0 during branch switch & AR/EN toggle)
    let authMeReCalls = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/auth/me')) {
        authMeReCalls += 1;
      }
    });

    // Switch to Nasr City branch (branch_nasr)
    const nasrOption = await branchSelect
      .locator('option', { hasText: /مدينة نصر|Nasr/ })
      .first()
      .getAttribute('value');
    expect(nasrOption).toBeTruthy();
    const targetBranch = nasrOption ?? 'branch_nasr';

    await branchSelect.selectOption(targetBranch);
    await expect(branchSelect).toHaveValue(targetBranch, { timeout: 10_000 });
    // Wait briefly to confirm no delayed session reset snaps it back to branch_br1
    await page.waitForTimeout(600);
    await expect(branchSelect).toHaveValue(targetBranch);
    expect(authMeReCalls).toBe(0);

    // Toggle AR -> EN -> AR and verify branch does NOT snap back and session does NOT restart
    const langBtn = page.locator('header button[aria-label="اللغة"], header button[aria-label="Language"]').first();
    await langBtn.click();
    await page.waitForTimeout(300);
    await expect(branchSelect).toHaveValue(targetBranch);
    expect(authMeReCalls).toBe(0);

    await langBtn.click();
    await page.waitForTimeout(300);
    await expect(branchSelect).toHaveValue(targetBranch);
    expect(authMeReCalls).toBe(0);

    // Reload page (F5) and confirm Owner stays on selected branch via sessionStorage
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(branchSelect).toBeVisible({ timeout: 10_000 });
    await expect(branchSelect).toHaveValue(targetBranch);

    // Navigate to /reports and verify report branch filter synced to active branch while still offering 'all'
    await page.goto(`${srv.url}/reports`, { waitUntil: 'domcontentloaded' });
    const reportBranchSelect = page
      .locator('main select')
      .filter({ has: page.locator('option[value="all"]') })
      .first();
    await expect(reportBranchSelect).toBeVisible({ timeout: 15_000 });
    await expect(reportBranchSelect).toHaveValue(targetBranch);
    await reportBranchSelect.selectOption('all');
    await expect(reportBranchSelect).toHaveValue('all');

    expect(pageErrors).toEqual([]);
  });

  test('5. App-per-Plugin Launcher, PluginSubNav, Sidebar zero horizontal scroll & fixed-position Toggle', async ({
    page,
  }) => {
    const srv = getServer();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1366, height: 820 });
    await loginViaPinPad(page, srv.url, '0000');

    // 1. Launcher shows 1 card per plugin (e.g. 1 NexCash card with sub-screen chips, 1 NexStock card)
    await page.goto(`${srv.url}/`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main button', { hasText: 'NexCash' })).toHaveCount(1, {
      timeout: 10_000,
    });
    await expect(page.locator('main button', { hasText: 'NexStock' })).toHaveCount(1);

    // 2. Sidebar collapsed: zero horizontal scrollbar (scrollWidth <= clientWidth) & Toggle stays at bottom
    const aside = page.locator('aside[data-rail-position="left"]');
    await expect(aside).toBeVisible();
    const nav = aside.locator('nav');
    const collapsedScroll = await nav.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(collapsedScroll.scrollWidth).toBeLessThanOrEqual(collapsedScroll.clientWidth);

    const toggleBtn = aside.locator('[data-testid="sidebar-toggle-btn"]');
    await expect(toggleBtn).toBeVisible();
    const boxBefore = await toggleBtn.boundingBox();
    expect(boxBefore).not.toBeNull();

    // Expand sidebar -> Toggle button MUST stay at the exact same vertical bottom position (not jump to top)
    await toggleBtn.click();
    await expect(aside).toHaveAttribute('data-rail-width', '240');
    const boxAfter = await toggleBtn.boundingBox();
    expect(boxAfter).not.toBeNull();
    if (boxBefore && boxAfter) {
      expect(Math.abs(boxAfter.y - boxBefore.y)).toBeLessThanOrEqual(4);
    }
    // Collapse back cleanly
    await toggleBtn.click();
    await expect(aside).toHaveAttribute('data-rail-width', '52');

    // 3. Clicking NexCash card enters /pos with PluginSubNav (POS / Invoices / Shifts)
    await page.locator('main button', { hasText: 'NexCash' }).first().click();
    const subNav = page.locator('[data-testid="plugin-subnav"]');
    await expect(subNav).toBeVisible({ timeout: 10_000 });
    await expect(subNav.getByRole('button', { name: 'الفواتير' })).toBeVisible();
    await expect(subNav.getByRole('button', { name: 'الورديات' })).toBeVisible();
    await subNav.getByRole('button', { name: 'الورديات' }).click();
    await expect(page).toHaveURL(/\/shifts$/);

    // 4. Clicking NexStock icon in Sidebar enters /stock with PluginSubNav (Items / Stock / Purchases)
    await aside.locator('button[aria-label="NexStock"]').click();
    await expect(page).toHaveURL(/\/stock$/);
    await expect(subNav.getByRole('button', { name: 'الأصناف' })).toBeVisible();
    await expect(subNav.getByRole('button', { name: 'المشتريات' })).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});
