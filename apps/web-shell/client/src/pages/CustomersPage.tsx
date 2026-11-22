import { useEffect, useState, type FormEvent } from 'react';
import {
  Award,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  Badge,
  Card,
  Drawer,
  EmptyState,
  PageHeader,
  StatCard,
} from '../components/UiPrimitives';
import { apiGet, callKernelAction } from '../lib/api';
import {
  ORDER_STATUS_AR,
  formatDateTime,
  formatEgp,
  formatNumber,
  translateErrorAr,
} from '../lib/format';
import type {
  AuthUser,
  BootstrapData,
  CustomerDirectoryRecord,
  CustomerOrderSummary,
} from '../lib/types';

export function CustomersPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [customers, setCustomers] = useState<CustomerDirectoryRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [vipOnly, setVipOnly] = useState<boolean>(false);

  // Add/Edit Customer Drawer
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [name, setName] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [address, setAddress] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [saveBusy, setSaveBusy] = useState<boolean>(false);

  // Inspect Customer Profile & History Drawer
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerDirectoryRecord | null>(null);
  const [customerOrders, setCustomerOrders] = useState<CustomerOrderSummary[]>([]);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const loadCustomers = async (qStr = search): Promise<void> => {
    setLoading(true);
    try {
      const url = qStr.trim()
        ? `/api/customers?q=${encodeURIComponent(qStr.trim())}`
        : '/api/customers';
      const res = await apiGet<{
        ok: boolean;
        error?: string;
        customers: CustomerDirectoryRecord[];
      }>(url);
      setCustomers(res.customers);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCustomers('');
  }, []);

  const openCustomerHistory = async (cust: CustomerDirectoryRecord): Promise<void> => {
    setSelectedCustomer(cust);
    try {
      const res = await apiGet<{
        ok: boolean;
        error?: string;
        orders: CustomerOrderSummary[];
      }>(`/api/customers/${encodeURIComponent(cust.id)}/orders`);
      setCustomerOrders(res.orders);
    } catch {
      setCustomerOrders([]);
    }
  };

  const handleSaveCustomer = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!name.trim() || !phone.trim()) return;
    setSaveBusy(true);
    try {
      await callKernelAction({
        action: 'crm.customer.upsert',
        payload: {
          name: name.trim(),
          phone: phone.trim(),
          address: address.trim() || undefined,
          email: email.trim() || undefined,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setDrawerOpen(false);
      setName('');
      setPhone('');
      setAddress('');
      setEmail('');
      props.notify('success', 'تم حفظ بيانات العميل في NexCRM بنجاح.');
      await Promise.all([loadCustomers(search), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSaveBusy(false);
    }
  };

  const visibleCustomers = customers.filter((c) => {
    if (vipOnly && !c.is_vip) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.phone_display.includes(q) ||
      c.phone_last4.includes(q)
    );
  });

  const vipCount = customers.filter((c) => c.is_vip).length;
  const totalPoints = customers.reduce((sum, c) => sum + c.loyalty_points, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="إدارة العملاء ونقاط الولاء (NexCRM)"
        subtitle="بحث فوري بآخر 4 أرقام، سجل مشتريات كل عميل، تصنيف VIP، وروابط تواصل واتساب"
        actions={
          <>
            <button
              type="button"
              onClick={() => void loadCustomers(search)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              <span>عميل جديد</span>
            </button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="إجمالي العملاء المسجلين"
          value={formatNumber(customers.length)}
          icon={<Users className="h-5 w-5" />}
          tone="info"
        />
        <StatCard
          label="عملاء VIP"
          value={formatNumber(vipCount)}
          icon={<Award className="h-5 w-5" />}
          tone="warning"
        />
        <StatCard
          label="إجمالي نقاط الولاء المكتسبة"
          value={formatNumber(totalPoints)}
          icon={<Award className="h-5 w-5" />}
          tone="success"
        />
      </div>

      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 min-w-[220px]">
            <Search className="h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث باسم العميل أو آخر 4 أرقام من الموبايل..."
              className="w-full bg-transparent text-xs outline-none"
            />
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={vipOnly}
              onChange={(e) => setVipOnly(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            <span>إظهار عملاء VIP فقط</span>
          </label>
        </div>
      </Card>

      {visibleCustomers.length === 0 ? (
        <EmptyState
          icon={<UserPlus className="h-6 w-6" />}
          title="لا يوجد عملاء مسجلون"
          description="أضف بيانات عملائك لحفظ سجل فواتيرهم ونقاط الولاء والبحث السريع بالكاشير."
          action={
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
            >
              إضافة أول عميل
            </button>
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">العميل</th>
                  <th className="px-4 py-3 font-semibold">الموبايل (آخر 4 أرقام)</th>
                  <th className="px-4 py-3 font-semibold">عدد الطلبات</th>
                  <th className="px-4 py-3 font-semibold">إجمالي المشتريات</th>
                  <th className="px-4 py-3 font-semibold">نقاط الولاء</th>
                  <th className="px-4 py-3 font-semibold">تواصل سريع</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleCustomers.map((c) => (
                  <tr
                    key={c.id}
                    onClick={() => void openCustomerHistory(c)}
                    className="cursor-pointer hover:bg-indigo-50/40"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900">{c.name}</span>
                        {c.is_vip ? <Badge tone="warning">VIP</Badge> : null}
                      </div>
                      {c.address ? (
                        <div className="text-[11px] text-slate-400">{c.address}</div>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-700 tabular-nums">
                      {c.phone_display}{' '}
                      <span className="text-slate-400">({c.phone_last4})</span>
                    </td>
                    <td className="px-4 py-3 font-bold tabular-nums">{c.orders_count}</td>
                    <td className="px-4 py-3 font-extrabold text-slate-900 tabular-nums">
                      {formatEgp(c.total_spent_piasters)}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone="info">{c.loyalty_points} نقطة</Badge>
                    </td>
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      <a
                        href={c.whatsapp_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-bold text-emerald-700 hover:bg-emerald-100"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        <span>واتساب</span>
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Add Customer Drawer */}
      <Drawer
        open={drawerOpen}
        title="إضافة أو تحديث عميل (NexCRM)"
        subtitle="رقم الهاتف محفوظ بالهاش الآمن للبحث الفوري بآخر 4 أرقام"
        onClose={() => setDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleSaveCustomer(e);
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="mb-1 block font-semibold text-slate-700">اسم العميل</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">رقم الموبايل</label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="010xxxxxxxx"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">العنوان (اختياري)</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              البريد الإلكتروني (اختياري)
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saveBusy}
              className="rounded-lg bg-indigo-600 px-5 py-2 font-bold text-white"
            >
              {saveBusy ? 'جاري الحفظ...' : 'حفظ العميل'}
            </button>
          </div>
        </form>
      </Drawer>

      {/* Customer Orders History Drawer */}
      <Drawer
        open={selectedCustomer !== null}
        title={selectedCustomer?.name ?? ''}
        subtitle={
          selectedCustomer
            ? `${selectedCustomer.phone_display} · ${selectedCustomer.loyalty_points} نقطة ولاء`
            : undefined
        }
        onClose={() => setSelectedCustomer(null)}
      >
        {selectedCustomer ? (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 tabular-nums">
              <div>
                <div className="text-slate-500">عدد الطلبات</div>
                <div className="text-base font-extrabold text-slate-900">
                  {selectedCustomer.orders_count}
                </div>
              </div>
              <div>
                <div className="text-slate-500">إجمالي الإنفاق</div>
                <div className="text-base font-extrabold text-indigo-700">
                  {formatEgp(selectedCustomer.total_spent_piasters)}
                </div>
              </div>
            </div>

            <h4 className="font-bold text-slate-900">سجل الطلبات السابقة</h4>
            {customerOrders.length === 0 ? (
              <div className="rounded-xl bg-slate-50 p-6 text-center text-slate-400">
                لا توجد طلبات مكتملة لهذا العميل بعد.
              </div>
            ) : (
              <div className="space-y-2">
                {customerOrders.map((ord) => (
                  <div
                    key={ord.id}
                    className="flex items-center justify-between rounded-xl border border-slate-200 p-3"
                  >
                    <div>
                      <div className="font-bold text-slate-900 tabular-nums">
                        {ord.order_number}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {formatDateTime(ord.completed_at ?? ord.created_at)}
                      </div>
                    </div>
                    <div className="text-left">
                      <div className="font-extrabold text-slate-900 tabular-nums">
                        {formatEgp(ord.total_piasters)}
                      </div>
                      <Badge tone={ord.status === 'completed' ? 'success' : 'neutral'}>
                        {ORDER_STATUS_AR[ord.status] ?? ord.status}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
