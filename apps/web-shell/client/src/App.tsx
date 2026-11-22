import { useCallback, useEffect, useState } from 'react';
import { AppLayout } from './components/Layout';
import { PluginErrorBoundary } from './components/PluginErrorBoundary';
import { ToastStack, type ToastMessage } from './components/UiPrimitives';
import {
  fetchBootstrap,
  fetchCurrentSessionUser,
  fetchPublicLoginInfo,
  logoutSession,
  setUnauthorizedHandler,
} from './lib/api';
import { translateErrorAr } from './lib/format';
import type { AuthUser, BootstrapData, NavRoute, PublicLoginInfo } from './lib/types';
import { AccountingPage } from './pages/AccountingPage';
import { CatalogPage } from './pages/CatalogPage';
import { CustomersPage } from './pages/CustomersPage';
import { DashboardPage } from './pages/DashboardPage';
import { KdsPage } from './pages/KdsPage';
import { LoginScreen } from './pages/LoginScreen';
import { OrdersPage } from './pages/OrdersPage';
import { PosPage } from './pages/PosPage';
import { PurchasesPage } from './pages/PurchasesPage';
import { SettingsPage } from './pages/SettingsPage';
import { ShiftsPage } from './pages/ShiftsPage';
import { StockPage } from './pages/StockPage';

export function App(): JSX.Element {
  const [loginInfo, setLoginInfo] = useState<PublicLoginInfo | null>(null);
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);
  const [activeBranchId, setActiveBranchId] = useState<string>('branch_br1');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [route, setRoute] = useState<NavRoute>('dashboard');
  const [loadingInit, setLoadingInit] = useState<boolean>(true);
  const [loadingBoot, setLoadingBoot] = useState<boolean>(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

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
        setRoute(currentUser.role_code === 'cashier' ? 'pos' : 'dashboard');
        await refreshBootstrap(currentUser.branch_id ?? info?.active_branch_id ?? 'branch_br1');
      } else {
        setUser(null);
        setBootstrap(null);
      }
    } finally {
      setLoadingInit(false);
    }
  }, [refreshBootstrap, refreshLoginInfo]);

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
    setRoute('dashboard');
    await refreshLoginInfo();
  };

  const handleResetComplete = (_nextBootstrap: BootstrapData | null, message: string): void => {
    setUser(null);
    setBootstrap(null);
    setRoute('dashboard');
    void refreshLoginInfo();
    notify('success', message);
  };

  if (loadingInit) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm font-semibold text-slate-500">
        جاري تشغيل منظومة NexCore ERP...
      </div>
    );
  }

  if (!user) {
    if (!loginInfo) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 p-6 text-center">
          <p className="text-sm font-bold text-rose-700">{bootError ?? 'تعذّر الاتصال بالخادم'}</p>
          <button
            type="button"
            onClick={() => void initializeSession()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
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
            setRoute(loggedInUser.role_code === 'cashier' ? 'pos' : 'dashboard');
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
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 p-6 text-center">
        {loadingBoot ? (
          <p className="text-sm font-semibold text-slate-500">جاري تحميل بيانات المنظومة...</p>
        ) : (
          <>
            <p className="text-sm font-bold text-rose-700">
              {bootError ?? 'تعذّر تحميل بيانات المنظومة'}
            </p>
            <button
              type="button"
              onClick={() => void refreshBootstrap()}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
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
        route={route}
        onNavigate={setRoute}
        onBranchChange={handleBranchChange}
        onLogout={() => {
          void handleLogout();
        }}
      >
        <PluginErrorBoundary
          slotName={route}
          resetKey={route}
          onReset={() => {
            void refreshBootstrap();
          }}
        >
          {route === 'dashboard' ? (
            <DashboardPage
              bootstrap={bootstrap}
              user={user}
              onNavigate={setRoute}
              onRefresh={() => refreshBootstrap()}
              onResetComplete={handleResetComplete}
              notify={notify}
            />
          ) : null}

          {route === 'pos' ? (
            <PosPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              onNavigate={setRoute}
              notify={notify}
            />
          ) : null}

          {route === 'orders' ? (
            <OrdersPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              onNavigate={setRoute}
              notify={notify}
            />
          ) : null}

          {route === 'shifts' ? (
            <ShiftsPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'kds' ? (
            <KdsPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'catalog' ? (
            <CatalogPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'stock' ? (
            <StockPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              onNavigate={setRoute}
              notify={notify}
            />
          ) : null}

          {route === 'purchases' ? (
            <PurchasesPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'customers' ? (
            <CustomersPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'accounting' ? (
            <AccountingPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              notify={notify}
            />
          ) : null}

          {route === 'settings' ? (
            <SettingsPage
              bootstrap={bootstrap}
              user={user}
              onRefresh={() => refreshBootstrap()}
              onResetComplete={handleResetComplete}
              notify={notify}
            />
          ) : null}
        </PluginErrorBoundary>
      </AppLayout>

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </>
  );
}
