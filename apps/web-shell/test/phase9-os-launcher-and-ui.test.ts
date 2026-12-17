import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '@nexcore/database';
import { LocalDeveloperPinProvider, type CatalogPluginItem, type ExternalPluginManifest } from '@nexcore/plugin-harness';
import {
  ROUTE_LABELS_AR,
  buildAppUrl,
  buildBreadcrumbs,
  parseAppUrl,
  type DensityPreference,
  type EffectiveDensity,
  type EffectiveTheme,
  type ParsedAppRoute,
  type ThemePreference,
} from '@nexcore/ui';
import { seedCairoDemoDatabase, startWebShellServer } from '@nexcore/web-shell';
import {
  getEnabledNavRoutes,
  isBootstrapPluginEnabled,
  isRouteEnabledForBootstrap,
} from '../client/src/lib/uxHelpers.js';
import type { AuthUser, BootstrapData, NavRoute } from '../client/src/lib/types.js';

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

async function loadComponentModule<P extends object>(
  compName: string,
  exportName: string,
): Promise<ComponentType<P>> {
  const mod: unknown = await import(`../client/src/components/${compName}.tsx`);
  if (typeof mod === 'object' && mod !== null && exportName in mod) {
    const fn = (mod as Record<string, ComponentType<P>>)[exportName];
    if (typeof fn === 'function') {
      return fn;
    }
  }
  throw new Error(`Expected exported React component "${exportName}" in ${compName}`);
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

async function authedFetch(
  url: string,
  cookie: string,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set('Cookie', cookie);
  return fetch(url, { ...init, headers });
}

function makeOwnerUser(): AuthUser {
  return {
    id: 'user_owner_default',
    name: 'صاحب الشركة',
    branch_id: 'branch_br1',
    role_code: 'owner',
    role_name: 'مالك',
    max_order_discount_bps: 10000,
  };
}

describe('Phase 9 / P9-T04: NexCore OS Launcher, Plugin Store & Schema-Driven UI', () => {
  it('routes /, /plugins, /plugin/:id with RTL breadcrumbs and hides NexCash completely when disabled', async () => {
    // 1. Router URL round-trip & Arabic RTL breadcrumbs
    expect(parseAppUrl('/')).toEqual({ route: 'launcher' });
    expect(buildAppUrl({ route: 'launcher' })).toBe('/');
    expect(parseAppUrl('/plugins/catalog')).toEqual({ route: 'plugins', tab: 'catalog' });
    expect(buildAppUrl({ route: 'plugins', tab: 'catalog' })).toBe('/plugins/catalog');
    expect(parseAppUrl('/plugin/custom.plugin.furniture')).toEqual({
      route: 'plugin',
      recordId: 'custom.plugin.furniture',
    });
    expect(buildAppUrl({ route: 'plugin', recordId: 'custom.plugin.furniture' })).toBe(
      '/plugin/custom.plugin.furniture',
    );

    const pluginCrumbs = buildBreadcrumbs(
      { route: 'plugin', recordId: 'custom.plugin.furniture' },
      'إدارة مصنع الأثاث',
    );
    expect(pluginCrumbs.map((c) => c.label)).toEqual([
      'الإضافات',
      ROUTE_LABELS_AR.plugin,
      'إدارة مصنع الأثاث',
    ]);

    // 2. Dynamic OS navigation gating & Schema-Driven SSR rendering
    const customPluginItem: CatalogPluginItem = {
      id: 'custom.plugin.furniture',
      brand_name: 'NexFurniture Custom',
      title_ar: 'إدارة مصنع الأثاث',
      description_ar: 'أوامر تشغيل الورش وحساب تكلفة الأخشاب',
      version: '1.0.0',
      vertical: 'manufacturing',
      icon: 'hammer',
      availability: 'installed',
      is_installed: true,
      is_enabled: true,
      is_external: true,
      is_removed: false,
      requires: [],
      ui_slots: [],
      ui_schema: {
        version: '1.0',
        primary_table_name: 'furniture_orders',
        kpis: [{ key: 'total_records', title_ar: 'إجمالي طلبيات الأثاث', format: 'number' }],
        fields: [
          { name: 'customer_name', label_ar: 'اسم العميل', type: 'text', required: true },
          { name: 'amount_piasters', label_ar: 'قيمة الطلبية', type: 'currency_piasters', required: true },
        ],
      },
    };

    const bootNoCash: BootstrapData = {
      organization: { id: 'org_default', name: 'شركة النور', default_currency: 'EGP' },
      data_mode: 'demo',
      active_branch_id: 'branch_br1',
      branches: [
        {
          id: 'branch_br1',
          code: 'BR1',
          name: 'الفرع الرئيسي',
          address: null,
          phone: null,
          is_local_server: 1,
          drawer_expense_max_piasters: 50000,
          cashier_max_shift_discount_piasters: 10000,
          tax_policy_id: 'tax_1',
        },
      ],
      warehouses: [],
      devices: [],
      categories: [],
      stock_matrix: {
        warehouses: [],
        items: [],
        low_stock_item_count: 0,
        in_transit_transfers_count: 0,
      },
      item_metadata: {},
      item_swatches: {},
      open_shift: null,
      tables: [],
      users: [],
      roles: [],
      suppliers: [],
      expense_categories: [],
      accounts: [],
      plugins: [
        {
          manifest: {
            id: 'nexcore.plugin.nexcash',
            brand_name: 'NexCash',
            title_ar: 'نقطة البيع والكاشير',
            description_ar: 'POS',
            version: '1.0.0',
            vertical: 'retail',
            requires: [],
          },
          branch_id: 'branch_br1',
          is_enabled: false,
          config: {},
          updated_at: null,
        },
        {
          manifest: {
            id: 'nexcore.plugin.nexcrm',
            brand_name: 'NexCRM',
            title_ar: 'إدارة العملاء والولاء',
            description_ar: 'CRM',
            version: '1.0.0',
            vertical: 'crm',
            requires: [],
          },
          branch_id: 'branch_br1',
          is_enabled: true,
          config: {},
          updated_at: null,
        },
        {
          manifest: {
            id: 'nexcore.plugin.nexbooks',
            brand_name: 'NexBooks',
            title_ar: 'المحاسبة والضرائب',
            description_ar: 'Accounting',
            version: '1.0.0',
            vertical: 'core',
            requires: [],
          },
          branch_id: 'branch_br1',
          is_enabled: true,
          config: {},
          updated_at: null,
        },
      ],
      catalog: [
        customPluginItem,
        {
          id: 'nexcore.plugin.nexcontracting',
          brand_name: 'NexContracting',
          title_ar: 'المقاولات والمشاريع',
          description_ar: 'مستخلصات المقاولين وعهد المهندسين',
          version: '0.1.0',
          vertical: 'contracting',
          icon: 'building',
          availability: 'coming_soon',
          is_installed: false,
          is_enabled: false,
          is_external: false,
          is_removed: false,
          requires: ['nexcore.plugin.nexbooks'],
          ui_slots: [],
        },
      ],
      ui_slots: [
        {
          slot_id: 'nexcrm.customers.screen',
          route: '/customers',
          label_ar: 'العملاء',
          brand_name: 'NexCRM',
          plugin_id: 'nexcore.plugin.nexcrm',
        },
        {
          slot_id: 'nexbooks.reports.screen',
          route: '/accounting',
          label_ar: 'الحسابات والضرائب',
          brand_name: 'NexBooks',
          plugin_id: 'nexcore.plugin.nexbooks',
        },
      ],
      active_preset: 'retail',
      transfers: [],
      proposals: [],
      setup_progress: {
        branches_count: 1,
        warehouses_count: 1,
        suppliers_count: 0,
        items_count: 0,
        purchases_count: 0,
        orders_count: 0,
        customers_count: 0,
        has_open_shift: false,
      },
    };

    expect(isBootstrapPluginEnabled(bootNoCash, 'nexcore.plugin.nexcash')).toBe(false);
    expect(isRouteEnabledForBootstrap(bootNoCash, 'pos')).toBe(false);
    expect(isRouteEnabledForBootstrap(bootNoCash, 'shifts')).toBe(false);
    expect(isRouteEnabledForBootstrap(bootNoCash, 'customers')).toBe(true);
    expect(isRouteEnabledForBootstrap(bootNoCash, 'accounting')).toBe(true);
    expect(isRouteEnabledForBootstrap(bootNoCash, 'plugins')).toBe(true);
    expect(isRouteEnabledForBootstrap(bootNoCash, 'plugin', 'custom.plugin.furniture')).toBe(true);

    const enabledRoutes = getEnabledNavRoutes(bootNoCash);
    expect(enabledRoutes).not.toContain('pos');
    expect(enabledRoutes).not.toContain('shifts');
    expect(enabledRoutes).toContain('launcher');
    expect(enabledRoutes).toContain('customers');
    expect(enabledRoutes).toContain('accounting');
    expect(enabledRoutes).toContain('plugins');

    const owner = makeOwnerUser();
    const noop = (): void => {};

    const LauncherPage = await loadPageComponent<{
      bootstrap: BootstrapData;
      user: AuthUser;
      onNavigate: (route: NavRoute | ParsedAppRoute | `/${string}`) => void;
      onRefresh: () => Promise<void>;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('LauncherPage', 'LauncherPage');

    const AppLayout = await loadComponentModule<{
      bootstrap: BootstrapData;
      user: AuthUser;
      parsedRoute: ParsedAppRoute;
      themePreference: ThemePreference;
      effectiveTheme: EffectiveTheme;
      densityPreference: DensityPreference;
      effectiveDensity: EffectiveDensity;
      onChangeTheme: (next: ThemePreference) => void;
      onChangeDensity: (next: DensityPreference) => void;
      onOpenAwesomeBar: () => void;
      onNavigate: (target: NavRoute | ParsedAppRoute | `/${string}`) => void;
      onBranchChange: (branchId: string) => void;
      onLogout: () => void;
      children: ReactNode;
    }>('Layout', 'AppLayout');

    const PluginsStorePage = await loadPageComponent<{
      bootstrap: BootstrapData;
      user: AuthUser;
      onNavigate: (route: NavRoute | `/${string}`) => void;
      onRefresh: () => Promise<void>;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('PluginsStorePage', 'PluginsStorePage');

    const DynamicPluginView = await loadComponentModule<{
      pluginId: string;
      bootstrap: BootstrapData;
      user: AuthUser;
      onNavigate: (route: NavRoute | `/${string}`) => void;
      notify: (kind: 'success' | 'error' | 'info', text: string) => void;
    }>('DynamicPluginView', 'DynamicPluginView');

    // Render LauncherPage when NexCash is disabled
    const launcherHtml = renderToStaticMarkup(
      createElement(LauncherPage, {
        bootstrap: bootNoCash,
        user: owner,
        onNavigate: noop,
        onRefresh: async () => {},
        notify: noop,
      }),
    );
    expect(launcherHtml).not.toContain('الكاشير');
    expect(launcherHtml).not.toContain('الورديات');
    expect(launcherHtml).toContain('العملاء');
    expect(launcherHtml).toContain('إدارة مصنع الأثاث');
    expect(launcherHtml).toContain('متجر الإضافات');

    // Render AppLayout sidebar when NexCash is disabled
    const layoutHtml = renderToStaticMarkup(
      createElement(AppLayout, {
        bootstrap: bootNoCash,
        user: owner,
        parsedRoute: { route: 'launcher' },
        themePreference: 'light',
        effectiveTheme: 'light',
        densityPreference: 'cozy',
        effectiveDensity: 'cozy',
        onChangeTheme: noop,
        onChangeDensity: noop,
        onOpenAwesomeBar: noop,
        onNavigate: noop,
        onBranchChange: noop,
        onLogout: noop,
        children: createElement('div', null, 'OS Content'),
      }),
    );
    expect(layoutHtml).not.toContain('الكاشير');
    expect(layoutHtml).not.toContain('الورديات');
    expect(layoutHtml).not.toContain('وردية مغلقة');
    expect(layoutHtml).not.toContain('وردية مفتوحة');
    expect(layoutHtml).toContain('data-rail-position="left"');
    expect(layoutHtml).toContain('التطبيقات');
    expect(layoutHtml).toContain('متجر الإضافات');
    expect(layoutHtml).toContain('إدارة مصنع الأثاث');

    // Render PluginsStorePage and DynamicPluginView
    const storeHtml = renderToStaticMarkup(
      createElement(PluginsStorePage, {
        bootstrap: bootNoCash,
        user: owner,
        onNavigate: noop,
        onRefresh: async () => {},
        notify: noop,
      }),
    );
    expect(storeHtml).toContain('متجر الإضافات');
    expect(storeHtml).toContain('إدارة مصنع الأثاث');

    const pluginHtml = renderToStaticMarkup(
      createElement(DynamicPluginView, {
        pluginId: 'custom.plugin.furniture',
        bootstrap: bootNoCash,
        user: owner,
        onNavigate: noop,
        notify: noop,
      }),
    );
    expect(pluginHtml).toContain('إدارة مصنع الأثاث (NexFurniture Custom)');
    expect(pluginHtml).toContain('إجمالي طلبيات الأثاث');
    expect(pluginHtml).toContain('جدول السجلات المعزول (furniture_orders)');
    expect(pluginHtml).toContain('ترحيل قيد لـ NexBooks');
  });

  it(
    'serves /api/plugins/catalog, enforces Developer PIN on external install/uninstall/restore, isolates store, and posts balanced GL over HTTP',
    { timeout: 60000 },
    async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p9-t04-http-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'p9-t04.sqlite');
    const pluginsDir = path.join(dir, 'plugins');
    const db = openDatabase({ dbPath });
    seedCairoDemoDatabase(db);

    const devProvider = new LocalDeveloperPinProvider({
      gateFilePath: path.join(dir, 'developer-gate.json'),
      initialPin: 'nex-dev-pin-7788',
    });

    const server = await startWebShellServer({
      db,
      dbPath,
      pluginsDir,
      port: 0,
      host: '127.0.0.1',
      enforceDeveloperPin: true,
      developerPinProvider: devProvider,
    });

    try {
      const loginRes = await fetch(`${server.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 'user_manager_1', pin_code: '9988' }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      expect(cookie).toContain('nexcore_sid=');

      const customManifest: ExternalPluginManifest = {
        id: 'custom.plugin.workshop',
        brand_name: 'NexWorkshop',
        title_ar: 'ورشة التصنيع المخصصة',
        description_ar: 'متابعة طلبيات التصنيع وربط التكلفة بالدفتر العام',
        version: '1.0.0',
        vertical: 'manufacturing',
        icon: 'hammer',
        ui_schema: {
          version: '1.0',
          primary_table_name: 'workshop_jobs',
          kpis: [{ key: 'total_records', title_ar: 'عدد الأوامر', format: 'number' }],
          fields: [{ name: 'job_code', label_ar: 'كود الطلبية', type: 'text', required: true }],
        },
      };

      // 1. Install without developer_pin -> 403 DEVELOPER_PIN_REQUIRED
      const noPinInstall = await authedFetch(`${server.url}/api/plugins/external/install`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ manifest: customManifest }),
      });
      expect(noPinInstall.status).toBe(403);

      // 2. Install WITH valid developer_pin -> 200 OK
      const okInstall = await authedFetch(`${server.url}/api/plugins/external/install`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ manifest: customManifest, developer_pin: 'nex-dev-pin-7788' }),
      });
      expect(okInstall.status).toBe(200);

      // 2b. Built-in ID hijack & SQL boundary injection in install files MUST be blocked (403)
      const hijackInstall = await authedFetch(`${server.url}/api/plugins/external/install`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          manifest: { ...customManifest, id: 'nexcore.plugin.nexcash' },
          developer_pin: 'nex-dev-pin-7788',
        }),
      });
      expect(hijackInstall.status).toBe(403);
      expect(((await hijackInstall.json()) as { error: string }).error).toContain(
        'BUILTIN_PLUGIN_ID_RESERVED',
      );

      const badFilesInstall = await authedFetch(
        `${server.url}/api/plugins/external/install`,
        cookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            manifest: { ...customManifest, id: 'custom.plugin.bad_sql_http' },
            files: { 'hack.ts': "db.exec(\"UPDATE users SET role_id='role_owner'\")" },
            developer_pin: 'nex-dev-pin-7788',
          }),
        },
      );
      expect(badFilesInstall.status).toBe(403);
      expect(((await badFilesInstall.json()) as { error: string }).error).toContain(
        'BOUNDARY_VIOLATION_DETECTED',
      );

      // 3. Verify GET /api/plugins/catalog includes custom + coming_soon entries
      const catRes = await authedFetch(`${server.url}/api/plugins/catalog?branch_id=branch_br1`, cookie);
      expect(catRes.status).toBe(200);
      const catJson = (await catRes.json()) as { ok: boolean; catalog: CatalogPluginItem[] };
      expect(catJson.catalog.some((c) => c.id === 'custom.plugin.workshop' && c.is_installed)).toBe(true);
      expect(
        catJson.catalog.some((c) => c.id === 'nexcore.plugin.nexcustody' && c.availability === 'builtin'),
      ).toBe(true);
      expect(
        catJson.catalog.some((c) => c.id === 'nexcore.plugin.nexcontracting' && c.availability === 'coming_soon'),
      ).toBe(true);

      // 4. Write & Read isolated per-plugin store over HTTP
      const storeWriteRes = await authedFetch(
        `${server.url}/api/plugins/external/custom.plugin.workshop/store`,
        cookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            data: { total_records: 1, records: [{ id: 'rec_1', job_code: 'JOB-99' }] },
          }),
        },
      );
      expect(storeWriteRes.status).toBe(200);

      const storeReadRes = await authedFetch(
        `${server.url}/api/plugins/external/custom.plugin.workshop/store`,
        cookie,
      );
      expect(storeReadRes.status).toBe(200);
      const storeReadJson = (await storeReadRes.json()) as {
        ok: boolean;
        store: { total_records: number };
      };
      expect(storeReadJson.store.total_records).toBe(1);

      // 5. Post balanced GL entry from external plugin over HTTP
      const jeRes = await authedFetch(`${server.url}/api/plugins/external/journal`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch_id: 'branch_br1',
          plugin_id: 'custom.plugin.workshop',
          description: 'تسوية خامات تشغيل الورشة',
          lines: [
            { account_code: '5010', debit_piasters: 75000, credit_piasters: 0 },
            { account_code: '1020', debit_piasters: 0, credit_piasters: 75000 },
          ],
        }),
      });
      expect(jeRes.status).toBe(200);
      const jeJson = (await jeRes.json()) as {
        ok: boolean;
        data: { source_plugin_id: string; total_debit_piasters: number };
      };
      expect(jeJson.data.source_plugin_id).toBe('custom.plugin.workshop');
      expect(jeJson.data.total_debit_piasters).toBe(75000);

      // 5b. Fail-closed GL journal bridge rejects coming_soon / non-existent plugins (403)
      const comingSoonJeRes = await authedFetch(
        `${server.url}/api/plugins/external/journal`,
        cookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            branch_id: 'branch_br1',
            plugin_id: 'nexcore.plugin.nexcontracting',
            description: 'محاولة من إضافة غير متاحة بعد',
            lines: [
              { account_code: '5010', debit_piasters: 10000, credit_piasters: 0 },
              { account_code: '1020', debit_piasters: 0, credit_piasters: 10000 },
            ],
          }),
        },
      );
      expect(comingSoonJeRes.status).toBe(403);
      expect(((await comingSoonJeRes.json()) as { error: string }).error).toContain(
        'PLUGIN_NOT_ENABLED',
      );

      // 6. Uninstall (Undo) -> catalog marks is_removed: true -> Restore brings it back
      const uninstallRes = await authedFetch(
        `${server.url}/api/plugins/external/uninstall`,
        cookie,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            plugin_id: 'custom.plugin.workshop',
            developer_pin: 'nex-dev-pin-7788',
          }),
        },
      );
      expect(uninstallRes.status).toBe(200);
      const uninstallJson = (await uninstallRes.json()) as { catalog: CatalogPluginItem[] };
      expect(
        uninstallJson.catalog.some((c) => c.id === 'custom.plugin.workshop' && c.is_removed),
      ).toBe(true);

      const restoreRes = await authedFetch(`${server.url}/api/plugins/external/restore`, cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plugin_id: 'custom.plugin.workshop',
          developer_pin: 'nex-dev-pin-7788',
        }),
      });
      expect(restoreRes.status).toBe(200);
      const restoreJson = (await restoreRes.json()) as { catalog: CatalogPluginItem[] };
      expect(
        restoreJson.catalog.some(
          (c) => c.id === 'custom.plugin.workshop' && c.is_installed && !c.is_removed,
        ),
      ).toBe(true);
    } finally {
      await server.close();
      db.close();
    }
  });
});
