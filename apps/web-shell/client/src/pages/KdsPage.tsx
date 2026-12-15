import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  ChefHat,
  Flame,
  Merge,
  Plus,
  RefreshCw,
  Split,
  UtensilsCrossed,
} from 'lucide-react';
import { Badge, Button, Card, EmptyState, PageHeader } from '../components/UiPrimitives';
import {
  apiPost,
  callKernelAction,
  fetchDiningTablesApi,
  upsertDiningTableApi,
} from '../lib/api';
import { KDS_STATUS_AR, ORDER_TYPE_AR, formatEgp, translateErrorAr } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData, KdsTicketView } from '../lib/types';

export function KdsPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  onNavigate?: (target: 'pos' | `/${string}`) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { t, tx } = useI18n();
  const [kdsTab, setKdsTab] = useState<'tickets' | 'floor'>('tickets');
  const [stationFilter, setStationFilter] = useState<'all' | 'bar' | 'kitchen'>('all');
  const [tickets, setTickets] = useState<KdsTicketView[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  // Phase 10: Dining Floor Plan & Split/Merge
  const [floorTables, setFloorTables] = useState<
    Awaited<ReturnType<typeof fetchDiningTablesApi>>['tables']
  >([]);
  const [floorLoading, setFloorLoading] = useState<boolean>(false);
  const [newTableCode, setNewTableCode] = useState<string>('');
  const [newTableSection, setNewTableSection] = useState<string>('الصالة الرئيسية');
  const [newTableCapacity, setNewTableCapacity] = useState<string>('4');
  const [tableBusy, setTableBusy] = useState<boolean>(false);

  const [sourceTableId, setSourceTableId] = useState<string>('');
  const [targetTableId, setTargetTableId] = useState<string>('');
  const [splitWays, setSplitWays] = useState<string>('2');
  const [opsBusy, setOpsBusy] = useState<boolean>(false);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';
  const kitchenEnabled =
    props.bootstrap.plugins.find((p) => p.manifest.id === 'nexcore.plugin.nexkitchen')
      ?.is_enabled ?? false;

  const loadTickets = async (silent = false): Promise<void> => {
    if (!kitchenEnabled) return;
    if (!silent) setLoading(true);
    try {
      const res = await callKernelAction<{ tickets: KdsTicketView[] }>({
        action: 'kds.ticket.list',
        payload: {
          branch_id: activeBranchId,
          station: stationFilter === 'all' ? undefined : stationFilter,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setTickets(res.tickets);
    } catch (err: unknown) {
      if (!silent) {
        props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void loadTickets();
    if (!kitchenEnabled) return undefined;
    const timer = window.setInterval(() => {
      void loadTickets(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeBranchId, stationFilter, kitchenEnabled]);

  const loadFloorTables = async (): Promise<void> => {
    if (!kitchenEnabled) return;
    setFloorLoading(true);
    try {
      const res = await fetchDiningTablesApi(activeBranchId);
      setFloorTables(res.tables);
      const firstOcc = res.tables.find((tbl) => tbl.status === 'occupied' && tbl.current_order_id);
      if (!sourceTableId && firstOcc) setSourceTableId(firstOcc.id);
      const firstOther = res.tables.find((tbl) => tbl.id !== firstOcc?.id);
      if (!targetTableId && firstOther) setTargetTableId(firstOther.id);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setFloorLoading(false);
    }
  };

  useEffect(() => {
    if (kitchenEnabled) {
      void loadFloorTables();
    }
  }, [activeBranchId, kitchenEnabled]);

  const handleSaveTable = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!newTableCode.trim()) return;
    setTableBusy(true);
    try {
      await upsertDiningTableApi({
        branch_id: activeBranchId,
        table_code: newTableCode.trim(),
        section_name: newTableSection.trim() || 'الصالة الرئيسية',
        capacity: Math.max(1, Number.parseInt(newTableCapacity, 10) || 4),
      });
      setNewTableCode('');
      props.notify('success', tx('تم حفظ بيانات الطاولة.', 'Dining table saved.'));
      await Promise.all([loadFloorTables(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setTableBusy(false);
    }
  };

  const handleTransferOrMerge = async (mode: 'transfer' | 'merge'): Promise<void> => {
    const src = floorTables.find((tbl) => tbl.id === sourceTableId);
    if (!src?.current_order_id || !targetTableId || src.id === targetTableId) {
      props.notify('error', tx('اختر طاولة مشغولة ووجهة مختلفة.', 'Select an occupied source table and another target.'));
      return;
    }
    setOpsBusy(true);
    try {
      if (mode === 'transfer') {
        await callKernelAction({
          action: 'pos.order.transferTable',
          payload: { order_id: src.current_order_id, target_table_id: targetTableId },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        props.notify('success', tx('تم نقل الطلب للطاولة بنجاح.', 'Order transferred to target table.'));
      } else {
        await callKernelAction({
          action: 'pos.order.mergeTables',
          payload: { source_table_id: src.id, target_table_id: targetTableId },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        props.notify('success', tx('تم دمج الطاولتين بنجاح.', 'Tables merged.'));
      }
      await Promise.all([loadFloorTables(), loadTickets(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setOpsBusy(false);
    }
  };

  const handleSplitCheckEqual = async (): Promise<void> => {
    const src = floorTables.find((tbl) => tbl.id === sourceTableId);
    const total = src?.order_total_piasters ?? 0;
    const count = Math.min(6, Math.max(2, Number.parseInt(splitWays, 10) || 2));
    if (!src?.current_order_id || total < count) {
      props.notify('error', tx('اختر طاولة مشغولة ذات طلب مفتوح.', 'Select an occupied table with an open check.'));
      return;
    }
    const base = Math.floor(total / count);
    const allocations = Array.from({ length: count }, (_, idx) => ({
      amount_piasters: idx === count - 1 ? total - base * (count - 1) : base,
    }));
    setOpsBusy(true);
    try {
      await callKernelAction({
        action: 'pos.order.splitCheck',
        payload: {
          order_id: src.current_order_id,
          split_kind: 'equal',
          allocations,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم تقسيم الفاتورة بنجاح.', 'Check split cleanly.'));
      await Promise.all([loadFloorTables(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setOpsBusy(false);
    }
  };

  const handleEnableHybrid = async (): Promise<void> => {
    try {
      await apiPost('/api/plugins/preset', {
        branch_id: activeBranchId,
        preset: 'hybrid',
        actor_id: props.user.id,
        device_id: activeDeviceId,
      });
      props.notify('success', 'تم تفعيل شاشة المطبخ والطاولات (الوضع المختلط) بنجاح.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  const advanceTicketItem = async (
    ticketItemId: string,
    nextStatus: 'firing' | 'ready' | 'served',
  ): Promise<void> => {
    try {
      await callKernelAction({
        action: 'kds.ticket.updateItemStatus',
        payload: { ticket_item_id: ticketItemId, status: nextStatus },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', 'تم تحديث حالة التذكرة بشاشة المطبخ.');
      await loadTickets();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  if (!kitchenEnabled) {
    return (
      <EmptyState
        icon={<ChefHat className="h-6 w-6" />}
        title={tx('شاشة المطبخ غير مفعّلة', 'Kitchen Display Disabled')}
        description={tx(
          'فعّل إضافة المطبخ والبار لمتابعة طلبات التحضير والطاولات.',
          'Enable Kitchen & Bar to track prep tickets and dining tables.',
        )}
        action={
          <Button type="button" variant="primary" onClick={() => void handleEnableHybrid()}>
            {tx('تفعيل المطبخ', 'Enable Kitchen')}
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('kdsTitle')}
        subtitle={tx('تذاكر التحضير وخريطة الصالة والطاولات', 'Prep tickets and dining tables')}
        actions={
          <div className="flex flex-wrap items-center gap-[var(--touch-gap)]">
            {(
              [
                { id: 'all', label: t('all') },
                { id: 'bar', label: tx('البار', 'Bar') },
                { id: 'kitchen', label: tx('المطبخ', 'Kitchen') },
              ] as const
            ).map((s) => (
              <Button
                key={s.id}
                type="button"
                variant={stationFilter === s.id ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setStationFilter(s.id)}
              >
                {s.label}
              </Button>
            ))}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                void loadTickets();
                void loadFloorTables();
              }}
              icon={
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading || floorLoading ? 'animate-spin' : ''}`}
                />
              }
            >
              {tx('تحديث', 'Refresh')}
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap gap-2 border-b border-[var(--outline-subtle)] pb-3">
        <Button
          type="button"
          variant={kdsTab === 'tickets' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setKdsTab('tickets')}
          icon={<ChefHat className="h-4 w-4" aria-hidden="true" />}
        >
          {tx('تذاكر التحضير', 'Prep Tickets')}
        </Button>
        <Button
          type="button"
          variant={kdsTab === 'floor' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setKdsTab('floor')}
          icon={<UtensilsCrossed className="h-4 w-4" aria-hidden="true" />}
        >
          {tx('خريطة الطاولات', 'Floor Plan')}
        </Button>
      </div>

      {kdsTab === 'floor' ? (
        <div className="space-y-6">
          {/* Interactive Floor Grid */}
          <Card className="p-[var(--card-pad)]">
            <div className="mb-3 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-[var(--ink-primary)]">
                <UtensilsCrossed className="h-4 w-4 text-[var(--ink-secondary)]" aria-hidden="true" />
                <span>{tx('حالة طاولات الفرع', 'Branch Dining Floor')}</span>
              </div>
              <Badge tone="info">
                {floorTables.length} {tx('طاولة', 'tables')}
              </Badge>
            </div>
            {floorTables.length === 0 ? (
              <p className="text-xs text-[var(--ink-muted)]">
                {tx('لا توجد طاولات مسجّلة لهذا الفرع.', 'No tables registered for this branch.')}
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-[var(--touch-gap)] sm:grid-cols-4 lg:grid-cols-6">
                {floorTables.map((tbl) => (
                  <button
                    key={tbl.id}
                    type="button"
                    onClick={() => {
                      if (tbl.status === 'occupied') {
                        setSourceTableId(tbl.id);
                      } else {
                        setTargetTableId(tbl.id);
                      }
                    }}
                    className={`rounded-[var(--radius-card)] border p-3 text-start text-xs transition ${
                      tbl.status === 'occupied'
                        ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]'
                        : 'border-[var(--outline-subtle)] bg-[var(--surface-subtle)] hover:border-[var(--ink-primary)]'
                    }`}
                  >
                    <div className="flex items-center justify-between font-bold text-[var(--ink-primary)]">
                      <span>{tbl.table_code}</span>
                      <Badge tone={tbl.status === 'occupied' ? 'warning' : 'success'}>
                        {tbl.status === 'occupied' ? tx('مشغولة', 'Occupied') : tx('متاحة', 'Available')}
                      </Badge>
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--ink-secondary)]">
                      {tbl.section_name} · {tbl.capacity} {tx('كراسي', 'seats')}
                    </div>
                    {tbl.order_number ? (
                      <div className="mt-1.5 space-y-1.5 border-t border-[var(--outline-subtle)] pt-1 text-[11px] font-bold">
                        <div className="flex items-center justify-between">
                          <span>{tbl.order_number}</span>
                          <span>{formatEgp(tbl.order_total_piasters ?? 0)}</span>
                        </div>
                        {props.onNavigate ? (
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              try {
                                window.sessionStorage.setItem('nexcore.pos.openTableId', tbl.id);
                              } catch {
                                // ignore storage errors
                              }
                              props.onNavigate?.('pos');
                            }}
                            onKeyDown={(ev) => {
                              if (ev.key === 'Enter' || ev.key === ' ') {
                                ev.preventDefault();
                                ev.stopPropagation();
                                try {
                                  window.sessionStorage.setItem('nexcore.pos.openTableId', tbl.id);
                                } catch {
                                  // ignore
                                }
                                props.onNavigate?.('pos');
                              }
                            }}
                            className="inline-flex w-full items-center justify-center rounded-[var(--radius-control)] bg-[var(--ink-primary)] px-2 py-1 text-[11px] font-bold text-[var(--ink-on-accent)] hover:opacity-90"
                          >
                            {tx('فتح بالكاشير', 'Open in POS')}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </Card>

          <div className="grid gap-6 xl:grid-cols-2">
            {/* Table Operations: Transfer / Merge / Split */}
            <Card className="space-y-4 p-5 text-xs">
              <div>
                <h4 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('نقل ودمج وتقسيم الطاولات', 'Table Transfer, Merge & Split')}
                </h4>
                <p className="text-[var(--ink-muted)]">
                  {tx('نقل الشيك، دمج طاولتين، أو تقسيم الحساب بالتساوي', 'Transfer open order, merge tables, or split checks evenly')}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('الطاولة المصدر (مشغولة)', 'Source Table (Occupied)')}
                  </label>
                  <select
                    value={sourceTableId}
                    onChange={(e) => setSourceTableId(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                  >
                    <option value="">{tx('اختر طاولة...', 'Select table...')}</option>
                    {floorTables
                      .filter((tbl) => tbl.status === 'occupied')
                      .map((tbl) => (
                        <option key={tbl.id} value={tbl.id}>
                          {tbl.table_code} ({tbl.order_number ?? 'طلب مفتوح'})
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('الطاولة الهدف', 'Target Table')}
                  </label>
                  <select
                    value={targetTableId}
                    onChange={(e) => setTargetTableId(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                  >
                    <option value="">{tx('اختر وجهة...', 'Select target...')}</option>
                    {floorTables.map((tbl) => (
                      <option key={tbl.id} value={tbl.id}>
                        {tbl.table_code} — {tbl.status === 'occupied' ? tx('مشغولة', 'Occupied') : tx('متاحة', 'Available')}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={opsBusy || !sourceTableId || !targetTableId}
                  onClick={() => void handleTransferOrMerge('transfer')}
                  icon={<ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  {tx('نقل الطاولة', 'Transfer Table')}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={opsBusy || !sourceTableId || !targetTableId}
                  onClick={() => void handleTransferOrMerge('merge')}
                  icon={<Merge className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  {tx('دمج الطاولات', 'Merge Tables')}
                </Button>
                <div className="flex items-center gap-1.5">
                  <select
                    value={splitWays}
                    onChange={(e) => setSplitWays(e.target.value)}
                    className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-bold"
                  >
                    <option value="2">2</option>
                    <option value="3">3</option>
                    <option value="4">4</option>
                  </select>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={opsBusy || !sourceTableId}
                    onClick={() => void handleSplitCheckEqual()}
                    icon={<Split className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('تقسيم الشيك', 'Split Check')}
                  </Button>
                </div>
              </div>
            </Card>

            {/* Add / Upsert Dining Table */}
            <Card className="space-y-4 p-5 text-xs">
              <div>
                <h4 className="text-sm font-bold text-[var(--ink-primary)]">
                  {tx('إضافة أو تحديث طاولة', 'Add or Update Table')}
                </h4>
                <p className="text-[var(--ink-muted)]">
                  {tx('تنظيم الأقسام والسعة بالصالة والتراس', 'Configure dining sections and seating capacity')}
                </p>
              </div>
              <form
                onSubmit={(e) => {
                  void handleSaveTable(e);
                }}
                className="grid gap-3 sm:grid-cols-3"
              >
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('رقم الطاولة', 'Table Code')}
                  </label>
                  <input
                    type="text"
                    value={newTableCode}
                    onChange={(e) => setNewTableCode(e.target.value)}
                    placeholder="T-12"
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-bold"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('القسم', 'Section')}
                  </label>
                  <input
                    type="text"
                    value={newTableSection}
                    onChange={(e) => setNewTableSection(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('الكراسي', 'Seats')}
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="40"
                    value={newTableCapacity}
                    onChange={(e) => setNewTableCapacity(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 tabular-nums"
                    required
                  />
                </div>
                <div className="flex justify-end sm:col-span-3">
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={tableBusy}
                    icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('حفظ الطاولة', 'Save Table')}
                  </Button>
                </div>
              </form>
            </Card>
          </div>
        </div>
      ) : (
        <>
          {/* Dining Tables Strip */}
          <Card className="p-[var(--card-pad)]">
        <div className="mb-3 flex items-center gap-2 text-xs font-bold text-[var(--ink-primary)]">
          <UtensilsCrossed className="h-4 w-4 text-[var(--ink-secondary)]" aria-hidden="true" />
          <span>{tx('طاولات الصالة والتراس', 'Dining Tables')}</span>
        </div>
        {props.bootstrap.tables.length === 0 ? (
          <p className="text-xs text-[var(--ink-muted)]">
            {tx('لا توجد طاولات مسجّلة لهذا الفرع.', 'No tables registered for this branch.')}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-[var(--touch-gap)] sm:grid-cols-4 lg:grid-cols-6">
            {props.bootstrap.tables.map((tbl) => (
              <div
                key={tbl.id}
                className={`rounded-[var(--radius-card)] border p-3 text-xs ${
                  tbl.status === 'occupied'
                    ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]'
                    : 'border-[var(--outline-subtle)] bg-[var(--surface-subtle)]'
                }`}
              >
                <div className="flex items-center justify-between font-bold text-[var(--ink-primary)]">
                  <span>{tbl.table_code}</span>
                  <Badge tone={tbl.status === 'occupied' ? 'warning' : 'success'}>
                    {tbl.status === 'occupied' ? tx('مشغولة', 'Occupied') : tx('متاحة', 'Available')}
                  </Badge>
                </div>
                <div className="mt-1 text-[11px] text-[var(--ink-secondary)]">
                  {tbl.section_name} · {tbl.capacity} {tx('كراسي', 'seats')}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Active KDS Tickets */}
      {tickets.length === 0 ? (
        <EmptyState
          icon={<ChefHat className="h-6 w-6" />}
          title={tx('لا توجد تذاكر تحضير حالياً', 'No Active Prep Tickets')}
          description={tx(
            'عند إرسال طلب يحتوي على مشروبات أو مأكولات من الكاشير إلى المطبخ، ستظهر التذكرة هنا فوراً.',
            'Orders sent from POS to bar or kitchen will appear here immediately.',
          )}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {tickets.map((t) => (
            <Card key={t.ticket_id} className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-4 py-3 text-xs">
                <div>
                  <span className="font-extrabold text-[var(--ink-primary)] tabular-nums">
                    {t.order_number}
                  </span>
                  <span className="mr-2 text-[var(--ink-secondary)]">
                    {t.table_code ? `طاولة ${t.table_code}` : ORDER_TYPE_AR[t.order_type]}
                  </span>
                </div>
                <Badge tone="info">{KDS_STATUS_AR[t.status] ?? t.status}</Badge>
              </div>
              <div className="divide-y divide-[var(--outline-subtle)] p-3 text-xs">
                {t.items.map((it) => (
                  <div key={it.ticket_item_id} className="flex items-center justify-between gap-2 py-2.5">
                    <div>
                      <span className="font-bold text-[var(--ink-primary)]">
                        {it.item_name ?? `#${it.order_item_id.slice(-4)}`}
                      </span>
                      {typeof it.quantity === 'number' ? (
                        <span className="mr-2 rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] font-extrabold text-[var(--ink-primary)] tabular-nums">
                          ×{it.quantity}
                        </span>
                      ) : null}
                      {it.modifiers && it.modifiers.length > 0 ? (
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {it.modifiers.map((modName, mIdx) => (
                            <Badge key={`${it.ticket_item_id}-m-${mIdx}`} tone="info">
                              + {modName}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                      {it.notes ? (
                        <div className="mt-0.5 text-[11px] font-semibold text-[var(--tone-warning-ink)]">
                          * {it.notes}
                        </div>
                      ) : null}
                      <div className="text-[11px] text-[var(--ink-muted)]">
                        {KDS_STATUS_AR[it.status] ?? it.status}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {it.status === 'queued' ? (
                        <button
                          type="button"
                          onClick={() => void advanceTicketItem(it.ticket_item_id, 'firing')}
                          className="inline-flex min-h-[var(--control-height)] items-center gap-1 rounded-[var(--radius-control)] border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-1 text-xs font-bold text-[var(--tone-warning-ink)]"
                        >
                          <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{tx('تحضير', 'Fire')}</span>
                        </button>
                      ) : null}
                      {it.status === 'firing' ? (
                        <button
                          type="button"
                          onClick={() => void advanceTicketItem(it.ticket_item_id, 'ready')}
                          className="inline-flex min-h-[var(--control-height)] items-center gap-1 rounded-[var(--radius-control)] border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-1 text-xs font-bold text-[var(--tone-success-ink)]"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{tx('جاهز', 'Ready')}</span>
                        </button>
                      ) : null}
                      {it.status === 'ready' ? (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => void advanceTicketItem(it.ticket_item_id, 'served')}
                        >
                          {tx('تسليم', 'Serve')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          ))}
        </div>
      )}
        </>
      )}
    </div>
  );
}
