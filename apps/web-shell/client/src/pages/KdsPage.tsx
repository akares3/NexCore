import { useEffect, useState } from 'react';
import { CheckCircle2, ChefHat, Flame, RefreshCw, UtensilsCrossed } from 'lucide-react';
import { Badge, Button, Card, EmptyState, PageHeader } from '../components/UiPrimitives';
import { apiPost, callKernelAction } from '../lib/api';
import { KDS_STATUS_AR, ORDER_TYPE_AR, translateErrorAr } from '../lib/format';
import type { AuthUser, BootstrapData, KdsTicketView } from '../lib/types';

export function KdsPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [stationFilter, setStationFilter] = useState<'all' | 'bar' | 'kitchen'>('all');
  const [tickets, setTickets] = useState<KdsTicketView[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';
  const kitchenEnabled =
    props.bootstrap.plugins.find((p) => p.manifest.id === 'nexcore.plugin.nexkitchen')
      ?.is_enabled ?? false;

  const loadTickets = async (): Promise<void> => {
    if (!kitchenEnabled) return;
    setLoading(true);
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
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTickets();
  }, [activeBranchId, stationFilter, kitchenEnabled]);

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
        title="إضافة المطبخ والبار (NexKitchen) غير مفعّلة في وضع التجزئة"
        description="إذا كان نشاطك يتضمن مطعماً أو كافيه أو مشروبات تحتاج تحضيراً وطاولات، يمكنك تفعيلها بضغطة واحدة دون التأثير على شاشات التجزئة."
        action={
          <Button type="button" variant="primary" onClick={() => void handleEnableHybrid()}>
            تفعيل شاشة المطبخ والبار الآن (الوضع المختلط)
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="شاشة المطبخ والبار والطاولات (NexKitchen)"
        subtitle="متابعة تذاكر التحضير حسب المحطة وخريطة الصالة والطاولات"
        actions={
          <div className="flex flex-wrap items-center gap-[var(--touch-gap)]">
            {(
              [
                { id: 'all', label: 'الكل' },
                { id: 'bar', label: 'البار والمشروبات' },
                { id: 'kitchen', label: 'المطبخ' },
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
              onClick={() => void loadTickets()}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              تحديث
            </Button>
          </div>
        }
      />

      {/* Dining Tables */}
      <Card className="p-[var(--card-pad)]">
        <div className="mb-3 flex items-center gap-2 text-xs font-bold text-[var(--ink-primary)]">
          <UtensilsCrossed className="h-4 w-4 text-[var(--ink-secondary)]" aria-hidden="true" />
          <span>طاولات الصالة والتراس</span>
        </div>
        {props.bootstrap.tables.length === 0 ? (
          <p className="text-xs text-[var(--ink-muted)]">لا توجد طاولات مسجّلة لهذا الفرع.</p>
        ) : (
          <div className="grid grid-cols-2 gap-[var(--touch-gap)] sm:grid-cols-4 lg:grid-cols-6">
            {props.bootstrap.tables.map((t) => (
              <div
                key={t.id}
                className={`rounded-[var(--radius-card)] border p-3 text-xs ${
                  t.status === 'occupied'
                    ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]'
                    : 'border-[var(--outline-subtle)] bg-[var(--surface-subtle)]'
                }`}
              >
                <div className="flex items-center justify-between font-bold text-[var(--ink-primary)]">
                  <span>{t.table_code}</span>
                  <Badge tone={t.status === 'occupied' ? 'warning' : 'success'}>
                    {t.status === 'occupied' ? 'مشغولة' : 'متاحة'}
                  </Badge>
                </div>
                <div className="mt-1 text-[11px] text-[var(--ink-secondary)]">
                  {t.section_name} · {t.capacity} كراسي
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
          title="لا توجد تذاكر تحضير حالياً"
          description="عند إرسال طلب يحتوي على مشروبات أو مأكولات من الكاشير إلى المطبخ، ستظهر التذكرة هنا فوراً."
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
                        بند #{it.order_item_id.slice(-4)}
                      </span>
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
                          <span>بدء التحضير</span>
                        </button>
                      ) : null}
                      {it.status === 'firing' ? (
                        <button
                          type="button"
                          onClick={() => void advanceTicketItem(it.ticket_item_id, 'ready')}
                          className="inline-flex min-h-[var(--control-height)] items-center gap-1 rounded-[var(--radius-control)] border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-1 text-xs font-bold text-[var(--tone-success-ink)]"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>جاهز</span>
                        </button>
                      ) : null}
                      {it.status === 'ready' ? (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => void advanceTicketItem(it.ticket_item_id, 'served')}
                        >
                          تم التسليم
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
    </div>
  );
}
