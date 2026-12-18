import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PILOT_TAB_LABELS_AR,
  PILOT_TAB_LABELS_EN,
  ROUTE_LABELS_AR,
  ROUTE_LABELS_EN,
  applyThemeAndDensity,
  buildAppUrl,
  getRouteLabel,
  isAwesomeBarShortcut,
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
import { AutoLockModal } from './components/AutoLockModal';
import { ChangeDefaultPinModal } from './components/ChangeDefaultPinModal';
import { AppLayout } from './components/Layout';
import { AwesomeBar, PluginErrorBoundary, ToastStack, type ToastMessage } from './components/UiPrimitives';
import {
  apiGet,
  fetchBootstrap,
  fetchCurrentSessionUser,
  fetchPublicLoginInfo,
  lockScreenApi,
  logoutSession,
  setUnauthorizedHandler,
} from './lib/api';
import { formatEgp, translateError } from './lib/format';
import { useI18n } from './lib/i18n';
import {
  getEnabledNavRoutes,
  isRouteEnabledForBootstrap,
  reduceAuthLockEvent,
} from './lib/uxHelpers';
import type {
  AuthUser,
  BootstrapData,
  CustomerDirectoryRecord,
  NavRoute,
  OrderRecord,
  PublicLoginInfo,
} from './lib/types';
import { clientPluginRegistry } from './plugins/registry';
import { LauncherPage } from './pages/LauncherPage';
import { LoginScreen } from './pages/LoginScreen';
import { PluginsStorePage } from './pages/PluginsStorePage';
import { SettingsPage } from './pages/SettingsPage';

export type QuickActionKind = 'new_purchase' | 'new_customer' | 'new_journal';

export interface QuickActionTrigger {
  kind: QuickActionKind;
  nonce: number;
}

const SETTINGS_TAB_EN: Record<string, string> = {
  branches: 'Branches',
  staff: 'Team',
  printing: 'Print Templates',
  plugins: 'Plugins',
  pilot: 'NexPilot',
  audit: 'Audit Log',
  backups: 'Backups',
  import: 'Data Import',
};

const ACCOUNTING_TAB_EN: Record<string, string> = {
  pnl: 'Profit & Loss',
  expenses: 'Expenses',
  trial: 'Trial Balance',
  journals: 'Journals',
  bills: 'Supplier Bills',
  assets: 'Fixed Assets',
  operations: 'Operations',
};

const SETTINGS_TAB_AR: Record<string, string> = {
  branches: 'الفروع والمخازن',
  staff: 'الفريق والصلاحيات',
  printing: 'الطباعة والقوالب',
  plugins: 'الإضافات',
  pilot: 'NexPilot',
  audit: 'سجل الرقابة',
  backups: 'النسخ الاحتياطي',
  import: 'استيراد البيانات',
};

const ACCOUNTING_TAB_AR: Record<string, string> = {
  pnl: 'الأرباح والخسائر',
  expenses: 'المصروفات',
  trial: 'ميزان المراجعة',
  journals: 'القيود والفترات',
  bills: 'فواتير الموردين',
  assets: 'الأصول الثابتة',
  operations: 'العمليات المتقدمة',
};

const ACTIVE_BRANCH_STORAGE_KEY = 'nexcore.activeBranchId';

function readSavedBranchId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.sessionStorage.getItem(ACTIVE_BRANCH_STORAGE_KEY)?.trim();
    return val ? val : null;
  } catch {
    return null;
  }
}

function writeSavedBranchId(branchId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (branchId && branchId.trim()) {
      window.sessionStorage.setItem(ACTIVE_BRANCH_STORAGE_KEY, branchId.trim());
    } else {
      window.sessionStorage.removeItem(ACTIVE_BRANCH_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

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
  const { lang, setLang, tx } = useI18n();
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

  // Shared-screen Auto-Lock overlay (preserves active POS state underneath)
  const [screenLocked, setScreenLocked] = useState<boolean>(false);
  const screenLockedRef = useRef<boolean>(false);

  const updateScreenLocked = useCallback((next: boolean): void => {
    screenLockedRef.current = next;
    setScreenLocked(next);
  }, []);

  const handleLockScreen = useCallback((): void => {
    updateScreenLocked(true);
    void lockScreenApi().catch(() => {
      // UI remains locked locally even if session lock call returned early
    });
  }, [updateScreenLocked]);

  useEffect(() => {
    if (typeof window === 'undefined' || !user || !bootstrap || screenLocked) return;
    const lockCfg = bootstrap.security_auto_lock;
    if (lockCfg && lockCfg.enabled === false) return;
    const idleMinutes =
      lockCfg && typeof lockCfg.idle_minutes === 'number' && lockCfg.idle_minutes > 0
        ? lockCfg.idle_minutes
        : 5;
    const timeoutMs = Math.max(1, idleMinutes) * 60_000;
    let timerId = window.setTimeout(handleLockScreen, timeoutMs);

    const resetTimer = (): void => {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(handleLockScreen, timeoutMs);
    };

    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'wheel',
    ];
    for (const evt of events) {
      window.addEventListener(evt, resetTimer, { passive: true });
    }
    return () => {
      window.clearTimeout(timerId);
      for (const evt of events) {
        window.removeEventListener(evt, resetTimer);
      }
    };
  }, [user, bootstrap, screenLocked, handleLockScreen]);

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
      if (isAwesomeBarShortcut(event)) {
        event.preventDefault();
        setAwesomeOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user]);

  // Lazily enrich AwesomeBar with enabled plugin records (zero 403s when NexCash/NexCRM disabled)
  useEffect(() => {
    if (!awesomeOpen || !user) return;
    const canCustomers = bootstrap
      ? isRouteEnabledForBootstrap(bootstrap, 'customers')
      : false;
    const canOrders = bootstrap ? isRouteEnabledForBootstrap(bootstrap, 'orders') : false;
    if (!canCustomers && !canOrders) return;
    let cancelled = false;
    void (async () => {
      try {
        const [custRes, ordRes] = await Promise.all([
          canCustomers
            ? apiGet<{ ok: boolean; customers: CustomerDirectoryRecord[] }>('/api/customers').catch(
                () => null,
              )
            : Promise.resolve(null),
          canOrders
            ? apiGet<{ ok: boolean; orders: OrderRecord[] }>(
                `/api/orders?branch_id=${encodeURIComponent(activeBranchId)}&limit=25`,
              ).catch(() => null)
            : Promise.resolve(null),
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
  }, [awesomeOpen, user, bootstrap, activeBranchId]);

  const notify = useCallback((kind: 'success' | 'error' | 'info', text: string): void => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, kind, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const activeBranchIdRef = useRef<string>(activeBranchId);
  activeBranchIdRef.current = activeBranchId;
  const langRef = useRef(lang);
  langRef.current = lang;
  const bootstrapReqSeqRef = useRef<number>(0);

  const refreshLoginInfo = useCallback(async (branchIdOverride?: string): Promise<PublicLoginInfo | null> => {
    try {
      const info = await fetchPublicLoginInfo(branchIdOverride);
      setLoginInfo(info);
      setBootError(null);
      return info;
    } catch (err: unknown) {
      setBootError(translateError(err instanceof Error ? err.message : String(err), langRef.current));
      return null;
    }
  }, []);

  const refreshBootstrap = useCallback(
    async (branchIdOverride?: string): Promise<void> => {
      const targetBranch = branchIdOverride ?? activeBranchIdRef.current;
      const reqId = ++bootstrapReqSeqRef.current;
      setLoadingBoot(true);
      try {
        const data = await fetchBootstrap(targetBranch);
        if (reqId !== bootstrapReqSeqRef.current) return;
        setBootstrap(data);
        setActiveBranchId(data.active_branch_id);
        setBootError(null);
      } catch (err: unknown) {
        if (reqId !== bootstrapReqSeqRef.current) return;
        setBootError(translateError(err instanceof Error ? err.message : String(err), langRef.current));
      } finally {
        if (reqId === bootstrapReqSeqRef.current) {
          setLoadingBoot(false);
        }
      }
    },
    [],
  );

  const initializeSession = useCallback(async (): Promise<void> => {
    setLoadingInit(true);
    try {
      const [info, currentUser] = await Promise.all([
        refreshLoginInfo(),
        fetchCurrentSessionUser(),
      ]);
      if (currentUser) {
        updateScreenLocked(false);
        setUser(currentUser);
        const currentPath =
          typeof window !== 'undefined' ? window.location.pathname : '/';
        if (currentPath === '/' || currentPath === '') {
          navigate('launcher', { replace: true });
        } else {
          setParsedRoute(parseAppUrl(currentPath));
        }
        const canSwitchBranches =
          currentUser.role_code === 'owner' || currentUser.role_code === 'accountant';
        const savedBranch = canSwitchBranches ? readSavedBranchId() : null;
        const initialBranch =
          savedBranch ?? currentUser.branch_id ?? info?.active_branch_id ?? 'branch_br1';
        await refreshBootstrap(initialBranch);
      } else {
        updateScreenLocked(false);
        setUser(null);
        setBootstrap(null);
      }
    } finally {
      setLoadingInit(false);
    }
  }, [navigate, refreshBootstrap, refreshLoginInfo, updateScreenLocked]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      const transition = reduceAuthLockEvent(
        { authenticated: true, screenLocked: screenLockedRef.current },
        'unauthorized_401',
      );
      if (transition.ignoreUnauthorized) {
        return;
      }
      updateScreenLocked(transition.next.screenLocked);
      setUser(null);
      setBootstrap(null);
      void refreshLoginInfo();
    });
    void initializeSession();
    return () => {
      setUnauthorizedHandler(null);
    };
  }, [initializeSession, refreshLoginInfo, updateScreenLocked]);

  const handleBranchChange = (branchId: string): void => {
    writeSavedBranchId(branchId);
    setActiveBranchId(branchId);
    void refreshBootstrap(branchId);
  };

  const handleLogout = async (): Promise<void> => {
    updateScreenLocked(false);
    writeSavedBranchId(null);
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
    updateScreenLocked(false);
    writeSavedBranchId(null);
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
      const map = lang === 'en' ? SETTINGS_TAB_EN : SETTINGS_TAB_AR;
      return map[parsedRoute.tab] ?? parsedRoute.tab;
    }
    if (parsedRoute.route === 'accounting' && parsedRoute.tab) {
      const map = lang === 'en' ? ACCOUNTING_TAB_EN : ACCOUNTING_TAB_AR;
      return map[parsedRoute.tab] ?? parsedRoute.tab;
    }
    if (parsedRoute.route === 'custody' && parsedRoute.tab) {
      const custodyTabs: Record<string, string> =
        lang === 'en'
          ? {
              overview: 'Liquidity',
              wallets: 'Safes & Custody',
              spend: 'Spend & Advances',
              revenues: 'Daily Revenue',
              settlement: 'Settlement',
            }
          : {
              overview: 'ملخص السيولة',
              wallets: 'الخزائن والعهد',
              spend: 'الصرف والسلف',
              revenues: 'الإيراد اليومي',
              settlement: 'تصفية العهدة',
            };
      return custodyTabs[parsedRoute.tab] ?? parsedRoute.tab;
    }
    if (parsedRoute.route === 'pilot' && parsedRoute.tab) {
      const map = lang === 'en' ? PILOT_TAB_LABELS_EN : PILOT_TAB_LABELS_AR;
      return map[parsedRoute.tab] ?? parsedRoute.tab;
    }
    return undefined;
  }, [recordLabel, parsedRoute, lang]);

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
        title: getRouteLabel(r, lang),
        subtitle: r === 'launcher' ? '/' : `/${r}`,
        keywords: [r, ROUTE_LABELS_AR[r], ROUTE_LABELS_EN[r]],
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
        title: lang === 'en' ? ext.brand_name : ext.title_ar,
        subtitle: `/plugin/${ext.id}`,
        keywords: [ext.id, ext.brand_name, ext.title_ar],
        onSelect: () =>
          navigate(
            { route: 'plugin', recordId: ext.id },
            { recordLabel: lang === 'en' ? ext.brand_name : ext.title_ar },
          ),
      });
    }

    const canPurchases = canBackOffice && isRouteEnabledForBootstrap(bootstrap, 'purchases');
    const canAccounting = canBackOffice && isRouteEnabledForBootstrap(bootstrap, 'accounting');
    const canCustomers = isRouteEnabledForBootstrap(bootstrap, 'customers');
    const canStock = isRouteEnabledForBootstrap(bootstrap, 'stock');
    const canOrders = isRouteEnabledForBootstrap(bootstrap, 'orders');

    if (canPurchases) {
      items.push({
        id: 'action:new_purchase',
        category: 'action',
        title: tx('فاتورة شراء جديدة', 'New Purchase Invoice'),
        subtitle: tx('إضافة بضاعة وترحيل للمورد', 'Record stock and supplier payable'),
        keywords: ['شراء', 'فاتورة', 'مورد', 'purchase'],
        onSelect: () => navigate('purchases', { quickAction: 'new_purchase' }),
      });
    }
    if (canAccounting) {
      items.push({
        id: 'action:new_journal',
        category: 'action',
        title: tx('قيد يومية', 'Journal Entries'),
        subtitle: tx('القيود والفترات المحاسبية', 'Journals and accounting periods'),
        keywords: ['قيد', 'محاسبة', 'journal', 'accounting'],
        onSelect: () => navigate({ route: 'accounting', tab: 'journals' }),
      });
      const accSubTabs: Array<{ tab: string; ar: string; en: string; kw: string[] }> = [
        { tab: 'expenses', ar: 'المصروفات الإدارية', en: 'Back-Office Expenses', kw: ['مصروف', 'مصروفات', 'نفقات', 'expense', 'expenses'] },
        { tab: 'bills', ar: 'فواتير الموردين', en: 'Supplier Bills', kw: ['فاتورة', 'مورد', 'فواتير', 'مقاولات', 'خدمات', 'bill', 'supplier', 'bills'] },
        { tab: 'assets', ar: 'الأصول الثابتة', en: 'Fixed Assets', kw: ['أصل', 'اصول', 'ثابتة', 'تجهيزات', 'asset', 'assets', 'fixed'] },
        { tab: 'trial', ar: 'ميزان المراجعة', en: 'Trial Balance', kw: ['ميزان', 'مراجعة', 'حسابات', 'trial', 'balance'] },
        { tab: 'pnl', ar: 'الأرباح والخسائر', en: 'Profit & Loss', kw: ['ربح', 'أرباح', 'خسائر', 'دخل', 'pnl', 'profit', 'loss'] },
      ];
      for (const sub of accSubTabs) {
        items.push({
          id: `route:accounting:${sub.tab}`,
          category: 'route',
          title: tx(`الحسابات ← ${sub.ar}`, `Accounting → ${sub.en}`),
          subtitle: `/accounting/${sub.tab}`,
          keywords: [...sub.kw, sub.ar, sub.en, 'accounting', 'nexbooks'],
          onSelect: () => navigate({ route: 'accounting', tab: sub.tab }),
        });
      }
    }

    if (canBackOffice && isRouteEnabledForBootstrap(bootstrap, 'custody')) {
      const custodySubTabs: Array<{ tab: string; ar: string; en: string; kw: string[] }> = [
        { tab: 'wallets', ar: 'الخزائن والعهد', en: 'Safes & Custodies', kw: ['خزنة', 'خزائن', 'عهدة', 'عهد', 'تحويل', 'wallet', 'wallets', 'safe', 'safes', 'custody'] },
        { tab: 'spend', ar: 'الصرف والسلف', en: 'Spend & Advances', kw: ['صرف', 'سلفة', 'سلف', 'سداد', 'spend', 'advance', 'advances'] },
        { tab: 'revenues', ar: 'الإيراد اليومي وتمويل المالك', en: 'Daily Revenue & Owner Financing', kw: ['إيراد', 'ايراد', 'تذاكر', 'إيجار', 'تمويل', 'مالك', 'revenue', 'owner', 'financing'] },
        { tab: 'settlement', ar: 'تصفية العهدة', en: 'Custody Settlement', kw: ['تصفية', 'طباعة', 'كشف', 'عهدة', 'settlement', 'print', 'custody'] },
      ];
      for (const sub of custodySubTabs) {
        items.push({
          id: `route:custody:${sub.tab}`,
          category: 'route',
          title: tx(`العهد ← ${sub.ar}`, `Custody → ${sub.en}`),
          subtitle: `/custody/${sub.tab}`,
          keywords: [...sub.kw, sub.ar, sub.en, 'custody', 'nexcustody'],
          onSelect: () => navigate({ route: 'custody', tab: sub.tab }),
        });
      }
    }

    if (isRouteEnabledForBootstrap(bootstrap, 'settings')) {
      const isOwner = user.role_code === 'owner';
      const isManager = user.role_code === 'manager';
      const settingsSubTabs: Array<{ tab: string; ar: string; en: string; kw: string[]; visible: boolean }> = [
        { tab: 'printing', ar: 'الطباعة والقوالب', en: 'Print Templates', kw: ['طباعة', 'طابعة', 'قوالب', 'إيصال', 'print', 'printer', 'printing', 'templates', 'receipt'], visible: isOwner || isManager },
        { tab: 'branches', ar: 'الفروع والمخازن', en: 'Branches & Warehouses', kw: ['فرع', 'فروع', 'مخازن', 'حد اليوم', 'نهاية اليوم', 'cutoff', 'branch', 'branches', 'warehouses'], visible: isOwner || isManager },
        { tab: 'staff', ar: 'الفريق والصلاحيات', en: 'Team & Permissions', kw: ['موظفين', 'فريق', 'مستخدمين', 'صلاحيات', 'pin', 'staff', 'users', 'team', 'permissions'], visible: isOwner },
        { tab: 'plugins', ar: 'إدارة الإضافات', en: 'Manage Plugins', kw: ['إضافة', 'إضافات', 'اضافات', 'تطبيقات', 'plugin', 'plugins', 'modules'], visible: isOwner },
        { tab: 'backups', ar: 'النسخ الاحتياطي والبيانات', en: 'Backups & Data', kw: ['نسخ', 'نسخة', 'احتياطي', 'تصفير', 'استعادة', 'backup', 'backups', 'restore', 'reset'], visible: isOwner },
        { tab: 'import', ar: 'استيراد البيانات (Excel)', en: 'Data Import (Excel)', kw: ['استيراد', 'اكسل', 'اكسيل', 'شيت', 'excel', 'xlsx', 'import'], visible: isOwner },
        { tab: 'audit', ar: 'سجل الرقابة والتدقيق', en: 'Audit Log', kw: ['رقابة', 'تدقيق', 'سجل', 'audit', 'log', 'logs'], visible: canBackOffice },
      ];
      for (const sub of settingsSubTabs) {
        if (!sub.visible) continue;
        items.push({
          id: `route:settings:${sub.tab}`,
          category: 'route',
          title: tx(`الإعدادات ← ${sub.ar}`, `Settings → ${sub.en}`),
          subtitle: `/settings/${sub.tab}`,
          keywords: [...sub.kw, sub.ar, sub.en, 'settings', 'إعدادات'],
          onSelect: () => navigate({ route: 'settings', tab: sub.tab }),
        });
      }
    }

    if (canCustomers) {
      items.push({
        id: 'action:new_customer',
        category: 'action',
        title: tx('عميل جديد', 'New Customer'),
        subtitle: tx('إضافة عميل في NexCRM', 'Create customer in NexCRM'),
        keywords: ['عميل', 'ولاء', 'customer', 'crm'],
        onSelect: () => navigate('customers', { quickAction: 'new_customer' }),
      });
    }

    items.push({
      id: 'action:toggle_lang',
      category: 'action',
      title: tx('تبديل اللغة إلى English', 'Switch Language to العربية'),
      subtitle: tx('تغيير لغة الواجهة فقط بدون قلب التخطيط', 'Switch UI language keeping fixed layout'),
      keywords: ['لغة', 'انجليزي', 'عربي', 'language', 'english', 'arabic'],
      onSelect: () => setLang(lang === 'ar' ? 'en' : 'ar'),
    });

    items.push({
      id: 'action:toggle_theme',
      category: 'action',
      title: tx('تبديل المظهر', 'Toggle Theme'),
      subtitle:
        effectiveTheme === 'dark' ? tx('الوضع الفاتح', 'Light Mode') : tx('الوضع الداكن', 'Dark Mode'),
      keywords: ['داكن', 'ليلي', 'فاتح', 'theme', 'dark', 'light'],
      onSelect: () => handleChangeTheme(effectiveTheme === 'dark' ? 'light' : 'dark'),
    });

    items.push({
      id: 'action:toggle_density',
      category: 'action',
      title: tx('تبديل الكثافة', 'Toggle Density'),
      subtitle:
        effectiveDensity === 'cozy' ? tx('مضغوط', 'Compact') : tx('مريح', 'Cozy'),
      keywords: ['كثافة', 'لمسي', 'density', 'cozy', 'compact'],
      onSelect: () => handleChangeDensity(effectiveDensity === 'cozy' ? 'compact' : 'cozy'),
    });

    if (canStock) {
      for (const item of bootstrap.stock_matrix.items.slice(0, 80)) {
        items.push({
          id: `item:${item.item_id}`,
          category: 'item',
          title: item.name,
          subtitle: `${item.sku}${item.barcode ? ` · ${item.barcode}` : ''} · ${formatEgp(item.sale_price_piasters, lang)}`,
          keywords: [item.sku, item.barcode ?? '', item.name],
          badge: `${item.total_on_hand_base_units}`,
          onSelect: () => navigate('catalog'),
        });
      }
    }

    if (canCustomers) {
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

    if (canOrders) {
      for (const ord of awesomeOrders.slice(0, 30)) {
        items.push({
          id: `order:${ord.id}`,
          category: 'order',
          title: ord.order_number,
          subtitle: `${ord.customer_name ?? tx('عميل عابر', 'Walk-in')} · ${formatEgp(ord.total_piasters, lang)}`,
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
    lang,
    setLang,
    tx,
  ]);

  if (loadingInit) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-canvas)] text-sm font-semibold text-[var(--ink-secondary)]">
        {tx('جاري التشغيل...', 'Loading...')}
      </div>
    );
  }

  if (!user) {
    if (!loginInfo) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[var(--surface-canvas)] p-6 text-center">
          <p className="text-sm font-bold text-[var(--tone-danger-ink)]">
            {bootError ?? tx('تعذّر الاتصال بالخادم', 'Server connection failed')}
          </p>
          <button
            type="button"
            onClick={() => void initializeSession()}
            className="min-h-[var(--control-height)] rounded-[var(--radius-control)] bg-[var(--ink-primary)] px-4 py-2 text-xs font-bold text-[var(--ink-on-accent)]"
          >
            {tx('إعادة المحاولة', 'Retry')}
          </button>
        </div>
      );
    }

    return (
      <>
        <LoginScreen
          loginInfo={loginInfo}
          onLoginSuccess={(loggedInUser) => {
            updateScreenLocked(false);
            writeSavedBranchId(null);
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
            {tx('جاري التحميل...', 'Loading...')}
          </p>
        ) : (
          <>
            <p className="text-sm font-bold text-[var(--tone-danger-ink)]">
              {bootError ?? tx('تعذّر تحميل البيانات', 'Failed to load data')}
            </p>
            <button
              type="button"
              onClick={() => void refreshBootstrap()}
              className="min-h-[var(--control-height)] rounded-[var(--radius-control)] bg-[var(--ink-primary)] px-4 py-2 text-xs font-bold text-[var(--ink-on-accent)]"
            >
              {tx('إعادة المحاولة', 'Retry')}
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
        onLockScreen={handleLockScreen}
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

          {(() => {
            if (route === 'launcher' || route === 'plugins' || route === 'settings') {
              return null;
            }
            if (!isRouteEnabledForBootstrap(bootstrap, route, parsedRoute.recordId)) {
              return null;
            }
            const resolved = clientPluginRegistry.resolveRouteComponent(route);
            if (!resolved) {
              return null;
            }
            const LazyPluginPage = resolved.component;
            const sharedProps: Record<string, unknown> = {
              bootstrap,
              user,
              onNavigate: (target: NavRoute | ParsedAppRoute) => navigate(target),
              onRefresh: () => refreshBootstrap(),
              notify,
            };
            if (route === 'plugin') {
              sharedProps['pluginId'] = parsedRoute.recordId ?? '';
            }
            if (route === 'dashboard') {
              sharedProps['onResetComplete'] = handleResetComplete;
            }
            if (route === 'orders' || route === 'stock' || route === 'purchases' || route === 'customers') {
              sharedProps['selectedRecordId'] = parsedRoute.recordId;
              sharedProps['onSelectRecord'] = (id?: string, label?: string) =>
                navigate(id ? { route, recordId: id } : { route }, { recordLabel: label });
            }
            if (route === 'purchases') {
              sharedProps['quickAction'] =
                quickAction?.kind === 'new_purchase' ? quickAction.nonce : undefined;
            }
            if (route === 'customers') {
              sharedProps['quickAction'] =
                quickAction?.kind === 'new_customer' ? quickAction.nonce : undefined;
            }
            if (
              route === 'accounting' ||
              route === 'custody' ||
              route === 'pilot' ||
              route === 'reports'
            ) {
              sharedProps['activeTab'] = parsedRoute.tab;
              sharedProps['onTabChange'] = (tab: string) => navigate({ route, tab });
            }

            return (
              <Suspense
                fallback={
                  <div className="flex min-h-[240px] items-center justify-center text-xs font-semibold text-[var(--ink-muted)]">
                    {tx('جاري التحميل...', 'Loading...')}
                  </div>
                }
              >
                <LazyPluginPage {...sharedProps} />
              </Suspense>
            );
          })()}
        </PluginErrorBoundary>
      </AppLayout>

      <AwesomeBar
        open={awesomeOpen}
        onClose={() => setAwesomeOpen(false)}
        items={awesomeBarItems}
        lang={lang}
        onSelect={() => {
          // Item-level onSelect executes the target action cleanly.
        }}
      />

      <AutoLockModal
        open={screenLocked}
        user={user}
        branchId={activeBranchId}
        onUnlocked={(unlockedUser) => {
          const sameUser = user !== null && unlockedUser.id === user.id;
          const canSwitchBranches =
            unlockedUser.role_code === 'owner' || unlockedUser.role_code === 'accountant';
          const targetBranch =
            sameUser && canSwitchBranches
              ? activeBranchIdRef.current
              : (unlockedUser.branch_id ?? activeBranchIdRef.current);
          if (!sameUser) {
            writeSavedBranchId(canSwitchBranches ? targetBranch : null);
          }
          setUser(unlockedUser);
          updateScreenLocked(false);
          void refreshBootstrap(targetBranch);
        }}
        onLogout={() => {
          updateScreenLocked(false);
          void handleLogout();
        }}
      />

      <ChangeDefaultPinModal
        open={
          !screenLocked &&
          bootstrap.data_mode !== 'demo' &&
          user.must_change_default_pin === true
        }
        user={user}
        onPinChanged={() => {
          setUser((prev) => (prev ? { ...prev, must_change_default_pin: false } : prev));
          notify('success', tx('تم تغيير الرمز بنجاح', 'PIN changed successfully'));
          void refreshBootstrap(activeBranchId);
        }}
        onLogout={() => {
          void handleLogout();
        }}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </>
  );
}
