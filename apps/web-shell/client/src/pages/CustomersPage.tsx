import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Award,
  MessageCircle,
  Plus,
  RefreshCw,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react';
import {
  ActivityTimeline,
  Badge,
  Button,
  ConnectionsBar,
  DataTable,
  Drawer,
  EmptyState,
  FilterBar,
  PageHeader,
  StatCard,
  type DataTableColumn,
} from '../components/UiPrimitives';
import {
  apiGet,
  callKernelAction,
  fetchDocumentContext,
  updateCustomerApi,
} from '../lib/api';
import {
  formatDateShort,
  formatEgp,
  formatNumber,
  translateErrorAr,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
import {
  buildCustomerTimelineEntries,
  filterCustomersBySegment,
  isDormantCustomer,
  type CustomerSegment,
} from '../lib/uxHelpers';
import type {
  AuthUser,
  BootstrapData,
  CustomerDirectoryRecord,
  CustomerOrderSummary,
  DocumentContextResponse,
  NavRoute,
} from '../lib/types';

export {
  buildCustomerTimelineEntries,
  filterCustomersBySegment,
  isDormantCustomer,
  type CustomerSegment,
};

export function CustomersPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  selectedRecordId?: string;
  quickAction?: number;
  onSelectRecord?: (id: string | undefined, label?: string) => void;
  onNavigate?: (target: NavRoute | `/${string}`) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { t, tx } = useI18n();
  const [customers, setCustomers] = useState<CustomerDirectoryRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [segment, setSegment] = useState<CustomerSegment>('all');

  // Add/Edit Customer Drawer
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null);
  const [name, setName] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [address, setAddress] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [taxId, setTaxId] = useState<string>('');
  const [saveBusy, setSaveBusy] = useState<boolean>(false);

  // Inspect Customer Profile & Timeline Drawer
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerDirectoryRecord | null>(null);
  const [customerOrders, setCustomerOrders] = useState<CustomerOrderSummary[]>([]);
  const [customerContext, setCustomerContext] = useState<DocumentContextResponse | null>(null);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const loadCustomers = async (
    qStr = search,
    seg: CustomerSegment = segment,
  ): Promise<void> => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (qStr.trim()) qs.set('q', qStr.trim());
      if (seg && seg !== 'all') qs.set('segment', seg);
      if (activeBranchId) qs.set('branch_id', activeBranchId);
      const url = qs.toString() ? `/api/customers?${qs.toString()}` : '/api/customers';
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
    const timer = window.setTimeout(() => {
      void loadCustomers(search, segment);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [search, segment, activeBranchId]);

  useEffect(() => {
    if (props.quickAction) {
      setDrawerOpen(true);
    }
  }, [props.quickAction]);

  const loadCustomerDetails = async (cust: CustomerDirectoryRecord): Promise<void> => {
    setSelectedCustomer(cust);
    try {
      const [ordersRes, ctxRes] = await Promise.all([
        apiGet<{ ok: boolean; error?: string; orders: CustomerOrderSummary[] }>(
          `/api/customers/${encodeURIComponent(cust.id)}/orders`,
        ).catch(() => ({ ok: true as const, orders: [] as CustomerOrderSummary[] })),
        fetchDocumentContext('customer', cust.id).catch(() => null),
      ]);
      setCustomerOrders(ordersRes.orders);
      setCustomerContext(ctxRes);
    } catch {
      setCustomerOrders([]);
      setCustomerContext(null);
    }
  };

  useEffect(() => {
    if (!props.selectedRecordId) {
      setSelectedCustomer(null);
      return;
    }
    const matched = customers.find((c) => c.id === props.selectedRecordId);
    if (matched) {
      void loadCustomerDetails(matched);
    }
  }, [props.selectedRecordId, customers]);

  const openCustomerHistory = (cust: CustomerDirectoryRecord): void => {
    props.onSelectRecord?.(cust.id, cust.name);
    void loadCustomerDetails(cust);
  };

  const closeCustomerHistory = (): void => {
    setSelectedCustomer(null);
    props.onSelectRecord?.(undefined);
  };

  const handleSaveCustomer = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!name.trim()) return;
    if (!editingCustomerId && !phone.trim()) return;
    setSaveBusy(true);
    try {
      if (editingCustomerId) {
        const updated = await updateCustomerApi(editingCustomerId, {
          name: name.trim(),
          ...(phone.trim() && !phone.includes('•') ? { phone: phone.trim() } : {}),
          address: address.trim() || null,
          email: email.trim() || null,
          tax_id: taxId.trim() || null,
        });
        setSelectedCustomer(updated);
      } else {
        await callKernelAction({
          action: 'crm.customer.upsert',
          payload: {
            name: name.trim(),
            phone: phone.trim(),
            address: address.trim() || undefined,
            email: email.trim() || undefined,
            tax_id: taxId.trim() || undefined,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
      }
      setDrawerOpen(false);
      setEditingCustomerId(null);
      setName('');
      setPhone('');
      setAddress('');
      setEmail('');
      setTaxId('');
      props.notify('success', tx('تم حفظ بيانات العميل بنجاح', 'Customer saved'));
      await Promise.all([loadCustomers(search, segment), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSaveBusy(false);
    }
  };

  const visibleCustomers = useMemo(
    () => filterCustomersBySegment(customers, segment, search),
    [customers, segment, search],
  );

  const vipCount = useMemo(() => customers.filter((c) => c.is_vip).length, [customers]);
  const dormantCount = useMemo(
    () => customers.filter((c) => isDormantCustomer(c)).length,
    [customers],
  );
  const creditCount = useMemo(
    () => customers.filter((c) => (c.outstanding_balance_piasters ?? 0) > 0).length,
    [customers],
  );
  const totalOutstanding = useMemo(
    () => customers.reduce((sum, c) => sum + (c.outstanding_balance_piasters ?? 0), 0),
    [customers],
  );

  const timelineEntries = useMemo(() => {
    if (!selectedCustomer) return [];
    return buildCustomerTimelineEntries(
      selectedCustomer,
      customerOrders,
      customerContext?.timeline ?? [],
    );
  }, [selectedCustomer, customerOrders, customerContext]);

  const columns: DataTableColumn<CustomerDirectoryRecord>[] = [
    {
      key: 'name',
      header: 'العميل',
      sortable: true,
      sortValue: (c) => c.name,
      render: (c) => (
        <div>
          <div className="flex items-center gap-2">
            <span className="font-bold text-[var(--ink-primary)]">{c.name}</span>
            {c.is_vip ? <Badge tone="warning">VIP</Badge> : null}
          </div>
          {c.address ? <div className="text-[11px] text-[var(--ink-muted)]">{c.address}</div> : null}
        </div>
      ),
    },
    {
      key: 'phone',
      header: 'الموبايل (آخر 4 أرقام)',
      numeric: true,
      render: (c) => (
        <span className="font-semibold text-[var(--ink-secondary)]">
          {c.phone_display} <span className="text-[var(--ink-muted)]">({c.phone_last4})</span>
        </span>
      ),
    },
    {
      key: 'orders_count',
      header: 'عدد الطلبات',
      numeric: true,
      sortable: true,
      sortValue: (c) => c.orders_count,
      render: (c) => <span className="font-bold text-[var(--ink-primary)]">{c.orders_count}</span>,
    },
    {
      key: 'total_spent_piasters',
      header: 'إجمالي المشتريات',
      numeric: true,
      sortable: true,
      sortValue: (c) => c.total_spent_piasters,
      render: (c) => (
        <span className="font-extrabold text-[var(--ink-primary)]">
          {formatEgp(c.total_spent_piasters)}
        </span>
      ),
    },
    {
      key: 'outstanding_balance_piasters',
      header: 'الرصيد الآجل',
      numeric: true,
      sortable: true,
      sortValue: (c) => c.outstanding_balance_piasters ?? 0,
      render: (c) => {
        const due = c.outstanding_balance_piasters ?? 0;
        return due > 0 ? (
          <Badge tone="danger">{formatEgp(due)}</Badge>
        ) : (
          <span className="text-[var(--ink-muted)]">—</span>
        );
      },
    },
    {
      key: 'loyalty_points',
      header: 'نقاط الولاء',
      numeric: true,
      sortable: true,
      sortValue: (c) => c.loyalty_points,
      render: (c) => <Badge tone="info">{c.loyalty_points} نقطة</Badge>,
    },
    {
      key: 'whatsapp',
      header: 'تواصل سريع',
      render: (c) => (
        <div onClick={(e) => e.stopPropagation()}>
          <a
            href={c.whatsapp_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-[28px] items-center gap-1 rounded-[var(--radius-control)] border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--tone-success-ink)] hover:opacity-90"
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>واتساب</span>
          </a>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('customersTitle')}
        subtitle={tx('NexCRM · دليل العملاء والولاء وأرصدة الآجل', 'NexCRM · Customer directory, loyalty, and credit')}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadCustomers(search)}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              {t('refresh')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setDrawerOpen(true)}
              icon={<Plus className="h-4 w-4" aria-hidden="true" />}
            >
              {tx('عميل جديد', 'New Customer')}
            </Button>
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
          label="إجمالي الأرصدة الآجلة المستحقة"
          value={formatEgp(totalOutstanding)}
          hint={`${formatNumber(creditCount)} عميل لديهم رصيد آجل`}
          icon={<Wallet className="h-5 w-5" />}
          tone={totalOutstanding > 0 ? 'danger' : 'success'}
        />
      </div>

      <FilterBar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="بحث باسم العميل أو آخر 4 أرقام من الموبايل..."
        activeChip={segment}
        onChipChange={(chipId) => setSegment(chipId as CustomerSegment)}
        hasActiveFilters={segment !== 'all'}
        onReset={() => {
          setSearch('');
          setSegment('all');
        }}
        chips={[
          { id: 'all', label: 'الكل', count: customers.length },
          { id: 'vip', label: 'عملاء VIP', count: vipCount, tone: 'warning' },
          { id: 'dormant', label: 'غائبين > 30 يوم', count: dormantCount, tone: 'neutral' },
          { id: 'credit', label: 'لهم رصيد آجل', count: creditCount, tone: 'danger' },
        ]}
      />

      <DataTable
        columns={columns}
        rows={visibleCustomers}
        getRowKey={(c) => c.id}
        onRowClick={openCustomerHistory}
        loading={loading && customers.length === 0}
        caption="دليل عملاء NexCRM"
        emptyState={
          <EmptyState
            icon={<UserPlus className="h-6 w-6" />}
            title="لا يوجد عملاء مطابقون"
            description="أضف بيانات عملائك لحفظ سجل فواتيرهم ونقاط الولاء والبحث السريع بالكاشير."
            action={
              <Button type="button" variant="primary" onClick={() => setDrawerOpen(true)}>
                إضافة عميل جديد
              </Button>
            }
          />
        }
      />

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
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              اسم العميل
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              رقم الموبايل
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="010xxxxxxxx"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)] tabular-nums"
              required={!editingCustomerId}
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              العنوان (اختياري)
            </label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {t('taxIdLabel')}
            </label>
            <input
              type="text"
              value={taxId}
              onChange={(e) => setTaxId(e.target.value)}
              dir="ltr"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)] tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              البريد الإلكتروني (اختياري)
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setDrawerOpen(false)}>
              إلغاء
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={saveBusy} loading={saveBusy}>
              {saveBusy ? 'جاري الحفظ...' : 'حفظ العميل'}
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Customer Profile & Timeline Drawer */}
      <Drawer
        open={selectedCustomer !== null}
        title={selectedCustomer?.name ?? ''}
        subtitle={
          selectedCustomer
            ? `${selectedCustomer.phone_display} · آخر طلب: ${formatDateShort(selectedCustomer.last_order_at)}`
            : undefined
        }
        onClose={closeCustomerHistory}
        wide
      >
        {selectedCustomer ? (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3.5 sm:grid-cols-4 tabular-nums">
              <div>
                <div className="text-[var(--ink-muted)]">عدد الطلبات</div>
                <div className="mt-0.5 text-base font-extrabold text-[var(--ink-primary)]">
                  {selectedCustomer.orders_count}
                </div>
              </div>
              <div>
                <div className="text-[var(--ink-muted)]">إجمالي الإنفاق</div>
                <div className="mt-0.5 text-base font-extrabold text-[var(--ink-primary)]">
                  {formatEgp(selectedCustomer.total_spent_piasters)}
                </div>
              </div>
              <div>
                <div className="text-[var(--ink-muted)]">نقاط الولاء</div>
                <div className="mt-0.5 text-base font-extrabold text-[var(--tone-info-ink)]">
                  {formatNumber(selectedCustomer.loyalty_points)} نقطة
                </div>
              </div>
              <div>
                <div className="text-[var(--ink-muted)]">الرصيد الآجل</div>
                <div
                  className={`mt-0.5 text-base font-extrabold ${
                    (selectedCustomer.outstanding_balance_piasters ?? 0) > 0
                      ? 'text-[var(--tone-danger-ink)]'
                      : 'text-[var(--tone-success-ink)]'
                  }`}
                >
                  {formatEgp(selectedCustomer.outstanding_balance_piasters ?? 0)}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {selectedCustomer.is_vip ? <Badge tone="warning">عميل VIP</Badge> : null}
                {(selectedCustomer.refunded_orders_count ?? 0) > 0 ? (
                  <Badge tone="danger">
                    مرتجعات: {selectedCustomer.refunded_orders_count}
                  </Badge>
                ) : null}
                {selectedCustomer.tax_id ? (
                  <Badge tone="neutral">{selectedCustomer.tax_id}</Badge>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setEditingCustomerId(selectedCustomer.id);
                    setName(selectedCustomer.name);
                    setPhone('');
                    setAddress(selectedCustomer.address ?? '');
                    setEmail(selectedCustomer.email ?? '');
                    setTaxId(selectedCustomer.tax_id ?? '');
                    setDrawerOpen(true);
                  }}
                >
                  {t('editCustomerBtn')}
                </Button>
                <a
                  href={selectedCustomer.whatsapp_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-[var(--control-height)] items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3.5 py-1.5 text-xs font-bold text-[var(--tone-success-ink)] hover:opacity-90"
                >
                  <MessageCircle className="h-4 w-4" aria-hidden="true" />
                  <span>واتساب</span>
                </a>
              </div>
            </div>

            {customerContext && customerContext.connections.length > 0 ? (
              <ConnectionsBar
                connections={customerContext.connections}
                onNavigate={(conn) => props.onNavigate?.(conn.route as `/${string}`)}
              />
            ) : null}

            <ActivityTimeline
              title="السجل الزمني للعميل (الطلبات والمرتجعات والولاء)"
              entries={timelineEntries}
              emptyText="لا توجد طلبات أو تفاعلات مسجلة لهذا العميل بعد."
            />
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
