import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildOwnerPwaViewModel, renderOwnerPwaHtml } from '@nexcore/owner-pwa';
import {
  Drawer,
  Modal,
  PluginErrorBoundary,
  matchPosShortcut,
  parseHeldCarts,
  serializeHeldCarts,
  type HeldCartEntry,
} from '@nexcore/ui';
import {
  buildCustomerTimelineEntries,
  buildHeldCartsStorageKey,
  computePosCartTotals,
  filterCustomersBySegment,
  getActivePluginDependents,
} from '../client/src/lib/uxHelpers.js';
import type {
  AuthUser,
  BootstrapData,
  CartItem,
  CustomerDirectoryRecord,
  CustomerOrderSummary,
  DocumentContextTimelineItem,
  PluginRuntimeStatus,
} from '../client/src/lib/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_SHELL_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(WEB_SHELL_DIR, '../..');

async function loadPageComponent<P extends object>(
  pageName: string,
  exportName: string,
): Promise<ComponentType<P>> {
  const mod: unknown = await import(`../client/src/pages/${pageName}.tsx`);
  if (typeof mod === 'object' && mod !== null && exportName in mod) {
    const fn = (mod as Record<string, ComponentType<P>>)[exportName];
    if (typeof fn === 'function') {
      return fn;
    }
  }
  throw new Error(`Expected exported React component "${exportName}" in ${pageName}`);
}

function makeUserFixture(roleCode = 'owner'): AuthUser {
  return {
    id: 'user_owner_1',
    name: 'أحمد المالك',
    branch_id: 'branch_br1',
    role_code: roleCode,
    role_name: roleCode === 'cashier' ? 'كاشير' : 'مالك',
    max_order_discount_bps: roleCode === 'cashier' ? 500 : 10000,
  };
}

function makeBootstrapFixture(plugins?: PluginRuntimeStatus[]): BootstrapData {
  const defaultPlugins: PluginRuntimeStatus[] = plugins ?? [
    {
      manifest: {
        id: 'nexcore.plugin.inventory',
        brand_name: 'NexStock',
        title_ar: 'إدارة المخزون والتحويلات',
        description_ar: 'مصفوفة الفروع والمخازن والتحويلات',
        version: '2.5.0',
        vertical: 'core',
        requires: [],
      },
      branch_id: 'branch_br1',
      is_enabled: true,
      config: {},
      updated_at: null,
    },
    {
      manifest: {
        id: 'nexcore.plugin.pos',
        brand_name: 'NexCash',
        title_ar: 'نقطة البيع والكاشير',
        description_ar: 'كاشير سريع مع قفل الأسعار',
        version: '2.5.0',
        vertical: 'retail',
        requires: ['nexcore.plugin.inventory'],
      },
      branch_id: 'branch_br1',
      is_enabled: true,
      config: {},
      updated_at: null,
    },
  ];

  return {
    organization: { id: 'org_1', name: 'كايرو ستوديو', default_currency: 'EGP' },
    data_mode: 'demo',
    active_branch_id: 'branch_br1',
    branches: [
      {
        id: 'branch_br1',
        code: 'BR1',
        name: 'فرع المعادي',
        address: 'شارع 9 المعادي',
        phone: '01000000001',
        is_local_server: 1,
        drawer_expense_max_piasters: 50000,
        cashier_max_shift_discount_piasters: 10000,
        tax_policy_id: 'tax_br1',
      },
    ],
    warehouses: [
      {
        id: 'wh_br1',
        branch_id: 'branch_br1',
        name: 'مخزن المعادي',
        branch_name: 'فرع المعادي',
        is_default_prep_warehouse: 1,
      },
    ],
    devices: [
      {
        id: 'device_srv_br1',
        branch_id: 'branch_br1',
        code: 'POS-1',
        name: 'كاشير 1',
        device_type: 'pos',
      },
    ],
    categories: [{ id: 'cat_1', name: 'مشروبات', sort_order: 1 }],
    stock_matrix: {
      warehouses: [
        {
          warehouse_id: 'wh_br1',
          warehouse_name: 'مخزن المعادي',
          branch_id: 'branch_br1',
          branch_name: 'فرع المعادي',
        },
      ],
      items: [
        {
          item_id: 'item_1',
          sku: 'ESP-01',
          barcode: '6220123456789',
          name: 'إسبريسو دبل',
          category_id: 'cat_1',
          base_unit: 'piece',
          sale_price_piasters: 6500,
          avg_cost_milli_piasters: 2000000,
          reorder_level_base_units: 5,
          total_on_hand_base_units: 25,
          total_in_transit_base_units: 0,
          is_low_stock: false,
          by_warehouse: [
            {
              warehouse_id: 'wh_br1',
              warehouse_name: 'مخزن المعادي',
              branch_id: 'branch_br1',
              branch_name: 'فرع المعادي',
              on_hand_base_units: 25,
              in_transit_in_base_units: 0,
              is_low_stock: false,
            },
          ],
        },
      ],
      low_stock_item_count: 0,
      in_transit_transfers_count: 0,
    },
    item_metadata: {
      item_1: {
        item_type: 'ready_item',
        prep_station: 'bar',
        vat_applicable: 1,
        auto_86_on_zero_stock: 1,
        is_available: true,
        availability_reason: null,
      },
    },
    item_swatches: { item_1: '#171717' },
    open_shift: {
      id: 'shift_1',
      branch_id: 'branch_br1',
      device_id: 'device_srv_br1',
      cashier_user_id: 'user_owner_1',
      cashier_name: 'أحمد المالك',
      tax_policy_id: 'tax_br1',
      status: 'open',
      opened_at: '2026-11-22T09:00:00Z',
      opening_float_piasters: 20000,
    },
    tables: [],
    users: [makeUserFixture('owner'), makeUserFixture('cashier')],
    roles: [{ id: 'role_cashier', code: 'cashier', name: 'كاشير', max_order_discount_bps: 500 }],
    suppliers: [],
    expense_categories: [],
    accounts: [],
    plugins: defaultPlugins,
    ui_slots: [
      {
        slot_id: 'pos_main',
        route: '/pos',
        label_ar: 'الكاشير',
        brand_name: 'NexCash',
        plugin_id: 'nexcore.plugin.pos',
      },
      {
        slot_id: 'stock_main',
        route: '/stock',
        label_ar: 'المخزون',
        brand_name: 'NexStock',
        plugin_id: 'nexcore.plugin.inventory',
      },
    ],
    active_preset: 'hybrid',
    transfers: [],
    proposals: [],
    setup_progress: {
      branches_count: 1,
      warehouses_count: 1,
      suppliers_count: 1,
      items_count: 1,
      purchases_count: 1,
      orders_count: 1,
      customers_count: 1,
      has_open_shift: true,
    },
  };
}

describe('Phase 8 Client Espresso-Fiori UX, NexCRM, POS Shortcuts, Plugin Manager & Offline Build', () => {
  it('P8-T03: filters NexCRM smart segments (all/vip/dormant/credit), builds customer timeline, and renders CustomersPage without B2B CRM bloat', async () => {
    const nowMs = Date.parse('2026-11-22T12:00:00Z');
    const customers: CustomerDirectoryRecord[] = [
      {
        id: 'cust_vip_active',
        name: 'سارة محمود',
        phone_display: '01099887766',
        phone_last4: '7766',
        address: 'المعادي',
        email: null,
        tax_id: null,
        created_at: '2026-01-01T10:00:00Z',
        orders_count: 8,
        refunded_orders_count: 0,
        total_spent_piasters: 420000,
        outstanding_balance_piasters: 0,
        last_order_at: '2026-11-18T10:00:00Z',
        loyalty_points: 350,
        is_vip: true,
        whatsapp_url: 'https://wa.me/201099887766',
      },
      {
        id: 'cust_dormant_credit',
        name: 'كريم حسن',
        phone_display: '01122334455',
        phone_last4: '4455',
        address: null,
        email: null,
        tax_id: null,
        created_at: '2026-02-01T10:00:00Z',
        orders_count: 2,
        refunded_orders_count: 1,
        total_spent_piasters: 85000,
        outstanding_balance_piasters: 15000,
        last_order_at: '2026-09-01T10:00:00Z',
        loyalty_points: 40,
        is_vip: false,
        whatsapp_url: 'https://wa.me/201122334455',
      },
      {
        id: 'cust_never_ordered',
        name: 'نادية عادل',
        phone_display: '01234567890',
        phone_last4: '7890',
        address: null,
        email: null,
        tax_id: null,
        created_at: '2026-11-01T10:00:00Z',
        orders_count: 0,
        total_spent_piasters: 0,
        outstanding_balance_piasters: 0,
        last_order_at: null,
        loyalty_points: 0,
        is_vip: false,
        whatsapp_url: 'https://wa.me/201234567890',
      },
    ];

    expect(filterCustomersBySegment(customers, 'all', '', nowMs)).toHaveLength(3);
    expect(filterCustomersBySegment(customers, 'vip', '', nowMs).map((c) => c.id)).toEqual([
      'cust_vip_active',
    ]);
    expect(filterCustomersBySegment(customers, 'dormant', '', nowMs).map((c) => c.id)).toEqual([
      'cust_dormant_credit',
      'cust_never_ordered',
    ]);
    expect(filterCustomersBySegment(customers, 'credit', '', nowMs).map((c) => c.id)).toEqual([
      'cust_dormant_credit',
    ]);
    expect(filterCustomersBySegment(customers, 'all', '4455', nowMs).map((c) => c.id)).toEqual([
      'cust_dormant_credit',
    ]);

    const orders: CustomerOrderSummary[] = [
      {
        id: 'ord_1',
        order_number: 'ORD-1001',
        order_type: 'takeaway',
        status: 'completed',
        total_piasters: 50000,
        discount_piasters: 0,
        tax_piasters: 6140,
        created_at: '2026-11-18T10:00:00Z',
        completed_at: '2026-11-18T10:05:00Z',
      },
      {
        id: 'ord_2',
        order_number: 'ORD-1002',
        order_type: 'takeaway',
        status: 'refunded',
        total_piasters: 15000,
        discount_piasters: 0,
        tax_piasters: 1842,
        created_at: '2026-11-19T11:00:00Z',
        completed_at: '2026-11-19T11:02:00Z',
      },
    ];
    const ctxTimeline: DocumentContextTimelineItem[] = [
      {
        id: 'audit_1',
        timestamp: '2026-11-20T09:00:00Z',
        title_ar: 'تحديث / إضافة بيانات العميل',
        detail_ar: 'تأكيد عنوان التوصيل',
        actor_name: 'أحمد المالك',
        kind: 'audit',
      },
    ];

    const timeline = buildCustomerTimelineEntries(customers[0]!, orders, ctxTimeline);
    expect(timeline.map((e) => e.id)).toEqual([
      'audit_1',
      'cust_ord_ord_2',
      'cust_ord_ord_1',
      'cust_loyalty_cust_vip_active',
    ]);
    expect(timeline.find((e) => e.id === 'cust_ord_ord_2')?.tone).toBe('danger');

    const CustomersPage = await loadPageComponent<{
      bootstrap: BootstrapData;
      user: AuthUser;
      onRefresh: () => Promise<void>;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('CustomersPage', 'CustomersPage');

    const html = renderToStaticMarkup(
      createElement(CustomersPage, {
        bootstrap: makeBootstrapFixture(),
        user: makeUserFixture(),
        onRefresh: () => Promise.resolve(),
        notify: () => undefined,
      }),
    );
    expect(html).toContain('NexCRM');
    expect(html).toContain('الكل');
    expect(html).toContain('عملاء VIP');
    expect(html).toContain('غائبين &gt; 30 يوم');
    expect(html).toContain('لهم رصيد آجل');

    const customersSource = fs.readFileSync(
      path.join(WEB_SHELL_DIR, 'client/src/pages/CustomersPage.tsx'),
      'utf8',
    );
    expect(customersSource).not.toMatch(/\b(Kanban|SalesPipeline|OpportunityStage|ImapSync)\b/i);
  });

  it('P8-T04: verifies POS keyboard shortcuts, held-cart localStorage serialization, accessible Modal/Drawer roles, 12% service charge, and Manager PIN overrides', async () => {
    expect(matchPosShortcut('F2')).toBe('focus_barcode');
    expect(matchPosShortcut('F4')).toBe('hold_cart');
    expect(matchPosShortcut('F9')).toBe('checkout');
    expect(matchPosShortcut('Escape')).toBe('clear_or_close');

    const storageKey = buildHeldCartsStorageKey('branch_br1', 'user_cashier_1');
    expect(storageKey).toBe('nexcore.pos.heldCarts.branch_br1.user_cashier_1');

    const sampleCart: CartItem[] = [
      {
        item_id: 'item_1',
        sku: 'ESP-01',
        name: 'إسبريسو دبل',
        unit_price_piasters: 6500,
        default_price_piasters: 6500,
        avg_cost_milli_piasters: 2000000,
        quantity: 2,
      },
    ];
    const held: HeldCartEntry<CartItem>[] = [
      {
        id: 'hold_1',
        label: 'طاولة 3',
        heldAt: '2026-11-22T12:00:00Z',
        branchId: 'branch_br1',
        userId: 'user_cashier_1',
        items: sampleCart,
      },
    ];
    const restored = parseHeldCarts<CartItem>(serializeHeldCarts(held));
    expect(restored).toEqual(held);

    const totals = computePosCartTotals({
      cart: sampleCart,
      discountPercent: 0,
      kitchenMode: true,
      orderType: 'dine_in',
    });
    expect(totals.subtotalPiasters).toBe(13000);
    expect(totals.serviceChargeEstimatePiasters).toBe(1560);
    expect(totals.netTotalPiasters).toBe(14560);

    const modalHtml = renderToStaticMarkup(
      createElement(Modal, {
        open: true,
        title: 'اعتماد المدير',
        onClose: () => undefined,
        children: createElement('p', null, 'PIN'),
      }),
    );
    expect(modalHtml).toContain('role="dialog"');
    expect(modalHtml).toContain('aria-modal="true"');

    const drawerHtml = renderToStaticMarkup(
      createElement(Drawer, {
        open: true,
        title: 'تفاصيل الفاتورة',
        onClose: () => undefined,
        children: createElement('p', null, 'محتوى'),
      }),
    );
    expect(drawerHtml).toContain('role="dialog"');
    expect(drawerHtml).toContain('aria-modal="true"');

    const PosPage = await loadPageComponent<{
      bootstrap: BootstrapData;
      user: AuthUser;
      onRefresh: () => Promise<void>;
      onNavigate: (route: 'catalog') => void;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('PosPage', 'PosPage');

    const posHtml = renderToStaticMarkup(
      createElement(PosPage, {
        bootstrap: makeBootstrapFixture(),
        user: makeUserFixture('cashier'),
        onRefresh: () => Promise.resolve(),
        onNavigate: () => undefined,
        notify: () => undefined,
      }),
    );
    expect(posHtml).toContain('F2');
    expect(posHtml).toContain('F4');
    expect(posHtml).toContain('F9');

    const posSource = fs.readFileSync(
      path.join(WEB_SHELL_DIR, 'client/src/pages/PosPage.tsx'),
      'utf8',
    );
    expect(posSource).toContain('تقدير خدمة الصالة (12%)');
    expect(posSource).toContain('allow_below_cost');
    expect(posSource).toContain('approver_pin');
  });

  it('P8-T05: verifies Plugin Manager dependency locks, PluginErrorBoundary isolation, and Espresso-Fiori alignment across Owner PWA and Desktop UI', async () => {
    const boot = makeBootstrapFixture();
    const invDependents = getActivePluginDependents('nexcore.plugin.inventory', boot.plugins);
    expect(invDependents.map((p) => p.manifest.id)).toEqual(['nexcore.plugin.pos']);

    const disabledPosPlugins = boot.plugins.map((p) =>
      p.manifest.id === 'nexcore.plugin.pos' ? { ...p, is_enabled: false } : p,
    );
    expect(getActivePluginDependents('nexcore.plugin.inventory', disabledPosPlugins)).toEqual([]);

    const SettingsPage = await loadPageComponent<{
      bootstrap: BootstrapData;
      user: AuthUser;
      activeTab?: string;
      onRefresh: () => Promise<void>;
      onResetComplete: (nextBootstrap: BootstrapData | null, message: string) => void;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('SettingsPage', 'SettingsPage');

    const settingsHtml = renderToStaticMarkup(
      createElement(SettingsPage, {
        bootstrap: boot,
        user: makeUserFixture('owner'),
        activeTab: 'plugins',
        onRefresh: () => Promise.resolve(),
        onResetComplete: () => undefined,
        notify: () => undefined,
      }),
    );
    expect(settingsHtml).toContain('NexStock');
    expect(settingsHtml).toContain('NexCash');
    expect(settingsHtml).toContain('مقفولة ضد الإيقاف');
    expect(settingsHtml).toContain('1 UI Slot');

    const derived = PluginErrorBoundary.getDerivedStateFromError(new Error('Boom plugin crash'));
    expect(derived.hasError).toBe(true);
    expect(derived.errorMessage).toBe('Boom plugin crash');

    const boundaryInstance = new PluginErrorBoundary({
      slotName: 'pos',
      children: createElement('div', null, 'ok'),
    });
    boundaryInstance.state = derived;
    const fallbackHtml = renderToStaticMarkup(createElement('div', null, boundaryInstance.render()));
    expect(fallbackHtml).toContain('role="alert"');
    expect(fallbackHtml).toContain('data-plugin-error-boundary="pos"');
    expect(fallbackHtml).toContain('Boom plugin crash');

    const pwaModel = buildOwnerPwaViewModel({
      cloudRecords: [],
      branchId: 'branch_br1',
      branchName: 'فرع المعادي',
      generatedAt: '2026-11-22T12:00:00Z',
    });
    const pwaHtml = renderOwnerPwaHtml(pwaModel);
    expect(pwaHtml).toContain('#f8f8f8');
    expect(pwaHtml).toContain('#101419');
    expect(pwaHtml).toContain('prefers-color-scheme: dark');
    expect(pwaHtml).not.toMatch(/https?:\/\//i);

    const desktopHtml = fs.readFileSync(
      path.join(REPO_ROOT, 'apps/desktop/src/ui/index.html'),
      'utf8',
    );
    expect(desktopHtml).toContain('#f8f8f8');
    expect(desktopHtml).toContain('#101419');
    expect(desktopHtml).toContain('prefers-color-scheme: dark');
    expect(desktopHtml).not.toMatch(/https?:\/\//i);
  });

  it('P8-T06: verifies offline Vite production bundle exists with local Cairo woff2 fonts and zero external CDN links', () => {
    const distPublicDir = path.join(WEB_SHELL_DIR, 'dist/public');
    const indexHtmlPath = path.join(distPublicDir, 'index.html');
    const assetsDir = path.join(distPublicDir, 'assets');

    expect(fs.existsSync(indexHtmlPath)).toBe(true);
    expect(fs.existsSync(assetsDir)).toBe(true);

    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
    expect(indexHtml).toContain('dir="rtl"');
    expect(indexHtml).not.toMatch(/https:\/\/fonts\.|cdn\.|jsdelivr|unpkg/i);

    const assetFiles = fs.readdirSync(assetsDir);
    const cssFiles = assetFiles.filter((f) => f.endsWith('.css'));
    const jsFiles = assetFiles.filter((f) => f.endsWith('.js'));
    const woff2Fonts = assetFiles.filter((f) => f.startsWith('cairo-') && f.endsWith('.woff2'));

    expect(cssFiles.length).toBeGreaterThanOrEqual(1);
    expect(jsFiles.length).toBeGreaterThanOrEqual(1);
    expect(woff2Fonts.length).toBeGreaterThanOrEqual(1);

    const tokensCss = fs.readFileSync(
      path.join(REPO_ROOT, 'packages/ui/src/tokens.css'),
      'utf8',
    );
    expect(tokensCss).toContain('[data-theme="dark"]');
    expect(tokensCss).toContain('[data-density="cozy"]');
    expect(tokensCss).toContain('[data-density="compact"]');

    for (const cssFile of cssFiles) {
      const cssContent = fs.readFileSync(path.join(assetsDir, cssFile), 'utf8');
      expect(cssContent).not.toMatch(/https:\/\/fonts\.|cdn\.|jsdelivr|unpkg/i);
      expect(cssContent).toContain('--surface-canvas');
      expect(cssContent).toMatch(/\[data-theme=["']?dark["']?\]/);
    }

    for (const jsFile of jsFiles) {
      const jsContent = fs.readFileSync(path.join(assetsDir, jsFile), 'utf8');
      expect(jsContent).not.toMatch(/https:\/\/fonts\.googleapis|https:\/\/fonts\.gstatic/i);
    }
  });
});
