import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { executeRegisteredAction } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { ROUTE_LABELS_EN, UI_STRINGS, buildBreadcrumbs, getRouteLabel, t } from '@nexcore/ui';
import '@nexcore/inventory';
import '@nexcore/accounting';
import '@nexcore/pos';
import type { PrintConfigData } from '../client/src/lib/types.js';

async function loadReceiptPreviewComponent(compName = 'PrintPortal'): Promise<
  ComponentType<{ printConfig?: PrintConfigData; job: Record<string, unknown> }>
> {
  const mod: unknown = await import(`../client/src/components/${compName}.tsx`);
  if (typeof mod === 'object' && mod !== null && 'ReceiptPreviewSurface' in mod) {
    const fn = (mod as Record<string, unknown>)['ReceiptPreviewSurface'];
    if (typeof fn === 'function') {
      return fn as ComponentType<{ printConfig?: PrintConfigData; job: Record<string, unknown> }>;
    }
  }
  throw new Error('Expected ReceiptPreviewSurface export in PrintPortal.tsx');
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

describe('Package 2 — Bilingual AR/EN i18n, Brand Assets, Arabic Print Engine & Audited Settings Edit', () => {
  it('2.1: offline i18n dictionary has full AR/EN coverage, zero code jargon, and official brand logos exist offline', () => {
    const entries = Object.entries(UI_STRINGS);
    expect(entries.length).toBeGreaterThanOrEqual(80);
    for (const [key, val] of entries) {
      expect(val.ar.trim().length, `Missing AR for ${key}`).toBeGreaterThan(0);
      expect(val.en.trim().length, `Missing EN for ${key}`).toBeGreaterThan(0);
      expect(val.ar).not.toMatch(/Argon2id|PluginErrorBoundary|Dry-Run|JSON-RPC|SQLite/i);
      expect(val.en).not.toMatch(/Argon2id|PluginErrorBoundary|Dry-Run|JSON-RPC|SQLite/i);
    }

    expect(t('saveChanges', 'ar')).toBe('حفظ التعديلات');
    expect(t('saveChanges', 'en')).toBe('Save Changes');
    expect(getRouteLabel('pos', 'en')).toBe(ROUTE_LABELS_EN.pos);

    const enCrumbs = buildBreadcrumbs({ route: 'settings', tab: 'printing' }, undefined, 'en');
    expect(enCrumbs.map((c) => c.label)).toEqual(['System', 'Settings', 'Print Templates']);

    // Verify bundled official logos exist offline
    const brandDir = path.resolve(__dirname, '../client/public/brand');
    expect(fs.existsSync(path.join(brandDir, 'nc-icon.png'))).toBe(true);
    expect(fs.existsSync(path.join(brandDir, 'nc-logo-dark.png'))).toBe(true);
    expect(fs.existsSync(path.join(brandDir, 'nc-logo-light.png'))).toBe(true);
  });

  it('2.2: extensible Arabic print engine lists 5 built-in templates, persists custom letterhead/templates, and auto-switches refunds to Return Slip', async () => {
    const ReceiptPreviewSurface = await loadReceiptPreviewComponent();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-pkg2-print-'));
    tempDirs.push(dir);
    const db = openDatabase({ dbPath: path.join(dir, 'print.sqlite') });

    try {
      applySchemaAndSeeds(db);
      const initial = executeRegisteredAction(
        'core.printTemplate.list',
        { branch_id: 'branch_br1' },
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      ).data as PrintConfigData;

      const templateIds = initial.templates.map((tpl) => tpl.id);
      expect(templateIds).toEqual(
        expect.arrayContaining([
          'thermal_80_customer',
          'thermal_80_delivery',
          'thermal_80_kitchen',
          'thermal_80_daily_close',
          'a4_invoice',
        ]),
      );

      // Save customized letterhead + a new custom 58mm template
      const saved = executeRegisteredAction(
        'core.printTemplate.save',
        {
          branch_id: 'branch_br1',
          letterhead: {
            display_name: 'كافيه المعادي — NexCash',
            phone: '01099887766',
            address: 'شارع 9، المعادي',
            footer_note: 'أهلاً بكم دائماً',
          },
          template: {
            id: 'custom_58_express',
            name_ar: 'إيصال سريع 58mm',
            kind: 'customer_receipt',
            paper_width: '58mm',
            header_title_ar: 'إيصال سريع',
            return_title_ar: 'إشعار مرتجع',
            footer_text: 'Powered by ©Nex Solutions',
          },
        },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      ).data as PrintConfigData;

      expect(saved.letterhead.display_name).toBe('كافيه المعادي — NexCash');
      expect(saved.templates.some((tpl) => tpl.id === 'custom_58_express')).toBe(true);

      // Render completed vs refunded customer receipt -> auto-switches title to إشعار مرتجع!
      const saleHtml = renderToStaticMarkup(
        createElement(ReceiptPreviewSurface, {
          printConfig: saved,
          job: {
            templateId: 'thermal_80_customer',
            order: {
              order_number: 'ORD-5001',
              order_type: 'takeaway',
              status: 'completed',
              created_at: '2026-11-25T12:00:00Z',
              cashier_name: 'أحمد',
              subtotal_piasters: 10000,
              discount_piasters: 0,
              tax_piasters: 1400,
              total_piasters: 11400,
              items: [
                {
                  item_name: 'إسبريسو',
                  quantity: 2,
                  unit_price_piasters: 5000,
                  line_total_piasters: 10000,
                },
              ],
            },
          },
        }),
      );
      expect(saleHtml).toContain('إيصال مبيعات');
      expect(saleHtml).toContain('كافيه المعادي — NexCash');
      expect(saleHtml).toContain('Powered by ©Nex Solutions');

      const refundHtml = renderToStaticMarkup(
        createElement(ReceiptPreviewSurface, {
          printConfig: saved,
          job: {
            templateId: 'thermal_80_customer',
            order: {
              order_number: 'ORD-5001',
              order_type: 'takeaway',
              status: 'refunded',
              created_at: '2026-11-25T12:05:00Z',
              cashier_name: 'أحمد',
              subtotal_piasters: 10000,
              discount_piasters: 0,
              tax_piasters: 1400,
              total_piasters: 11400,
              items: [
                {
                  item_name: 'إسبريسو',
                  quantity: 2,
                  unit_price_piasters: 5000,
                  line_total_piasters: 10000,
                },
              ],
            },
          },
        }),
      );
      expect(refundHtml).toContain('إشعار مرتجع');
      expect(refundHtml).toContain('إجمالي المرتجع');
    } finally {
      db.close();
    }
  });

  it('2.3: audited settings updates enforce last-owner/last-branch/last-warehouse guards and reset PINs with Argon2id', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-pkg2-settings-'));
    tempDirs.push(dir);
    const db = openDatabase({ dbPath: path.join(dir, 'settings.sqlite') });

    try {
      applySchemaAndSeeds(db);
      const ctx = {
        db,
        actorType: 'user' as const,
        actorId: 'user_owner_default',
        deviceId: 'device_srv_br1',
      };

      // 1. Branch update works & blocks deactivating last active branch
      const updatedBr = executeRegisteredAction(
        'core.branch.update',
        { branch_id: 'branch_br1', name: 'الفرع الرئيسي المحدّث', phone: '01011223344' },
        ctx,
      ).data as { name: string; phone: string | null };
      expect(updatedBr.name).toBe('الفرع الرئيسي المحدّث');
      expect(updatedBr.phone).toBe('01011223344');

      expect(() =>
        executeRegisteredAction(
          'core.branch.update',
          { branch_id: 'branch_br1', is_active: 0 },
          ctx,
        ),
      ).toThrow(/LAST_ACTIVE_BRANCH_PROTECTED/);

      // 2. User update blocks deactivating OR demoting last active owner
      expect(() =>
        executeRegisteredAction(
          'core.user.update',
          { user_id: 'user_owner_default', is_active: 0 },
          ctx,
        ),
      ).toThrow(/LAST_ACTIVE_OWNER_PROTECTED/);

      expect(() =>
        executeRegisteredAction(
          'core.user.update',
          { user_id: 'user_owner_default', role_id: 'role_cashier' },
          ctx,
        ),
      ).toThrow(/LAST_ACTIVE_OWNER_PROTECTED/);

      // Creating a second staff member, updating name + resetting PIN via Argon2id -> verifies immediately!
      const cashier = executeRegisteredAction(
        'core.user.create',
        {
          organization_id: 'org_default',
          name: 'كاشير صباحي',
          role_id: 'role_cashier',
          branch_id: 'branch_br1',
          pin_code: '1111',
        },
        ctx,
      ).data as { id: string };

      const updUser = executeRegisteredAction(
        'core.user.update',
        { user_id: cashier.id, name: 'كاشير مسائي', pin_code: '7788' },
        ctx,
      ).data as { name: string; pin_updated: boolean };
      expect(updUser.name).toBe('كاشير مسائي');
      expect(updUser.pin_updated).toBe(true);

      const pinOk = executeRegisteredAction(
        'core.auth.verifyPin',
        { user_id: cashier.id, pin_code: '7788', device_id: 'device_srv_br1' },
        { db, actorType: 'system', actorId: null, deviceId: 'device_srv_br1' },
      ).data as { authenticated: boolean };
      expect(pinOk.authenticated).toBe(true);

      // 3. Warehouse update guards last active warehouse
      const whRow = db
        .prepare("SELECT id FROM warehouses WHERE branch_id = 'branch_br1' LIMIT 1")
        .get() as { id: string };
      const updWh = executeRegisteredAction(
        'inventory.warehouse.update',
        { warehouse_id: whRow.id, name: 'مخزن الصرف الرئيسي' },
        ctx,
      ).data as { name: string };
      expect(updWh.name).toBe('مخزن الصرف الرئيسي');

      expect(() =>
        executeRegisteredAction(
          'inventory.warehouse.update',
          { warehouse_id: whRow.id, is_active: 0 },
          ctx,
        ),
      ).toThrow(/LAST_ACTIVE_WAREHOUSE_PROTECTED/);

      // 4. Category & Supplier update work cleanly and write audit logs
      const cat = executeRegisteredAction(
        'inventory.category.create',
        { name: 'قهوة' },
        ctx,
      ).data as { category_id: string };
      const updCat = executeRegisteredAction(
        'inventory.category.update',
        { category_id: cat.category_id, name: 'مشروبات ساخنة' },
        ctx,
      ).data as { name: string };
      expect(updCat.name).toBe('مشروبات ساخنة');

      const sup = executeRegisteredAction(
        'inventory.supplier.create',
        { name: 'مورد أول', phone: '01200001111' },
        ctx,
      ).data as { id: string };
      const updSup = executeRegisteredAction(
        'inventory.supplier.update',
        { supplier_id: sup.id, name: 'مورد البن الممتاز', is_active: 0 },
        ctx,
      ).data as { name: string; is_active: number };
      expect(updSup.name).toBe('مورد البن الممتاز');
      expect(updSup.is_active).toBe(0);

      // Verify audit trail recorded all updates
      const auditCount = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM audit_logs
           WHERE action_name IN (
             'core.branch.update',
             'core.user.update',
             'inventory.warehouse.update',
             'inventory.category.update',
             'inventory.supplier.update'
           )`,
        )
        .get() as { cnt: number };
      expect(auditCount.cnt).toBeGreaterThanOrEqual(5);
    } finally {
      db.close();
    }
  });
});
