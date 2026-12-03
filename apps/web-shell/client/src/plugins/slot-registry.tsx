import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Cloud,
  CloudOff,
  RefreshCw,
  Search,
  UserCheck,
} from 'lucide-react';
import { Badge, Button, Card, PluginErrorBoundary } from '../components/UiPrimitives';
import { apiGet, fetchSyncStatusApi, triggerSyncNowApi } from '../lib/api';
import { formatDateTime, formatNumber, translateError } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type {
  AuthUser,
  BootstrapData,
  CloudSyncStatusDto,
  CustomerDirectoryRecord,
  NavRoute,
  PluginUiSlotKind,
} from '../lib/types';
import { isBootstrapPluginEnabled } from '../lib/uxHelpers';

export interface PosQuickCustomerSelection {
  id: string;
  name: string;
  phone: string;
  isVip: boolean;
  points: number;
}

export interface SlotWidgetContext {
  bootstrap: BootstrapData;
  user: AuthUser;
  onNavigate: (target: NavRoute | { route: NavRoute; tab?: string }) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onSelectCustomer?: (customer: PosQuickCustomerSelection) => void;
}

export interface SlotWidgetRegistration {
  slotId: string;
  aliases?: readonly string[];
  pluginId: string;
  kind: PluginUiSlotKind;
  order: number;
  render: (context: SlotWidgetContext) => JSX.Element | null;
}

function LowStockDashboardSlotWidget(props: { context: SlotWidgetContext }): JSX.Element {
  const { tx } = useI18n();
  const { bootstrap, onNavigate } = props.context;
  const lowItems = bootstrap.stock_matrix.items.filter((item) => item.is_low_stock);
  const lowCount = Math.max(lowItems.length, bootstrap.stock_matrix.low_stock_item_count);

  return (
    <Card
      data-slot-id="nexstock.lowstock.widget"
      className="flex flex-col justify-between gap-3 border-[var(--outline-subtle)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div
            className={`flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] border ${
              lowCount > 0
                ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]'
                : 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]'
            }`}
          >
            <AlertTriangle className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          </div>
          <div>
            <div className="text-xs font-bold text-[var(--ink-primary)]">
              {tx('تنبيهات نواقص المخزون', 'Low Stock Alerts')}
            </div>
            <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
              {lowCount > 0
                ? tx(`${formatNumber(lowCount)} صنف عند حد الطلب`, `${formatNumber(lowCount)} items below reorder`)
                : tx('الأرصدة مستقرة', 'Stock levels healthy')}
            </div>
          </div>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => onNavigate('stock')}
          icon={<ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />}
        >
          {tx('عرض المخزون', 'View Stock')}
        </Button>
      </div>

      {lowItems.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {lowItems.slice(0, 4).map((item) => (
            <button
              key={item.item_id}
              type="button"
              onClick={() => onNavigate('stock')}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--tone-warning-ink)] transition-opacity hover:opacity-85"
            >
              <span>{item.name}</span>
              <span className="tabular-nums">({formatNumber(item.total_on_hand_base_units)})</span>
            </button>
          ))}
        </div>
      ) : null}
    </Card>
  );
}

function PosQuickCustomerSlotWidget(props: { context: SlotWidgetContext }): JSX.Element {
  const { lang, tx } = useI18n();
  const [open, setOpen] = useState<boolean>(false);
  const [query, setQuery] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [matches, setMatches] = useState<CustomerDirectoryRecord[]>([]);

  const handleLookup = async (): Promise<void> => {
    const trimmed = query.trim();
    if (!trimmed) {
      setMatches([]);
      return;
    }
    setBusy(true);
    try {
      const res = await apiGet<{ ok: boolean; customers: CustomerDirectoryRecord[] }>(
        `/api/customers?q=${encodeURIComponent(trimmed)}`,
      );
      setMatches(res.customers ?? []);
    } catch (err: unknown) {
      props.context.notify(
        'error',
        translateError(err instanceof Error ? err.message : String(err), lang),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-slot-id="nexcrm.pos.quick_customer"
      className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-primary)] hover:opacity-80"
        >
          <UserCheck className="h-3.5 w-3.5 text-[var(--tone-info-ink)]" strokeWidth={1.5} aria-hidden="true" />
          <span>{tx('عميل VIP', 'Quick Customer')}</span>
        </button>

        <div className="flex items-center gap-1.5">
          {open ? (
            <>
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleLookup();
                  }
                }}
                placeholder={tx('الاسم أو آخر 4 أرقام', 'Name or last 4')}
                className="h-7 w-40 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2 text-xs text-[var(--ink-primary)] outline-none tabular-nums"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={busy}
                onClick={() => void handleLookup()}
                icon={<Search className="h-3 w-3" strokeWidth={1.5} aria-hidden="true" />}
              >
                {tx('بحث', 'Find')}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setOpen(true)}
            >
              {tx('بحث عميل', 'Lookup')}
            </Button>
          )}
        </div>
      </div>

      {open && matches.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[var(--outline-subtle)] pt-2">
          {matches.slice(0, 5).map((cust) => (
            <button
              key={cust.id}
              type="button"
              onClick={() => {
                if (props.context.onSelectCustomer) {
                  props.context.onSelectCustomer({
                    id: cust.id,
                    name: cust.name,
                    phone: cust.phone_display,
                    isVip: cust.is_vip,
                    points: cust.loyalty_points,
                  });
                } else {
                  props.context.onNavigate('customers');
                }
                setOpen(false);
                setMatches([]);
                setQuery('');
              }}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
            >
              <span>{cust.name}</span>
              {cust.is_vip ? <Badge tone="warning">VIP</Badge> : null}
              <span className="text-[var(--ink-muted)] tabular-nums">{cust.phone_last4}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CloudSyncStatusSlotWidget(props: { context: SlotWidgetContext }): JSX.Element {
  const { lang, tx } = useI18n();
  const branchId = props.context.bootstrap.active_branch_id;
  const activeDeviceId =
    props.context.bootstrap.devices.find((d) => d.branch_id === branchId)?.id ??
    props.context.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const [status, setStatus] = useState<CloudSyncStatusDto | null>(
    props.context.bootstrap.cloud_sync_status ?? props.context.bootstrap.sync_status ?? null,
  );
  const [busy, setBusy] = useState<boolean>(false);

  const loadStatus = useCallback(async (): Promise<void> => {
    try {
      const next = await fetchSyncStatusApi(branchId, activeDeviceId);
      setStatus(next);
    } catch {
      // Non-fatal read-only slot refresh
    }
  }, [branchId, activeDeviceId]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleSyncNow = async (): Promise<void> => {
    setBusy(true);
    try {
      const next = await triggerSyncNowApi(branchId, activeDeviceId);
      setStatus(next);
      props.context.notify(
        'success',
        next.configured
          ? tx('تم تحديث حالة المزامنة السحابية', 'Cloud sync triggered')
          : tx('النظام يعمل في الوضع المحلي فقط', 'Running in offline-only mode'),
      );
    } catch (err: unknown) {
      props.context.notify(
        'error',
        translateError(err instanceof Error ? err.message : String(err), lang),
      );
    } finally {
      setBusy(false);
    }
  };

  const mode = status?.mode ?? 'offline_only';
  const isConnected =
    (mode === 'supabase_configured' || mode === 'supabase_http') && Boolean(status?.configured);
  const isInvalid = mode === 'invalid_partial_config';
  const counts = status?.outbox_counts ?? status?.counts;
  const hostLabel = status?.supabase_url_host ?? status?.host;

  return (
    <Card data-slot-id="nexpulse.cloud_sync.status" className="space-y-3 p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)]">
            {isConnected ? (
              <Cloud className="h-4 w-4 text-[var(--tone-success-ink)]" strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <CloudOff className="h-4 w-4 text-[var(--ink-muted)]" strokeWidth={1.5} aria-hidden="true" />
            )}
          </div>
          <div>
            <div className="text-sm font-bold text-[var(--ink-primary)]">
              {tx('المزامنة السحابية', 'Cloud Sync')}
            </div>
            <div className="text-[11px] text-[var(--ink-muted)]" dir="ltr">
              {hostLabel ?? tx('محلي بالكامل', 'Local only')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Badge tone={isConnected ? 'success' : isInvalid ? 'danger' : 'neutral'}>
            {isConnected
              ? tx('متصل', 'Connected')
              : isInvalid
                ? tx('إعداد ناقص', 'Incomplete Config')
                : tx('أوفلاين', 'Offline Only')}
          </Badge>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={busy}
            onClick={() => void handleSyncNow()}
            icon={<RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} strokeWidth={1.5} aria-hidden="true" />}
          >
            {tx('مزامنة الآن', 'Sync Now')}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-2.5 tabular-nums">
        <div>
          <div className="text-[10px] text-[var(--ink-muted)]">{tx('قيد الانتظار', 'Pending')}</div>
          <div className="font-bold text-[var(--ink-primary)]">
            {formatNumber(counts?.pending ?? 0)}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-[var(--ink-muted)]">{tx('مكتمل', 'Synced')}</div>
          <div className="font-bold text-[var(--tone-success-ink)]">
            {formatNumber(counts?.synced ?? 0)}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-[var(--ink-muted)]">{tx('فاشل', 'Failed')}</div>
          <div className="font-bold text-[var(--tone-danger-ink)]">
            {formatNumber(counts?.failed ?? 0)}
          </div>
        </div>
      </div>

      <div className="text-[11px] text-[var(--ink-muted)] tabular-nums">
        {tx('آخر مزامنة:', 'Last synced:')}{' '}
        {status?.last_synced_at ? formatDateTime(status.last_synced_at) : tx('لا يوجد بعد', 'Never')}
      </div>
    </Card>
  );
}

export class ClientSlotRegistry {
  private readonly registrations = new Map<string, SlotWidgetRegistration>();

  public register(reg: SlotWidgetRegistration): void {
    this.registrations.set(reg.slotId, reg);
  }

  public listAll(): SlotWidgetRegistration[] {
    return Array.from(this.registrations.values()).sort((a, b) => a.order - b.order);
  }

  public resolveActiveSlots(
    kind: PluginUiSlotKind,
    bootstrap: Pick<BootstrapData, 'plugins' | 'catalog' | 'ui_slots'>,
  ): SlotWidgetRegistration[] {
    const activeSlotIds = new Set(
      (bootstrap.ui_slots ?? [])
        .filter((s) => !s.kind || s.kind === kind)
        .map((s) => s.slot_id),
    );

    const matched: SlotWidgetRegistration[] = [];
    for (const reg of this.listAll()) {
      if (reg.kind !== kind) continue;
      if (!isBootstrapPluginEnabled(bootstrap, reg.pluginId)) continue;
      const matchesPrimary = activeSlotIds.has(reg.slotId);
      const matchesAlias = reg.aliases?.some((alias) => activeSlotIds.has(alias)) ?? false;
      if (matchesPrimary || matchesAlias) {
        matched.push(reg);
      }
    }
    return matched;
  }
}

export const clientSlotRegistry = new ClientSlotRegistry();

clientSlotRegistry.register({
  slotId: 'nexstock.lowstock.widget',
  pluginId: 'nexcore.plugin.nexstock',
  kind: 'dashboard_widget',
  order: 20,
  render: (context) => <LowStockDashboardSlotWidget context={context} />,
});

clientSlotRegistry.register({
  slotId: 'nexcrm.pos.quick_customer',
  aliases: ['nexcrm.pos.lookup'],
  pluginId: 'nexcore.plugin.nexcrm',
  kind: 'pos_toolbar',
  order: 10,
  render: (context) => <PosQuickCustomerSlotWidget context={context} />,
});

clientSlotRegistry.register({
  slotId: 'nexpulse.cloud_sync.status',
  pluginId: 'nexcore.plugin.nexpulse',
  kind: 'settings_panel',
  order: 10,
  render: (context) => <CloudSyncStatusSlotWidget context={context} />,
});

export function PluginSlotHost(props: {
  slotKind: PluginUiSlotKind;
  context: SlotWidgetContext;
  className?: string;
}): JSX.Element | null {
  const slots = clientSlotRegistry.resolveActiveSlots(props.slotKind, props.context.bootstrap);
  if (slots.length === 0) {
    return null;
  }

  return (
    <div className={props.className ?? 'space-y-3'} data-plugin-slot-kind={props.slotKind}>
      {slots.map((slot) => (
        <PluginErrorBoundary
          key={slot.slotId}
          slotName={`slot:${slot.slotId}`}
          resetKey={`${props.context.bootstrap.active_branch_id}:${slot.slotId}`}
        >
          {slot.render(props.context)}
        </PluginErrorBoundary>
      ))}
    </div>
  );
}
