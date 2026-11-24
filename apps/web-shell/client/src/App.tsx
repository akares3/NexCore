import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ROUTE_LABELS_AR,
  applyThemeAndDensity,
  buildAppUrl,
  parseAppUrl,
  readDensityPreference,
  readThemePreference,
  resolveEffectiveDensity,
  resolveEffectiveTheme,
  saveDensityPreference,
  saveThemePreference,
  type AwesomeBarItem,
  type DensityPreference,
  type ParsedAppRoute,
  type ThemePreference,
} from '@nexcore/ui';
import { AppLayout } from './components/Layout';
import { DynamicPluginView } from './components/DynamicPluginView';
import { AwesomeBar, PluginErrorBoundary, ToastStack, type ToastMessage } from './components/UiPrimitives';
import {
  apiGet,
  fetchBootstrap,
  fetchCurrentSessionUser,
  fetchPublicLoginInfo,
  logoutSession,
  setUnauthorizedHandler,
} from './lib/api';
import { formatEgp, translateErrorAr } from './lib/format';
import {
  getEnabledNavRoutes,
  isBootstrapPluginEnabled,
  isRouteEnabledForBootstrap,
} from './lib/uxHelpers';
import type {
  AuthUser,
  BootstrapData,
  CustomerDirectoryRecord,
  NavRoute,
  OrderRecord,
  PublicLoginInfo,
} from './lib/types';
import { AccountingPage } from './pages/AccountingPage';
import { CatalogPage } from './pages/CatalogPage';
import { CustomersPage } from './pages/CustomersPage';
import { DashboardPage } from './pages/DashboardPage';
import { KdsPage } from './pages/KdsPage';
import { LauncherPage } from './pages/LauncherPage';
import { LoginScreen } from './pages/LoginScreen';
import { OrdersPage } from './pages/OrdersPage';
import { PilotPage } from './pages/PilotPage';
import { PluginsStorePage } from './pages/PluginsStorePage';
import { PosPage } from './pages/PosPage';
import { PurchasesPage } from './pages/PurchasesPage';
import { SettingsPage } from './pages/SettingsPage';
import { ShiftsPage } from './pages/ShiftsPage';
import { StockPage } from './pages/StockPage';

export type QuickActionKind = 'new_purchase' | 'new_customer' | 'new_journal';

export interface QuickActionTrigger {
  kind: QuickActionKind;
  nonce: number;
}

const SETTINGS_TAB_AR: Record<string, string> = {
  branches: 'الفروع والمخازن',
  staff: 'الفريق والصلاحيات',
  plugins: 'الإضافات',
  pilot: 'NexPilot',
  backups: 'النسخ الاحتياطي',
};

const ACCOUNTING_TAB_AR: Record<string, string> = {
  pnl: 'الأرباح والخسائر',
  expenses: 'المصروفات',
  trial: 'ميزان المراجعة',
  journals: 'القيود والفترات',
};

function getInitialParsedRoute(): ParsedAppRoute {
  if (typeof window === 'undefined') {
    return { route: 'launcher' };
  }
  return parseAppUrl(window.location.pathname);
}

function getViewportIsNarrow(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 768;
}

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function App(): JSX.Element {
  const [loginInfo, setLoginInfo] = useState<PublicLoginInfo | null>(null);
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);
  const [activeBranchId, setActiveBranchId] = useState<string>('branch_br1');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [parsedRoute, setParsedRoute] = useState<ParsedAppRoute>(getInitialParsedRoute);
  const [recordLabel, setRecordLabel] = useState<string | undefined>(undefined);
  const [loadingInit, setLoadingInit] = useState<boolean>(true);
  const [loadingBoot, setLoadingBoot] = useState<boolean>(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Theme & Density state
  const [themePref, setThemePref] = useState<ThemePreference>(() => readThemePreference());
  const [densityPref, setDensityPref] = useState<DensityPreference>(() => readDensityPreference());
  const [systemDark, setSystemDark] = useState<boolean>(getSystemPrefersDark);
  const [isNarrow, setIsNarrow] = useState<boolean>(getViewportIsNarrow);

  // Global AwesomeBar (Ctrl+K / Cmd+K)
  const [awesomeOpen, setAwesomeOpen] = useState<boolean>(false);
  const [awesomeCustomers, setAwesomeCustomers] = useState<CustomerDirectoryRecord[]>([]);
  const [awesomeOrders, setAwesomeOrders] = useState<OrderRecord[]>([]);
  const [quickAction, setQuickAction] = useState<QuickActionTrigger | null>(null);

  const effectiveTheme = useMemo(
    () => resolveEffectiveTheme(themePref, systemDark),
    [themePref, systemDark],
  );
  const effectiveDensity = useMemo(
    () => resolveEffectiveDensity(parsedRoute.route, densityPref, isNarrow),
    [parsedRoute.route, densityPref, isNarrow],
  );

  useEffect(() => {
    applyThemeAndDensity({ theme: effectiveTheme, density: effectiveDensity });
  }, [effectiveTheme, effectiveDensity]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent): void => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = (): void => setIsNarrow(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const handleChangeTheme = useCallback((next: ThemePreference): void => {
    setThemePref(next);
    saveThemePreference(next);
  }, []);

  const handleChangeDensity = useCallback((next: DensityPreference): void => {
    setDensityPref(next);
    saveDensityPreference(next);
  }, []);

  const navigate = useCallback(
    (
      target: NavRoute | ParsedAppRoute | `/${string}`,
      options?: { replace?: boolean; quickAction?: QuickActionKind; recordLabel?: string },
    ): void => {
      const nextParsed: ParsedAppRoute =
        typeof target === 'string'
          ? target.startsWith('/')
            ? parseAppUrl(target)
            : { route: target as NavRoute }
          : target;

      setParsedRoute(nextParsed);
      setRecordLabel(options?.recordLabel);

      if (options?.quickAction) {
        setQuickAction({ kind: options.quickAction, nonce: Date.now() });
      }

      if (typeof window !== 'undefined') {
        const nextUrl = buildAppUrl(nextParsed);
        if (window.location.pathname !== nextUrl) {
          if (options?.replace) {
            window.history.replaceState(null, '', nextUrl);
          } else {
            window.history.pushState(null, '', nextUrl);
          }
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = (): void => {
      setParsedRoute(parseAppUrl(window.location.pathname));
      setRecordLabel(undefined);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !user) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setAwesomeOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user]);

  // Lazily enrich AwesomeBar with customers & recent orders when opened
  useEffect(() => {
    if (!awesomeOpen || !user) return;
    let cancelled = false;
    void (async () => {
      try {
        const [custRes, ordRes] = await Promise.all([
          apiGet<{ ok: boolean; customers: CustomerDirectoryRecord[] }>('/api/customers').catch(
            () => null,
          ),
          apiGet<{ ok: boolean; orders: OrderRecord[] }>(
            `/api/orders?branch_id=${encodeURIComponent(activeBranchId)}&limit=25`,
          ).catch(() => null),
        ]);
        if (cancelled) return;
        if (custRes?.customers) setAwesomeCustomers(custRes.customers);
        if (ordRes?.orders) setAwesomeOrders(ordRes.orders);
      } catch {
        // Non-fatal in palette enrichment
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [awesomeOpen, user, activeBranchId]);

  const notify = useCallback((kind: 'success' | 'error' | 'info', text: string): void => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, kind, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const refreshLoginInfo = useCallback(async (branchIdOverride?: string): Promise<PublicLoginInfo | null> => {
    try {
      const info = await fetchPublicLoginInfo(branchIdOverride);
      setLoginInfo(info);
      setBootError(null);
      return info;
    } catch (err: unknown) {
      setBootError(translateErrorAr(err instanceof Error ? err.message : String(err)));
      return null;
    }
  }, []);

  const refreshBootstrap = useCallback(
    async (branchIdOverride?: string): Promise<void> => {
      const targetBranch = branchIdOverride ?? activeBranchId;
      setLoadingBoot(true);
      try {
        const data = await fetchBootstrap(targetBranch);
        setBootstrap(data);
        setActiveBranchId(data.active_branch_id);
        setBootError(null);
      } catch (err: unknown) {
        setBootError(translateErrorAr(err instanceof Error ? err.message : String(err)));
      } finally {
        setLoadingBoot(false);
      }
    },
    [activeBranchId],
  );

  const initializeSession = useCallback(async (): Promise<void> => {
    setLoadingInit(true);
    try {
      const [info, currentUser] = await Promise.all([
        refreshLoginInfo(),
        fetchCurrentSessionUser(),
      ]);
      if (currentUser) {
        setUser(currentUser);
        const currentPath =
          typeof window !== 'undefined' ? window.location.pathname : '/';
        if (currentPath === '/' || currentPath === '') {
          navigate('launcher', { replace: true });
        } else {
          setParsedRoute(parseAppUrl(currentPath));
        }
        await refreshBootstrap(currentUser.branch_id ?? info?.active_branch_id ?? 'branch_br1');
      } else {
        setUser(null);
        setBootstrap(null);
      }
    } finally {
      setLoadingInit(false);
    }
  }, [navigate, refreshBootstrap, refreshLoginInfo]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setBootstrap(null);
      void refreshLoginInfo();
    });
    void initializeSession();
    return () => {
      setUnauthorizedHandler(null);
    };
  }, [initializeSession, refreshLoginInfo]);

  const handleBranchChange = (branchId: string): void => {
    setActiveBranchId(branchId);
    void refreshBootstrap(branchId);
  };

  const handleLogout = async (): Promise<void> => {
    try {
      await logoutSession();
    } catch {
      // ignore network failure while clearing local auth state
    }
    setUser(null);
    setBootstrap(null);
    navigate('launcher', { replace: true });
    await refreshLoginInfo();
  };

  const handleResetComplete = (_nextBootstrap: BootstrapData | null, message: string): void => {
    setUser(null);
    setBootstrap(null);
    navigate('launcher', { replace: true });
    void refreshLoginInfo();
    notify('success', message);
  };

  const route = parsedRoute.route;
  useEffect(() => {
    if (!bootstrap) return;
    if (!isRouteEnabledForBootstrap(bootstrap, route, parsedRoute.recordId)) {
      navigate('launcher', { replace: true });
    }
  }, [bootstrap, route, parsedRoute.recordId, navigate]);
  const effectiveBreadcrumbLabel = useMemo(() => {
    if (recordLabel) return recordLabel;
    if (parsedRoute.route === 'settings' && parsedRoute.tab) {
      return SETTINGS_TAB_AR[parsedRoute.tab] ?? parsedRoute.tab;
    }
    if (parsedRoute.route === 'accounting' && parsedRoute.tab) {
      return ACCOUNTING_TAB_AR[parsedRoute.tab] ?? parsedRoute.tab;
    }
    return undefined;
  }, [recordLabel, parsedRoute]);

  const awesomeBarItems = useMemo<AwesomeBarItem[]>(() => {
    if (!bootstrap || !user) return [];
    const items: AwesomeBarItem[] = [];
    const canBackOffice =
      user.role_code === 'owner' ||
      user.role_code === 'manager' ||
      user.role_code === 'accountant';

    const routeOrder = getEnabledNavRoutes(bootstrap);
    for (const r of routeOrder) {
      items.push({
        id: `route:${r}`,
        category: 'route',
        title: ROUTE_LABELS_AR[r],
        subtitle: r === 'launcher' ? '/' : `/${r}`,
        keywords: [r, ROUTE_LABELS_AR[r]],
        onSelect: () => navigate(r),
      });
    }

    const externalEnabled = (bootstrap.catalog ?? []).filter(
      (c) => c.is_external && c.is_installed && !c.is_removed && c.is_enabled,
    );
    for (const ext of externalEnabled) {
      items.push({
        id: `route:plugin:${ext.id}`,
        category: 'route',
        title: `${ext.title_ar} (${ext.brand_name})`,
        subtitle: `/plugin/${ext.id}`,
        keywords: [ext.id, ext.brand_name, ext.title_ar],
        onSelect: () => navigate({ route: 'plugin', recordId: ext.id }, { recordLabel: ext.title_ar }),
      });
    }

    const isStockEnabled = isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexstock');
    const isBooksEnabled = isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexbooks');
    const isCrmEnabled = isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexcrm');
    const isCashEnabled = isBootstrapPluginEnabled(bootstrap, 'nexcore.plugin.nexcash');

    if (canBackOffice && isStockEnabled) {
      items.push({
        id: 'action:new_purchase',
        category: 'action',
        title: 'فاتورة شراء جديدة',
        subtitle: 'إضافة بضاعة للمخزن وترحيل قيد المورد',
        keywords: ['شراء', 'فاتورة', 'مورد', 'purchase'],
        onSelect: () => navigate('purchases', { quickAction: 'new_purchase' }),
      });
    }
    if (canBackOffice && isBooksEnabled) {
      items.push({
        id: 'action:new_journal',
        category: 'action',
        title: 'قيد يدوي جديد',
        subtitle: 'عرض القيود اليومية والفترات المحاسبية',
        keywords: ['قيد', 'محاسبة', 'journal', 'accounting'],
        onSelect: () => navigate({ route: 'accounting', tab: 'journals' }),
      });
    }

    if (isCrmEnabled) {
      items.push({
        id: 'action:new_customer',
        category: 'action',
        title: 'عميل جديد',
        subtitle: 'تسجيل عميل جديد في NexCRM',
        keywords: ['عميل', 'ولاء', 'customer', 'crm'],
        onSelect: () => navigate('customers', { quickAction: 'new_customer' }),
      });
    }

    items.push({
      id: 'action:toggle_theme',
      category: 'action',
      title: 'تبديل الوضع الليلي',
      subtitle: effectiveTheme === 'dark' ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن',
      keywords: ['داكن', 'ليلي', 'فاتح', 'theme', 'dark'],
      onSelect: () => handleChangeTheme(effectiveTheme === 'dark' ? 'light' : 'dark'),
    });

    items.push({
      id: 'action:toggle_density',
      category: 'action',
      title: 'تبديل الكثافة',
      subtitle: effectiveDensity === 'cozy' ? 'التبديل إلى المكثّف (32px)' : 'التبديل إلى اللمسي (44px)',
      keywords: ['كثافة', 'لمسي', 'density', 'cozy', 'compact'],
      onSelect: () => handleChangeDensity(effectiveDensity === 'cozy' ? 'compact' : 'cozy'),
    });

    if (isStockEnabled) {
      for (const item of bootstrap.stock_matrix.items.slice(0, 80)) {
        items.push({
          id: `item:${item.item_id}`,
          category: 'item',
          title: item.name,
          subtitle: `${item.sku}${item.barcode ? ` · ${item.barcode}` : ''} · ${formatEgp(item.sale_price_piasters)}`,
          keywords: [item.sku, item.barcode ?? '', item.name],
          badge: `${item.total_on_hand_base_units}`,
          onSelect: () => navigate('catalog'),
        });
      }
    }

    if (isCrmEnabled) {
      for (const cust of awesomeCustomers.slice(0, 50)) {
        items.push({
          id: `customer:${cust.id}`,
          category: 'customer',
          title: cust.name,
          subtitle: `${cust.phone_display} (${cust.phone_last4})`,
          keywords: [cust.name, cust.phone_last4, cust.phone_display],
          badge: cust.is_vip ? 'VIP' : undefined,
          onSelect: () => navigate({ route: 'customers', recordId: cust.id }, { recordLabel: cust.name }),
        });
      }
    }

    if (isCashEnabled) {
      for (const ord of awesomeOrders.slice(0, 30)) {
        items.push({
          id: `order:${ord.id}`,
          category: 'order',
          title: ord.order_number,
          subtitle: `${ord.customer_name ?? 'عميل عابر'} · ${formatEgp(ord.total_piasters)}`,
          keywords: [ord.order_number, ord.customer_name ?? '', ord.customer_phone ?? ''],
          onSelect: () => navigate({ route: 'orders', recordId: ord.id }, { recordLabel: ord.order_number }),
        });
      }
    }

    return items;
  }, [
    bootstrap,
    user,
    effectiveTheme,
    effectiveDensity,
    awesomeCustomers,
    awesomeOrders,
    navigate,
    handleChangeTheme,
    handleChangeDensity,
  ]);

  if (loadingInit) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-canvas)] text-sm font-semibold text-[var(--ink-secondary)]">
        جاري تشغيل منظومة NexCore ERP...
      </div>
    );
  }

  if (!user) {
    if (!loginInfo) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[var(--surface-canvas)] p-6 text-center">
          <p className="text-sm font-bold text-[var(--tone-danger-ink)]">
            {bootError ?? 'تعذّر الاتصال بالخادم'}
          </p>
          <button
            type="button"
            onClick={() => void initializeSession()}
            className="min-h-[var(--control-height)] rounded-[var(--radius-control)] bg-[var(--ink-primary)] px-4 py-2 text-xs font-bold text-[var(--ink-on-accent)]"
          >
            إعادة المحاولة
          </button>
        </div>
      );
    }

    return (
      <>
        <LoginScreen
          loginInfo={loginInfo}
          onLoginSuccess={(loggedInUser) => {
            setUser(loggedInUser);
            const currentPath =
              typeof window !== 'undefined' ? window.location.pathname : '/';
            if (currentPath === '/' || currentPath === '') {
              navigate('launcher', { replace: true });
            } else {
              setParsedRoute(parseAppUrl(currentPath));
            }
            void refreshBootstrap(loggedInUser.branch_id ?? loginInfo.active_branch_id);
          }}
        />
        <ToastStack
          toasts={toasts}
          onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
        />
      </>
    );
  }

  if (!bootstrap) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[var(--surface-canvas)] p-6 text-center">
        {loadingBoot ? (
          <p className="text-sm font-semibold text-[var(--ink-secondary)]">
            جاري تحميل بيانات المنظومة...
          </p>
        ) : (
          <>
            <p className="text-sm font-bold text-[var(--tone-danger-ink)]">
              {bootError ?? 'تعذّر تحميل بيانات المنظومة'}
            </p>
            <button
              type="button"
              onClick={() => void refreshBootstrap()}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] bg-[var(--ink-primary)] px-4 py-2 text-xs font-bold text-[var(--ink-on-accent)]"
            >
              إعادة المحاولة
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <>
      <AppLayout
        bootstrap={bootstrap}
        user={user}
        parsedRoute={parsedRoute}
        recordLabel={effectiveBreadcrumbLabel}
        themePreference={themePref}
        effectiveTheme={effectiveTheme}
        densityPreference={densityPref}
        effectiveDensity={effectiveDensity}
        onChangeTheme={handleChangeTheme}
        onChangeDensity={handleChangeDensity}
        onOpenAwesomeBar={() => setAwesomeOpen(true)}
        onNavigate={(target) => navigate(target)}
        onBranchChange={handleBranchChange}
        onLogout={() => {
          void handleLogout();
        }}
      >
        <PluginErrorBoundary
          slotName={route}
          resetKey={`${route}:${parsedRoute.recordId ?? ''}:${parsedRoute.tab ?? ''}`}
          onReset={() => {
            void refreshBootstrap();
          }}
        >
          {route === 'launcher' ? (
            <LauncherPage
              bootstrap={bootstrap}
              user={user}
              onNavigate={(target) => navigate(target)}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'plugins' ? (
            <PluginsStorePage
              bootstrap={bootstrap}
              user={user}
              onNavigate={(target) => navigate(target)}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'plugin' && isRouteEnabledForBootstrap(bootstrap, 'plugin', parsedRoute.recordId) ? (
            <DynamicPluginView
              pluginId={parsedRoute.recordId ?? ''}
              bootstrap={bootstrap}
              user={user}
              onNavigate={(target) => navigate(target)}
              notify={notify}
            />
          ) : null}

          {route === 'dashboard' ? (
            <DashboardPage
              bootstrap={bootstrap}
              user={user}
              onNavigate={(target) => navigate(target)}
              onRefresh={() => refreshBootstrap()}
              onResetComplete={handleResetComplete}
              notify={notify}
            />
          ) : null}

          {route === 'pos' && isRouteEnabledForBootstrap(bootstrap, 'pos') ? (
            <PosPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              onNavigate={(target) => navigate(target)}
              notify={notify}
            />
          ) : null}

          {route === 'orders' && isRouteEnabledForBootstrap(bootstrap, 'orders') ? (
            <OrdersPage
              bootstrap={bootstrap}
              user={user}
              selectedRecordId={parsedRoute.recordId}
              onSelectRecord={(id, label) =>
                navigate(id ? { route: 'orders', recordId: id } : { route: 'orders' }, {
                  recordLabel: label,
                })
              }
              onNavigate={(target) => navigate(target)}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'shifts' && isRouteEnabledForBootstrap(bootstrap, 'shifts') ? (
            <ShiftsPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'kds' && isRouteEnabledForBootstrap(bootstrap, 'kds') ? (
            <KdsPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'catalog' && isRouteEnabledForBootstrap(bootstrap, 'catalog') ? (
            <CatalogPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'stock' && isRouteEnabledForBootstrap(bootstrap, 'stock') ? (
            <StockPage
              bootstrap={bootstrap}
              user={user}
              selectedRecordId={parsedRoute.recordId}
              onSelectRecord={(id, label) =>
                navigate(id ? { route: 'stock', recordId: id } : { route: 'stock' }, {
                  recordLabel: label,
                })
              }
              onRefresh={() => refreshBootstrap()}
              onNavigate={(target) => navigate(target)}
              notify={notify}
            />
          ) : null}

          {route === 'purchases' && isRouteEnabledForBootstrap(bootstrap, 'purchases') ? (
            <PurchasesPage
              bootstrap={bootstrap}
              user={user}
              selectedRecordId={parsedRoute.recordId}
              quickAction={quickAction?.kind === 'new_purchase' ? quickAction.nonce : undefined}
              onSelectRecord={(id, label) =>
                navigate(id ? { route: 'purchases', recordId: id } : { route: 'purchases' }, {
                  recordLabel: label,
                })
              }
              onNavigate={(target) => navigate(target)}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'customers' && isRouteEnabledForBootstrap(bootstrap, 'customers') ? (
            <CustomersPage
              bootstrap={bootstrap}
              user={user}
              selectedRecordId={parsedRoute.recordId}
              quickAction={quickAction?.kind === 'new_customer' ? quickAction.nonce : undefined}
              onSelectRecord={(id, label) =>
                navigate(id ? { route: 'customers', recordId: id } : { route: 'customers' }, {
                  recordLabel: label,
                })
              }
              onNavigate={(target) => navigate(target)}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'accounting' && isRouteEnabledForBootstrap(bootstrap, 'accounting') ? (
            <AccountingPage
              bootstrap={bootstrap}
              user={user}
              activeTab={parsedRoute.tab}
              onTabChange={(tab) => navigate({ route: 'accounting', tab })}
              onNavigate={(target) => navigate(target)}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'pilot' && isRouteEnabledForBootstrap(bootstrap, 'pilot') ? (
            <PilotPage
              bootstrap={bootstrap}
              user={user}
              activeTab={parsedRoute.tab}
              onTabChange={(tab) => navigate({ route: 'pilot', tab })}
              onNavigate={(target) => navigate(target)}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'settings' ? (
            <SettingsPage
              bootstrap={bootstrap}
              user={user}
              activeTab={parsedRoute.tab}
              onTabChange={(tab) => navigate({ route: 'settings', tab })}
              onNavigate={(target) => navigate(target)}
              onRefresh={() => refreshBootstrap()}
              onResetComplete={handleResetComplete}
              notify={notify}
            />
          ) : null}
        </PluginErrorBoundary>
      </AppLayout>

      <AwesomeBar
        open={awesomeOpen}
        onClose={() => setAwesomeOpen(false)}
        items={awesomeBarItems}
        onSelect={() => {
          // Item-level onSelect executes the target action cleanly.
        }}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </>
  );
}
