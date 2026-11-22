import { useEffect, useState } from 'react';
import { CheckCircle2, ChefHat, Flame, RefreshCw, UtensilsCrossed } from 'lucide-react';
import { Badge, Card, EmptyState, PageHeader } from '../components/UiPrimitives';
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
          <button
            type="button"
            onClick={() => void handleEnableHybrid()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
          >
            تفعيل شاشة المطبخ والبار الآن (الوضع المختلط)
          </button>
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
          <div className="flex items-center gap-2">
            {(
              [
                { id: 'all', label: 'الكل' },
                { id: 'bar', label: 'البار والمشروبات' },
                { id: 'kitchen', label: 'المطبخ' },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStationFilter(s.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                  stationFilter === s.id
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-700'
                }`}
              >
                {s.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadTickets()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
          </div>
        }
      />

      {/* Dining Tables */}
      <Card className="p-4">
        <div className="mb-3 flex items-center gap-2 text-xs font-bold text-slate-800">
          <UtensilsCrossed className="h-4 w-4 text-indigo-600" />
          <span>طاولات الصالة والتراس</span>
        </div>
        {props.bootstrap.tables.length === 0 ? (
          <p className="text-xs text-slate-400">لا توجد طاولات مسجّلة لهذا الفرع.</p>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
            {props.bootstrap.tables.map((t) => (
              <div
                key={t.id}
                className={`rounded-xl border p-3 text-xs ${
                  t.status === 'occupied'
                    ? 'border-amber-300 bg-amber-50'
                    : 'border-slate-200 bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between font-bold text-slate-900">
                  <span>{t.table_code}</span>
                  <Badge tone={t.status === 'occupied' ? 'warning' : 'success'}>
                    {t.status === 'occupied' ? 'مشغولة' : 'متاحة'}
                  </Badge>
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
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
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-4 py-3 text-xs text-white">
                <div>
                  <span className="font-extrabold tabular-nums">{t.order_number}</span>
                  <span className="mr-2 text-slate-300">
                    {t.table_code ? `طاولة ${t.table_code}` : ORDER_TYPE_AR[t.order_type]}
                  </span>
                </div>
                <Badge tone="info">{KDS_STATUS_AR[t.status] ?? t.status}</Badge>
              </div>
              <div className="divide-y divide-slate-100 p-3 text-xs">
                {t.items.map((it) => (
                  <div key={it.ticket_item_id} className="flex items-center justify-between py-2">
                    <div>
                      <span className="font-bold text-slate-800">بند #{it.order_item_id.slice(-4)}</span>
                      <div className="text-[11px] text-slate-400">
                        {KDS_STATUS_AR[it.status] ?? it.status}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {it.status === 'queued' ? (
                        <button
                          type="button"
                          onClick={() => void advanceTicketItem(it.ticket_item_id, 'firing')}
                          className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white"
                        >
                          <Flame className="h-3 w-3" />
                          <span>بدء التحضير</span>
                        </button>
                      ) : null}
                      {it.status === 'firing' ? (
                        <button
                          type="button"
                          onClick={() => void advanceTicketItem(it.ticket_item_id, 'ready')}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>جاهز</span>
                        </button>
                      ) : null}
                      {it.status === 'ready' ? (
                        <button
                          type="button"
                          onClick={() => void advanceTicketItem(it.ticket_item_id, 'served')}
                          className="rounded-md bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-white"
                        >
                          تم التسليم
                        </button>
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
