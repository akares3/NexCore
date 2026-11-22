import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fragment, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ActivityTimeline,
  AwesomeBar,
  Badge,
  Breadcrumbs,
  Button,
  ConnectionsBar,
  DARK_PALETTE,
  DataTable,
  Drawer,
  ESPRESSO_FIORI_TOKENS_CSS,
  EmptyState,
  FilterBar,
  LIGHT_PALETTE,
  Modal,
  PageHeader,
  PluginErrorBoundary,
  ROUTE_LABELS_AR,
  StatCard,
  ToastStack,
  buildAppUrl,
  buildBreadcrumbs,
  computeContrastRatio,
  matchPosShortcut,
  parseAppUrl,
  parseHeldCarts,
  rankAwesomeBarItems,
  readDensityPreference,
  readThemePreference,
  resolveEffectiveDensity,
  resolveEffectiveTheme,
  saveDensityPreference,
  saveThemePreference,
  serializeHeldCarts,
  type AwesomeBarItem,
  type DataTableColumn,
  type HeldCartEntry,
} from '../src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TOKENS_CSS_PATH = path.resolve(__dirname, '../src/tokens.css');

describe('@nexcore/ui Espresso-Fiori Design System', () => {
  it('P8-T01: verifies WCAG 2.2 AA contrast, density tokens, URL routing, SSR primitives, AwesomeBar, POS shortcuts, and offline CSS', () => {
    // 1. Light & Dark WCAG 2.2 AA contrast ratios (>= 4.5:1)
    expect(computeContrastRatio(LIGHT_PALETTE.inkPrimary, LIGHT_PALETTE.surfaceBase)).toBeGreaterThanOrEqual(4.5);
    expect(computeContrastRatio(LIGHT_PALETTE.inkPrimary, LIGHT_PALETTE.surfaceCanvas)).toBeGreaterThanOrEqual(4.5);
    expect(computeContrastRatio(LIGHT_PALETTE.inkOnAccent, LIGHT_PALETTE.inkPrimary)).toBeGreaterThanOrEqual(4.5);
    expect(computeContrastRatio(LIGHT_PALETTE.inkSecondary, LIGHT_PALETTE.surfaceBase)).toBeGreaterThanOrEqual(4.5);
    expect(computeContrastRatio(LIGHT_PALETTE.inkMuted, LIGHT_PALETTE.surfaceBase)).toBeGreaterThanOrEqual(4.5);

    expect(computeContrastRatio(DARK_PALETTE.inkPrimary, DARK_PALETTE.surfaceBase)).toBeGreaterThanOrEqual(4.5);
    expect(computeContrastRatio(DARK_PALETTE.inkPrimary, DARK_PALETTE.surfaceCanvas)).toBeGreaterThanOrEqual(4.5);
    expect(computeContrastRatio(DARK_PALETTE.inkOnAccent, DARK_PALETTE.inkPrimary)).toBeGreaterThanOrEqual(4.5);
    expect(computeContrastRatio(DARK_PALETTE.inkSecondary, DARK_PALETTE.surfaceBase)).toBeGreaterThanOrEqual(4.5);
    expect(computeContrastRatio(DARK_PALETTE.inkMuted, DARK_PALETTE.surfaceBase)).toBeGreaterThanOrEqual(4.5);
    expect(computeContrastRatio(DARK_PALETTE.inkMuted, DARK_PALETTE.surfaceSubtle)).toBeGreaterThanOrEqual(4.5);

    for (const tone of ['success', 'warning', 'danger', 'info'] as const) {
      expect(
        computeContrastRatio(LIGHT_PALETTE.tones[tone].ink, LIGHT_PALETTE.tones[tone].bg),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        computeContrastRatio(DARK_PALETTE.tones[tone].ink, DARK_PALETTE.tones[tone].bg),
      ).toBeGreaterThanOrEqual(4.5);
    }

    // 2. Cozy 44px vs Compact 32px density tokens + offline CSS check
    const tokensCss = fs.readFileSync(TOKENS_CSS_PATH, 'utf8');
    expect(tokensCss).toContain('[data-density="cozy"]');
    expect(tokensCss).toContain('--control-height: 44px');
    expect(tokensCss).toContain('[data-density="compact"]');
    expect(tokensCss).toContain('--control-height: 32px');
    expect(tokensCss).toContain('[data-theme="dark"]');
    expect(ESPRESSO_FIORI_TOKENS_CSS).toContain('--surface-canvas: #101419');

    // Zero external Google Fonts / CDN URLs
    expect(tokensCss).not.toMatch(/https?:\/\//i);
    expect(tokensCss).not.toMatch(/fonts\.googleapis|fonts\.gstatic/i);
    expect(ESPRESSO_FIORI_TOKENS_CSS).not.toMatch(/https?:\/\//i);

    expect(resolveEffectiveDensity('pos', 'auto')).toBe('cozy');
    expect(resolveEffectiveDensity('kds', 'auto')).toBe('cozy');
    expect(resolveEffectiveDensity('accounting', 'auto', false)).toBe('compact');
    expect(resolveEffectiveDensity('accounting', 'cozy', false)).toBe('cozy');
    expect(resolveEffectiveDensity('pos', 'compact', true)).toBe('compact');
    expect(resolveEffectiveTheme('system', true)).toBe('dark');
    expect(resolveEffectiveTheme('system', false)).toBe('light');

    // 3. URL router round-trip & Arabic breadcrumbs
    const parsedOrder = parseAppUrl('/orders/ord_1');
    expect(parsedOrder).toEqual({ route: 'orders', recordId: 'ord_1' });
    expect(buildAppUrl(parsedOrder)).toBe('/orders/ord_1');
    const orderCrumbs = buildBreadcrumbs(parsedOrder, 'ORD-1004');
    expect(orderCrumbs.map((c) => c.label)).toEqual([
      'المبيعات',
      ROUTE_LABELS_AR.orders,
      'ORD-1004',
    ]);

    const parsedSettings = parseAppUrl('/settings/plugins');
    expect(parsedSettings).toEqual({ route: 'settings', tab: 'plugins' });
    expect(buildAppUrl(parsedSettings)).toBe('/settings/plugins');
    const settingsCrumbs = buildBreadcrumbs(parsedSettings);
    expect(settingsCrumbs.map((c) => c.label)).toEqual([
      'النظام',
      ROUTE_LABELS_AR.settings,
      'الإضافات',
    ]);

    // 4. SSR markup of DataTable, FilterBar, ConnectionsBar, ActivityTimeline, Modal, Drawer
    interface OrderRow {
      id: string;
      number: string;
      total: number;
    }
    const columns: DataTableColumn<OrderRow>[] = [
      { key: 'number', header: 'رقم الفاتورة', sortable: true, render: (r) => r.number },
      { key: 'total', header: 'الإجمالي', numeric: true, render: (r) => `${r.total} ج.م` },
    ];
    const tableHtml = renderToStaticMarkup(
      createElement(DataTable<OrderRow>, {
        columns,
        rows: [{ id: 'ord_1', number: 'ORD-1004', total: 250 }],
        getRowKey: (r) => r.id,
        sortBy: 'number',
        sortDir: 'asc',
      }),
    );
    expect(tableHtml).toContain('ORD-1004');
    expect(tableHtml).toContain('tabular-nums');
    expect(tableHtml).toContain('aria-sort="ascending"');

    const filterHtml = renderToStaticMarkup(
      createElement(FilterBar, {
        search: 'ORD',
        onSearchChange: () => undefined,
        chips: [
          { id: 'all', label: 'الكل', count: 12 },
          { id: 'vip', label: 'عملاء VIP', count: 3 },
        ],
        activeChip: 'vip',
        onChipChange: () => undefined,
        onReset: () => undefined,
      }),
    );
    expect(filterHtml).toContain('عملاء VIP');
    expect(filterHtml).toContain('aria-pressed="true"');
    expect(filterHtml).toContain('إعادة ضبط');

    const connectionsHtml = renderToStaticMarkup(
      createElement(ConnectionsBar, {
        connections: [
          { type: 'journal_entry', id: 'je_1', label_ar: 'قيد محاسبي', route: '/accounting/gl', badge: 1, tone: 'info' },
        ],
        onNavigate: () => undefined,
      }),
    );
    expect(connectionsHtml).toContain('قيد محاسبي');

    const timelineHtml = renderToStaticMarkup(
      createElement(ActivityTimeline, {
        entries: [
          {
            id: 'evt_1',
            type: 'ORDER_DISCOUNT',
            title_ar: 'تعديل خصم فاتورة',
            actor_name: 'أحمد الكاشير',
            timestamp: '2026-11-22 14:30',
            override_by_name: 'محمد المدير',
            tone: 'warning',
          },
        ],
      }),
    );
    expect(timelineHtml).toContain('تعديل خصم فاتورة');
    expect(timelineHtml).toContain('اعتماد مدير: محمد المدير');

    const modalHtml = renderToStaticMarkup(
      createElement(Modal, {
        open: true,
        title: 'تأكيد التسوية',
        onClose: () => undefined,
        children: createElement('p', null, 'محتوى النافذة'),
      }),
    );
    expect(modalHtml).toContain('role="dialog"');
    expect(modalHtml).toContain('aria-modal="true"');
    expect(modalHtml).toContain('تأكيد التسوية');

    // 5. AwesomeBar fuzzy ranking
    const paletteItems: AwesomeBarItem[] = [
      { id: 'nav-pos', category: 'route', title: 'نقطة البيع', keywords: ['pos', 'kashier'] },
      { id: 'cust-1', category: 'customer', title: 'سارة محمود', subtitle: '01099887766', keywords: ['7766'] },
      { id: 'sku-1', category: 'item', title: 'إسبريسو دبل', subtitle: 'SKU-ESP-02', keywords: ['622123456'] },
    ];
    const phoneMatch = rankAwesomeBarItems(paletteItems, '7766');
    expect(phoneMatch.at(0)?.id).toBe('cust-1');
    const skuMatch = rankAwesomeBarItems(paletteItems, 'esp-02');
    expect(skuMatch.at(0)?.id).toBe('sku-1');

    // 6. POS shortcut matching
    expect(matchPosShortcut('F2')).toBe('focus_barcode');
    expect(matchPosShortcut('F4')).toBe('hold_cart');
    expect(matchPosShortcut('F9')).toBe('checkout');
    expect(matchPosShortcut('Escape')).toBe('clear_or_close');
    expect(matchPosShortcut('Enter')).toBeNull();
  });

  it('persists theme and density preferences and held carts safely without DOM globals', () => {
    const map = new Map<string, string>();
    const memoryStorage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
    };

    expect(readThemePreference(memoryStorage)).toBe('system');
    saveThemePreference('dark', memoryStorage);
    expect(readThemePreference(memoryStorage)).toBe('dark');

    expect(readDensityPreference(memoryStorage)).toBe('auto');
    saveDensityPreference('compact', memoryStorage);
    expect(readDensityPreference(memoryStorage)).toBe('compact');

    const carts: HeldCartEntry<{ sku: string; qty: number }>[] = [
      {
        id: 'hold-1',
        label: 'عميل #1',
        heldAt: '2026-11-22T12:00:00Z',
        branchId: 'br_main',
        userId: 'usr_cashier',
        items: [{ sku: 'ESP-1', qty: 2 }],
      },
    ];
    const encoded = serializeHeldCarts(carts);
    expect(parseHeldCarts<{ sku: string; qty: number }>(encoded)).toEqual(carts);
    expect(parseHeldCarts('not-json')).toEqual([]);
  });

  it('renders remaining primitives cleanly in SSR (Button, Badge, StatCard, PageHeader, Breadcrumbs, EmptyState, ToastStack, Drawer, AwesomeBar, PluginErrorBoundary)', () => {
    const html = renderToStaticMarkup(
      createElement(PluginErrorBoundary, {
        slotName: 'pos-slot',
        children: createElement(
          Fragment,
          null,
          createElement(PageHeader, {
            title: 'لوحة المبيعات',
            subtitle: 'ملخص اليوم',
            breadcrumbs: createElement(Breadcrumbs, {
              items: buildBreadcrumbs({ route: 'purchases', recordId: 'pur_5' }, 'PUR-005'),
            }),
            actions: createElement(Button, { variant: 'primary' }, 'حفظ'),
          }),
          createElement(StatCard, {
            label: 'المبيعات',
            value: '1,250 ج.م',
            tone: 'success',
            icon: createElement('span', null, 'icon'),
          }),
          createElement(Badge, { tone: 'info', children: 'مكتمل' }),
          createElement(EmptyState, {
            icon: createElement('span', null, 'empty'),
            title: 'لا توجد عناصر',
            description: 'أضف عنصراً للبدء',
          }),
          createElement(ToastStack, {
            toasts: [{ id: 1, kind: 'success', text: 'تم الحفظ بنجاح' }],
            onDismiss: () => undefined,
          }),
          createElement(Drawer, {
            open: true,
            title: 'تفاصيل العميل',
            onClose: () => undefined,
            wide: true,
            children: createElement('div', null, 'محتوى الدرج'),
          }),
          createElement(AwesomeBar, {
            open: true,
            onClose: () => undefined,
            items: [{ id: 'a1', category: 'action', title: 'فاتورة شراء جديدة' }],
            onSelect: () => undefined,
          }),
        ),
      }),
    );

    expect(html).toContain('لوحة المبيعات');
    expect(html).toContain('PUR-005');
    expect(html).toContain('min-h-[var(--control-height)]');
    expect(html).toContain('تم الحفظ بنجاح');
    expect(html).toContain('تفاصيل العميل');
    expect(html).toContain('فاتورة شراء جديدة');
  });
});
