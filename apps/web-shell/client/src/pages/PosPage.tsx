import { useState, type FormEvent } from 'react';
import {
  Barcode,
  CheckCircle2,
  CreditCard,
  Lock,
  Minus,
  Percent,
  Plus,
  Printer,
  Search,
  ShoppingBag,
  Trash2,
  UserPlus,
  Wallet,
} from 'lucide-react';
import { Badge, Card, EmptyState, Modal } from '../components/UiPrimitives';
import { callKernelAction } from '../lib/api';
import {
  ORDER_TYPE_AR,
  PAYMENT_METHOD_AR,
  formatEgp,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import type {
  AuthUser,
  BootstrapData,
  CartItem,
  NavRoute,
  StockMatrixItem,
} from '../lib/types';

interface PendingPriceApproval {
  approverUserId: string;
  pin: string;
  reason: string;
  allowBelowCost: boolean;
}

interface CartLineWithLock extends CartItem {
  approval?: PendingPriceApproval;
}

interface ReceiptSummary {
  orderNumber: string;
  createdAt: string;
  cashierName: string;
  branchName: string;
  customerName: string | null;
  orderType: string;
  items: Array<{ name: string; quantity: number; unitPrice: number; total: number }>;
  subtotal: number;
  discount: number;
  total: number;
  paymentMethod: string;
  tendered: number;
  change: number;
}

export function PosPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  onNavigate: (route: NavRoute) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [search, setSearch] = useState<string>('');
  const [barcodeInput, setBarcodeInput] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [cart, setCart] = useState<CartLineWithLock[]>([]);

  const [orderType, setOrderType] = useState<'takeaway' | 'dine_in' | 'delivery'>('takeaway');
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [customerQuery, setCustomerQuery] = useState<string>('');
  const [attachedCustomer, setAttachedCustomer] = useState<{
    id: string;
    name: string;
    phone: string;
    isVip: boolean;
    points: number;
  } | null>(null);
  const [customerMatches, setCustomerMatches] = useState<
    Array<{ id: string; name: string; phone_display: string; is_vip: boolean; loyalty_points: number }>
  >([]);

  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'wallet' | 'instapay'>('cash');
  const [cashTenderedEgp, setCashTenderedEgp] = useState<string>('');

  // Inline open shift state
  const [floatEgp, setFloatEgp] = useState<string>('200');
  const [shiftBusy, setShiftBusy] = useState<boolean>(false);

  // Price override modal
  const [priceModalItem, setPriceModalItem] = useState<CartLineWithLock | null>(null);
  const [overridePriceEgp, setOverridePriceEgp] = useState<string>('');
  const [overrideApproverId, setOverrideApproverId] = useState<string>('');
  const [overridePin, setOverridePin] = useState<string>('');
  const [overrideReason, setOverrideReason] = useState<string>('تعديل سعر خاص بالعميل');
  const [allowBelowCost, setAllowBelowCost] = useState<boolean>(false);

  // Quick discount modal
  const [discountModalOpen, setDiscountModalOpen] = useState<boolean>(false);
  const [discountPercent, setDiscountPercent] = useState<string>('0');
  const [discountApproverId, setDiscountApproverId] = useState<string>('');
  const [discountPin, setDiscountPin] = useState<string>('');
  const [discountReason, setDiscountReason] = useState<string>('خصم ترويجي للعميل');
  const [appliedDiscount, setAppliedDiscount] = useState<{
    percent: number;
    approverId?: string;
    pin?: string;
    reason: string;
  } | null>(null);

  // Quick customer add modal
  const [newCustomerOpen, setNewCustomerOpen] = useState<boolean>(false);
  const [newCustName, setNewCustName] = useState<string>('');
  const [newCustPhone, setNewCustPhone] = useState<string>('');

  // Checkout & receipt
  const [checkoutBusy, setCheckoutBusy] = useState<boolean>(false);
  const [receipt, setReceipt] = useState<ReceiptSummary | null>(null);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeBranch = props.bootstrap.branches.find((b) => b.id === activeBranchId);
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';
  const branchWarehouses = props.bootstrap.warehouses.filter((w) => w.branch_id === activeBranchId);
  const defaultPrepWh =
    branchWarehouses.find((w) => w.is_default_prep_warehouse === 1) ?? branchWarehouses[0];

  const kitchenMode = props.bootstrap.active_preset !== 'retail';
  const approvers = props.bootstrap.users.filter(
    (u) => u.role_code === 'owner' || u.role_code === 'manager',
  );

  const getBranchStock = (item: StockMatrixItem): number => {
    if (defaultPrepWh) {
      const cell = item.by_warehouse.find((c) => c.warehouse_id === defaultPrepWh.id);
      if (cell) return cell.on_hand_base_units;
    }
    return item.by_warehouse
      .filter((c) => c.branch_id === activeBranchId)
      .reduce((sum, c) => sum + c.on_hand_base_units, 0);
  };

  const addItemToCart = (item: StockMatrixItem): void => {
    const meta = props.bootstrap.item_metadata[item.item_id];
    if (meta && !meta.is_available) {
      props.notify('error', `الصنف "${item.name}" موقوف حالياً (86) في هذا الفرع.`);
      return;
    }
    setCart((prev) => {
      const existing = prev.find((c) => c.item_id === item.item_id);
      if (existing) {
        return prev.map((c) =>
          c.item_id === item.item_id ? { ...c, quantity: c.quantity + 1 } : c,
        );
      }
      return [
        ...prev,
        {
          item_id: item.item_id,
          sku: item.sku,
          name: item.name,
          unit_price_piasters: item.sale_price_piasters,
          default_price_piasters: item.sale_price_piasters,
          avg_cost_milli_piasters: item.avg_cost_milli_piasters,
          quantity: 1,
          swatch: props.bootstrap.item_swatches[item.item_id],
        },
      ];
    });
  };

  const handleBarcodeSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const code = barcodeInput.trim();
    if (!code) return;
    try {
      const res = await callKernelAction<{
        found: boolean;
        item: {
          id: string;
          sku: string;
          name: string;
          sale_price_piasters: number;
          avg_cost_milli_piasters: number;
          is_available: boolean;
        } | null;
      }>({
        action: 'pos.item.lookupByBarcode',
        payload: { code, branch_id: activeBranchId },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });

      if (!res.found || !res.item) {
        props.notify('error', `لم يتم العثور على منتج بالباركود أو الكود: ${code}`);
        return;
      }
      const matchedInMatrix = props.bootstrap.stock_matrix.items.find(
        (m) => m.item_id === res.item?.id,
      );
      if (matchedInMatrix) {
        addItemToCart(matchedInMatrix);
      }
      setBarcodeInput('');
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleOpenShift = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!activeBranch) return;
    setShiftBusy(true);
    try {
      await callKernelAction({
        action: 'pos.shift.open',
        payload: {
          branch_id: activeBranchId,
          device_id: activeDeviceId,
          cashier_user_id: props.user.id,
          tax_policy_id: activeBranch.tax_policy_id,
          opening_float_piasters: parseEgpToPiasters(floatEgp),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', 'تم فتح الوردية بنجاح ويمكنك البدء بالبيع الآن.');
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setShiftBusy(false);
    }
  };

  const handleSearchCustomer = async (): Promise<void> => {
    const q = customerQuery.trim();
    if (!q) return;
    try {
      const res = await callKernelAction<{
        matches: Array<{
          customer_id: string;
          name: string;
          phone_display: string;
          is_vip: boolean;
          loyalty_points: number;
        }>;
      }>({
        action: 'crm.customer.lookup',
        payload: { query: q },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setCustomerMatches(
        res.matches.map((m) => ({
          id: m.customer_id,
          name: m.name,
          phone_display: m.phone_display,
          is_vip: m.is_vip,
          loyalty_points: m.loyalty_points,
        })),
      );
      if (res.matches.length === 1 && res.matches[0]) {
        const only = res.matches[0];
        setAttachedCustomer({
          id: only.customer_id,
          name: only.name,
          phone: only.phone_display,
          isVip: only.is_vip,
          points: only.loyalty_points,
        });
        setCustomerMatches([]);
      } else if (res.matches.length === 0) {
        props.notify('info', 'لم يتم العثور على عميل بهذا الرقم. يمكنك إضافته فوراً.');
      }
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleCreateQuickCustomer = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    try {
      const res = await callKernelAction<{
        customer_id: string;
        name: string;
        phone_display: string;
      }>({
        action: 'crm.customer.upsert',
        payload: { name: newCustName.trim(), phone: newCustPhone.trim() },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setAttachedCustomer({
        id: res.customer_id,
        name: res.name,
        phone: res.phone_display,
        isVip: false,
        points: 0,
      });
      setNewCustomerOpen(false);
      setNewCustName('');
      setNewCustPhone('');
      props.notify('success', `تم حفظ وربط العميل ${res.name}`);
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleSavePriceOverride = (e: FormEvent): void => {
    e.preventDefault();
    if (!priceModalItem) return;
    const newPricePiasters = parseEgpToPiasters(overridePriceEgp);
    const unitCostPiasters = Math.round(priceModalItem.avg_cost_milli_piasters / 1000);
    const isBelowCost = unitCostPiasters > 0 && newPricePiasters < unitCostPiasters;
    const isCashier = props.user.role_code === 'cashier';

    if ((isCashier || isBelowCost) && !overridePin.trim()) {
      props.notify('error', 'يلزم إدخال الرقم السري (PIN) للمدير أو المالك لتعديل السعر.');
      return;
    }
    if (isBelowCost && !allowBelowCost) {
      props.notify('error', 'هذا السعر أقل من التكلفة. فعّل خيار الموافقة على البيع تحت التكلفة.');
      return;
    }

    const chosenApproverId =
      overrideApproverId || approvers[0]?.id || props.user.id;

    setCart((prev) =>
      prev.map((c) =>
        c.item_id === priceModalItem.item_id
          ? {
              ...c,
              unit_price_piasters: newPricePiasters,
              approval: {
                approverUserId: chosenApproverId,
                pin: overridePin.trim(),
                reason: overrideReason.trim() || 'تعديل سعر بالكاشير',
                allowBelowCost,
              },
            }
          : c,
      ),
    );
    setPriceModalItem(null);
    setOverridePin('');
    setAllowBelowCost(false);
    props.notify('info', 'تم اعتماد السعر الجديد في السلة.');
  };

  const subtotalPiasters = cart.reduce(
    (sum, item) => sum + item.unit_price_piasters * item.quantity,
    0,
  );
  const discountPiasters = appliedDiscount
    ? Math.round((subtotalPiasters * Math.min(100, appliedDiscount.percent) * 100) / 10000)
    : 0;
  const afterDiscountPiasters = Math.max(0, subtotalPiasters - discountPiasters);
  const serviceChargeEstimatePiasters =
    kitchenMode && orderType === 'dine_in' ? Math.round((afterDiscountPiasters * 1200) / 10000) : 0;
  const netTotalPiasters = afterDiscountPiasters + serviceChargeEstimatePiasters;
  const tenderedPiasters =
    cashTenderedEgp.trim() !== '' ? parseEgpToPiasters(cashTenderedEgp) : netTotalPiasters;
  const changePiasters =
    paymentMethod === 'cash' && tenderedPiasters > netTotalPiasters
      ? tenderedPiasters - netTotalPiasters
      : 0;

  const handleCheckout = async (): Promise<void> => {
    const openShift = props.bootstrap.open_shift;
    if (!openShift) {
      props.notify('error', 'افتح الوردية أولاً لإتمام البيع.');
      return;
    }
    if (cart.length === 0) {
      props.notify('error', 'السلة فارغة — أضف منتجات أولاً.');
      return;
    }
    if (paymentMethod === 'cash' && tenderedPiasters < netTotalPiasters) {
      props.notify('error', 'المبلغ المدفوع من العميل أقل من قيمة الفاتورة.');
      return;
    }

    setCheckoutBusy(true);
    let createdOrderId: string | null = null;
    try {
      // 1. Create Order
      const createdOrder = await callKernelAction<{
        order_id: string;
        order_number: string;
      }>({
        action: 'pos.order.create',
        payload: {
          branch_id: activeBranchId,
          shift_id: openShift.id,
          order_type: kitchenMode ? orderType : 'takeaway',
          table_id: orderType === 'dine_in' && selectedTableId ? selectedTableId : undefined,
          customer_id: attachedCustomer?.id,
          device_id: activeDeviceId,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      createdOrderId = createdOrder.order_id;

      // 2. Add Items at catalog unit price
      const addRes = await callKernelAction<{
        added_order_item_ids: string[];
        total_piasters: number;
      }>({
        action: 'pos.order.addItems',
        payload: {
          order_id: createdOrder.order_id,
          items: cart.map((c) => ({
            item_id: c.item_id,
            quantity: c.quantity,
          })),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });

      let latestTotal = addRes.total_piasters;

      // 3. Apply per-line Price Lock overrides cleanly via protected Kernel action
      for (let i = 0; i < cart.length; i += 1) {
        const line = cart[i];
        const orderItemId = addRes.added_order_item_ids[i];
        if (!line || !orderItemId) continue;
        if (line.unit_price_piasters !== line.default_price_piasters) {
          const ov = await callKernelAction<{ total_piasters: number }>({
            action: 'pos.order.overrideItemPrice',
            payload: {
              order_id: createdOrder.order_id,
              order_item_id: orderItemId,
              new_unit_price_piasters: line.unit_price_piasters,
              reason: line.approval?.reason ?? 'تعديل سعر بالكاشير',
              approved_by: line.approval?.approverUserId ?? props.user.id,
              approver_pin: line.approval?.pin,
              allow_below_cost: line.approval?.allowBelowCost ?? false,
            },
            actorId: props.user.id,
            deviceId: activeDeviceId,
          });
          latestTotal = ov.total_piasters;
        }
      }

      // 4. Apply Order Discount if configured
      if (appliedDiscount && appliedDiscount.percent > 0) {
        const discRes = await callKernelAction<{ total_piasters: number }>({
          action: 'pos.order.applyDiscount',
          payload: {
            order_id: createdOrder.order_id,
            discount_type: 'percent',
            value: Math.round(appliedDiscount.percent * 100),
            reason: appliedDiscount.reason,
            approved_by: appliedDiscount.approverId,
            approver_pin: appliedDiscount.pin,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        latestTotal = discRes.total_piasters;
      }

      // 5. Pay & Complete -> triggers automatic stock deduction + COGS + Revenue/VAT GL posting!
      const effectiveCashTendered =
        cashTenderedEgp.trim() !== '' ? tenderedPiasters : latestTotal;
      await callKernelAction({
        action: 'pos.order.payAndComplete',
        payload: {
          order_id: createdOrder.order_id,
          payments: [
            {
              payment_method: paymentMethod,
              amount_piasters: latestTotal,
              cash_tendered_piasters: paymentMethod === 'cash' ? effectiveCashTendered : undefined,
              change_piasters:
                paymentMethod === 'cash' ? Math.max(0, effectiveCashTendered - latestTotal) : 0,
            },
          ],
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });

      setReceipt({
        orderNumber: createdOrder.order_number,
        createdAt: new Date().toISOString(),
        cashierName: props.user.name,
        branchName: activeBranch?.name ?? 'الفرع الرئيسي',
        customerName: attachedCustomer?.name ?? null,
        orderType: kitchenMode ? orderType : 'takeaway',
        items: cart.map((c) => ({
          name: c.name,
          quantity: c.quantity,
          unitPrice: c.unit_price_piasters,
          total: c.unit_price_piasters * c.quantity,
        })),
        subtotal: subtotalPiasters,
        discount: discountPiasters,
        total: latestTotal,
        paymentMethod,
        tendered: paymentMethod === 'cash' ? effectiveCashTendered : latestTotal,
        change: paymentMethod === 'cash' ? Math.max(0, effectiveCashTendered - latestTotal) : 0,
      });

      setCart([]);
      setAppliedDiscount(null);
      setCashTenderedEgp('');
      setAttachedCustomer(null);
      props.notify(
        'success',
        `تم إتمام الفاتورة ${createdOrder.order_number} وخصم المخزون وترحيل القيود المحاسبية.`,
      );
      await props.onRefresh();
    } catch (err: unknown) {
      if (createdOrderId) {
        try {
          await callKernelAction({
            action: 'pos.order.voidOrder',
            payload: {
              order_id: createdOrderId,
              reason: 'إلغاء تلقائي لمسودة فاتورة غير مدفوعة بعد فشل خطوة اعتماد',
            },
            actorId: props.user.id,
            deviceId: activeDeviceId,
          });
        } catch {
          // ignore cleanup failure
        }
      }
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setCheckoutBusy(false);
    }
  };

  const filteredItems = props.bootstrap.stock_matrix.items.filter((item) => {
    const meta = props.bootstrap.item_metadata[item.item_id];
    if (meta?.item_type === 'raw_ingredient') return false;
    if (selectedCategory !== 'all' && item.category_id !== selectedCategory) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.sku.toLowerCase().includes(q) ||
      (item.barcode ?? '').toLowerCase().includes(q)
    );
  });

  if (props.bootstrap.stock_matrix.items.length === 0) {
    return (
      <EmptyState
        icon={<ShoppingBag className="h-6 w-6" />}
        title="لا توجد منتجات للبيع في الكاشير بعد"
        description="أضف منتجاتك أولاً في شاشة المنتجات أو سجّل فاتورة شراء ليظهر المخزون جاهزاً للبيع هنا."
        action={
          <button
            type="button"
            onClick={() => props.onNavigate('catalog')}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
          >
            الانتقال لإضافة المنتجات
          </button>
        }
      />
    );
  }

  return (
    <div className="grid gap-5 xl:grid-cols-12">
      {/* Left/Right Main Products Side (7 cols) */}
      <div className="space-y-4 xl:col-span-7">
        {/* Search & Barcode Bar */}
        <Card className="p-3.5">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <form
              onSubmit={(e) => {
                void handleBarcodeSubmit(e);
              }}
              className="flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50/40 px-3 py-2"
            >
              <Barcode className="h-4 w-4 shrink-0 text-indigo-600" />
              <input
                type="text"
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                placeholder="امسح الباركود أو اكتب SKU + Enter..."
                className="w-full bg-transparent text-xs font-medium text-slate-900 placeholder:text-slate-400 outline-none tabular-nums"
              />
            </form>

            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="بحث باسم المنتج أو الكود..."
                className="w-full bg-transparent text-xs font-medium text-slate-900 placeholder:text-slate-400 outline-none"
              />
            </div>
          </div>

          {/* Category Tabs */}
          <div className="mt-3 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedCategory('all')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                selectedCategory === 'all'
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              كل المنتجات
            </button>
            {props.bootstrap.categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(cat.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  selectedCategory === cat.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {cat.name}
              </button>
            ))}
          </div>
        </Card>

        {/* Visual Product Cards Grid */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filteredItems.map((item) => {
            const onHand = getBranchStock(item);
            const meta = props.bootstrap.item_metadata[item.item_id];
            const isAvailable = meta ? meta.is_available : true;
            const swatch = props.bootstrap.item_swatches[item.item_id] ?? '#4F46E5';
            const catName =
              props.bootstrap.categories.find((c) => c.id === item.category_id)?.name ?? 'عام';

            return (
              <button
                key={item.item_id}
                type="button"
                disabled={!isAvailable}
                onClick={() => addItemToCart(item)}
                className={`group flex flex-col justify-between overflow-hidden rounded-xl border bg-white text-right shadow-sm transition-all ${
                  isAvailable
                    ? 'border-slate-200 hover:-translate-y-0.5 hover:border-indigo-400 hover:shadow-md'
                    : 'cursor-not-allowed border-slate-200 opacity-55'
                }`}
              >
                <div className="h-1.5 w-full" style={{ backgroundColor: swatch }} />
                <div className="flex flex-1 flex-col justify-between p-3.5">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="truncate text-[10px] font-semibold text-slate-400">
                        {catName}
                      </span>
                      {!isAvailable ? (
                        <Badge tone="danger">موقوف 86</Badge>
                      ) : (
                        <Badge
                          tone={
                            onHand <= 0
                              ? 'danger'
                              : onHand <= item.reorder_level_base_units
                                ? 'warning'
                                : 'success'
                          }
                        >
                          متاح: {onHand}
                        </Badge>
                      )}
                    </div>
                    <h3 className="text-sm font-bold leading-snug text-slate-900 group-hover:text-indigo-700">
                      {item.name}
                    </h3>
                  </div>

                  <div className="mt-3 flex items-end justify-between border-t border-slate-100 pt-2.5">
                    <span className="text-[11px] font-medium text-slate-400 tabular-nums">
                      {item.sku}
                    </span>
                    <span className="text-base font-extrabold text-slate-900 tabular-nums">
                      {formatEgp(item.sale_price_piasters)}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Cart & Payment Side (5 cols) */}
      <div className="xl:col-span-5">
        <Card className="sticky top-4 flex flex-col overflow-hidden">
          {/* Open Shift Gate or Header */}
          {!props.bootstrap.open_shift ? (
            <form
              onSubmit={(e) => {
                void handleOpenShift(e);
              }}
              className="border-b border-amber-200 bg-amber-50 p-4"
            >
              <div className="mb-2 text-xs font-bold text-amber-900">
                الوردية مغلقة — افتح وردية الكاشير بالفرع لبدء البيع:
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={floatEgp}
                  onChange={(e) => setFloatEgp(e.target.value)}
                  className="w-28 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 tabular-nums outline-none"
                />
                <span className="text-xs font-medium text-amber-900">ج.م عهدة بداية</span>
                <button
                  type="submit"
                  disabled={shiftBusy}
                  className="mr-auto rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {shiftBusy ? 'جاري الفتح...' : 'فتح الوردية الآن'}
                </button>
              </div>
            </form>
          ) : (
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span className="font-bold text-slate-800">
                  وردية مفتوحة: {props.bootstrap.open_shift.cashier_name}
                </span>
              </div>
              <span className="text-slate-500 tabular-nums">
                عهدة: {formatEgp(props.bootstrap.open_shift.opening_float_piasters)}
              </span>
            </div>
          )}

          {/* Optional F&B Order Channel & Table Selector */}
          {kitchenMode ? (
            <div className="border-b border-slate-200 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                {(['takeaway', 'dine_in', 'delivery'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setOrderType(t)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                      orderType === t
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {ORDER_TYPE_AR[t]}
                  </button>
                ))}
                {orderType === 'dine_in' ? (
                  <select
                    value={selectedTableId}
                    onChange={(e) => setSelectedTableId(e.target.value)}
                    className="mr-auto rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-800"
                  >
                    <option value="">اختر الطاولة</option>
                    {props.bootstrap.tables.map((tbl) => (
                      <option key={tbl.id} value={tbl.id}>
                        {tbl.table_code} — {tbl.section_name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* NexCRM 4-digit Customer Lookup */}
          <div className="border-b border-slate-200 px-4 py-3">
            {attachedCustomer ? (
              <div className="flex items-center justify-between rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs">
                <div>
                  <span className="font-bold text-slate-900">{attachedCustomer.name}</span>
                  <span className="mr-2 text-slate-600 tabular-nums">{attachedCustomer.phone}</span>
                  {attachedCustomer.isVip ? (
                    <Badge tone="warning" className="mr-2">
                      VIP
                    </Badge>
                  ) : null}
                  <span className="mr-2 text-indigo-700 font-semibold tabular-nums">
                    نقاط: {attachedCustomer.points}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setAttachedCustomer(null)}
                  className="text-xs font-bold text-rose-600 hover:text-rose-700"
                >
                  إزالة
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={customerQuery}
                    onChange={(e) => setCustomerQuery(e.target.value)}
                    placeholder="ربط عميل بآخر 4 أرقام أو الاسم..."
                    className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs outline-none focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSearchCustomer()}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    بحث
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewCustomerOpen(true)}
                    title="إضافة عميل جديد"
                    className="rounded-lg border border-indigo-200 bg-indigo-50 p-1.5 text-indigo-700 hover:bg-indigo-100"
                  >
                    <UserPlus className="h-4 w-4" />
                  </button>
                </div>
                {customerMatches.length > 0 ? (
                  <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-1.5">
                    {customerMatches.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setAttachedCustomer({
                            id: m.id,
                            name: m.name,
                            phone: m.phone_display,
                            isVip: m.is_vip,
                            points: m.loyalty_points,
                          });
                          setCustomerMatches([]);
                        }}
                        className="flex w-full items-center justify-between rounded-md bg-white px-2.5 py-1.5 text-xs hover:bg-indigo-50"
                      >
                        <span className="font-bold text-slate-800">{m.name}</span>
                        <span className="text-slate-500 tabular-nums">{m.phone_display}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {/* Cart Items */}
          <div className="max-h-72 flex-1 divide-y divide-slate-100 overflow-y-auto px-4">
            {cart.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                اضغط على أي صنف لإضافته إلى الفاتورة
              </div>
            ) : (
              cart.map((line) => (
                <div key={line.item_id} className="py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold text-slate-900">{line.name}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-500 tabular-nums">
                        <span>{formatEgp(line.unit_price_piasters)} / وحدة</span>
                        {line.unit_price_piasters !== line.default_price_piasters ? (
                          <Badge tone="warning">سعر معدّل</Badge>
                        ) : null}
                      </div>
                    </div>
                    <span className="text-xs font-extrabold text-slate-900 tabular-nums">
                      {formatEgp(line.unit_price_piasters * line.quantity)}
                    </span>
                  </div>

                  <div className="mt-2 flex items-center justify-between">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setCart((prev) =>
                            prev
                              .map((c) =>
                                c.item_id === line.item_id
                                  ? { ...c, quantity: c.quantity - 1 }
                                  : c,
                              )
                              .filter((c) => c.quantity > 0),
                          )
                        }
                        className="rounded-md border border-slate-200 bg-slate-50 p-1 text-slate-600 hover:bg-slate-100"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-7 text-center text-xs font-bold text-slate-900 tabular-nums">
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setCart((prev) =>
                            prev.map((c) =>
                              c.item_id === line.item_id
                                ? { ...c, quantity: c.quantity + 1 }
                                : c,
                            ),
                          )
                        }
                        className="rounded-md border border-slate-200 bg-slate-50 p-1 text-slate-600 hover:bg-slate-100"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setPriceModalItem(line);
                          setOverridePriceEgp((line.unit_price_piasters / 100).toFixed(2));
                          setOverrideApproverId(approvers[0]?.id ?? '');
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Lock className="h-3 w-3 text-amber-600" />
                        <span>تعديل السعر</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setCart((prev) => prev.filter((c) => c.item_id !== line.item_id))
                        }
                        aria-label="حذف"
                        className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Totals & Payment Footer */}
          <div className="border-t border-slate-200 bg-slate-50 p-4 space-y-3">
            <div className="space-y-1 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>المجموع الفرعي</span>
                <span className="font-semibold tabular-nums">{formatEgp(subtotalPiasters)}</span>
              </div>
              <div className="flex items-center justify-between text-slate-600">
                <button
                  type="button"
                  disabled={cart.length === 0}
                  onClick={() => {
                    setDiscountApproverId(approvers[0]?.id ?? '');
                    setDiscountModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:text-indigo-700 disabled:opacity-40"
                >
                  <Percent className="h-3 w-3" />
                  <span>
                    {appliedDiscount
                      ? `خصم (${appliedDiscount.percent}%) — تعديل`
                      : 'إضافة خصم على الفاتورة'}
                  </span>
                </button>
                <span className="font-semibold text-rose-600 tabular-nums">
                  -{formatEgp(discountPiasters)}
                </span>
              </div>
              {serviceChargeEstimatePiasters > 0 ? (
                <div className="flex justify-between text-slate-600">
                  <span>تقدير خدمة الصالة (12%)</span>
                  <span className="font-semibold tabular-nums">
                    +{formatEgp(serviceChargeEstimatePiasters)}
                  </span>
                </div>
              ) : null}
              <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-extrabold text-slate-900">
                <span>الإجمالي المطلوب (شامل 14% VAT)</span>
                <span className="tabular-nums">{formatEgp(netTotalPiasters)}</span>
              </div>
            </div>

            {/* Payment Method Selector */}
            <div className="grid grid-cols-4 gap-1.5">
              {(
                [
                  { id: 'cash', label: 'كاش', icon: <Wallet className="h-3.5 w-3.5" /> },
                  { id: 'card', label: 'فيزا', icon: <CreditCard className="h-3.5 w-3.5" /> },
                  { id: 'wallet', label: 'محفظة', icon: <Wallet className="h-3.5 w-3.5" /> },
                  { id: 'instapay', label: 'إنستاباي', icon: <CreditCard className="h-3.5 w-3.5" /> },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPaymentMethod(m.id)}
                  className={`flex flex-col items-center justify-center gap-1 rounded-lg border py-2 text-[11px] font-bold transition-colors ${
                    paymentMethod === m.id
                      ? 'border-indigo-600 bg-indigo-600 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {m.icon}
                  <span>{m.label}</span>
                </button>
              ))}
            </div>

            {/* Quick Banknotes for Cash */}
            {paymentMethod === 'cash' && cart.length > 0 ? (
              <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCashTenderedEgp((netTotalPiasters / 100).toFixed(2))}
                    className="rounded-md bg-slate-900 px-2 py-1 text-[11px] font-bold text-white"
                  >
                    المبلغ بالضبط
                  </button>
                  {[100, 200, 500, 1000].map((note) => (
                    <button
                      key={note}
                      type="button"
                      onClick={() => setCashTenderedEgp(String(note))}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100 tabular-nums"
                    >
                      {note} ج.م
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-600">المدفوع:</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={cashTenderedEgp}
                      onChange={(e) => setCashTenderedEgp(e.target.value)}
                      placeholder={(netTotalPiasters / 100).toFixed(2)}
                      className="w-24 rounded-md border border-slate-300 px-2 py-1 text-xs font-bold tabular-nums outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="font-bold text-emerald-700 tabular-nums">
                    الباقي للعميل: {formatEgp(changePiasters)}
                  </div>
                </div>
              </div>
            ) : null}

            <button
              type="button"
              disabled={checkoutBusy || cart.length === 0 || !props.bootstrap.open_shift}
              onClick={() => void handleCheckout()}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-extrabold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>{checkoutBusy ? 'جاري تسجيل الفاتورة...' : 'إتمام البيع وإصدار الإيصال'}</span>
            </button>
          </div>
        </Card>
      </div>

      {/* Price Lock Override Modal */}
      <Modal
        open={priceModalItem !== null}
        title={`تعديل سعر: ${priceModalItem?.name ?? ''}`}
        subtitle="قفل الأسعار يحمي نشاطك: الكاشير لا يعدّل السعر بدون اعتماد + PIN المدير"
        onClose={() => setPriceModalItem(null)}
      >
        {priceModalItem ? (
          <form onSubmit={handleSavePriceOverride} className="space-y-3.5">
            <div className="rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600 flex justify-between">
              <span>متوسط التكلفة (الحد الأدنى):</span>
              <strong className="text-slate-900 tabular-nums">
                {formatEgp(Math.round(priceModalItem.avg_cost_milli_piasters / 1000))}
              </strong>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                السعر الجديد (ج.م)
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={overridePriceEgp}
                onChange={(e) => setOverridePriceEgp(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums outline-none focus:border-indigo-500"
                required
              />
            </div>

            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={allowBelowCost}
                onChange={(e) => setAllowBelowCost(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              <span>السماح بالبيع بأقل من التكلفة (يتطلب PIN المدير)</span>
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  المدير المعتمد
                </label>
                <select
                  value={overrideApproverId}
                  onChange={(e) => setOverrideApproverId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                >
                  {approvers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  PIN المدير
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  value={overridePin}
                  onChange={(e) => setOverridePin(e.target.value)}
                  placeholder="9988 أو 0000"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-center text-sm font-bold tracking-widest"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">سبب التعديل</label>
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                required
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPriceModalItem(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
              >
                تطبيق السعر
              </button>
            </div>
          </form>
        ) : null}
      </Modal>

      {/* Discount Modal */}
      <Modal
        open={discountModalOpen}
        title="تطبيق خصم على الفاتورة"
        onClose={() => setDiscountModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const pct = Number.parseFloat(discountPercent);
            if (!Number.isFinite(pct) || pct < 0 || pct > 100) return;
            if (pct === 0) {
              setAppliedDiscount(null);
            } else {
              setAppliedDiscount({
                percent: pct,
                approverId: discountApproverId || undefined,
                pin: discountPin.trim() || undefined,
                reason: discountReason.trim() || 'خصم على الفاتورة',
              });
            }
            setDiscountModalOpen(false);
          }}
          className="space-y-3.5"
        >
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              نسبة الخصم (%) — حد الكاشير بدون موافقة: {(props.user.max_order_discount_bps / 100).toFixed(0)}%
            </label>
            <input
              type="number"
              min="0"
              max="100"
              step="1"
              value={discountPercent}
              onChange={(e) => setDiscountPercent(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold tabular-nums"
              required
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                المدير المعتمد (عند تجاوز الحد)
              </label>
              <select
                value={discountApproverId}
                onChange={(e) => setDiscountApproverId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
              >
                {approvers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                PIN المدير (عند التجاوز)
              </label>
              <input
                type="password"
                inputMode="numeric"
                value={discountPin}
                onChange={(e) => setDiscountPin(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-center text-sm font-bold"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">سبب الخصم</label>
            <input
              type="text"
              value={discountReason}
              onChange={(e) => setDiscountReason(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setDiscountModalOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
            >
              تطبيق الخصم
            </button>
          </div>
        </form>
      </Modal>

      {/* Quick Add Customer Modal */}
      <Modal
        open={newCustomerOpen}
        title="إضافة عميل سريع (NexCRM)"
        onClose={() => setNewCustomerOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateQuickCustomer(e);
          }}
          className="space-y-3"
        >
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">اسم العميل</label>
            <input
              type="text"
              value={newCustName}
              onChange={(e) => setNewCustName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">رقم الموبايل</label>
            <input
              type="tel"
              value={newCustPhone}
              onChange={(e) => setNewCustPhone(e.target.value)}
              placeholder="010xxxxxxxx"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setNewCustomerOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
            >
              حفظ وربط بالفاتورة
            </button>
          </div>
        </form>
      </Modal>

      {/* Printable Thermal Receipt Modal */}
      <Modal
        open={receipt !== null}
        title="تم إصدار الفاتورة بنجاح"
        onClose={() => setReceipt(null)}
        maxWidth="max-w-sm"
      >
        {receipt ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs font-mono">
              <div className="border-b border-dashed border-slate-300 pb-2 text-center">
                <div className="text-sm font-extrabold text-slate-900">
                  {props.bootstrap.organization.name}
                </div>
                <div className="text-slate-600">{receipt.branchName}</div>
                <div className="mt-1 font-bold text-slate-800">فاتورة: {receipt.orderNumber}</div>
                <div className="text-[11px] text-slate-500">الكاشير: {receipt.cashierName}</div>
                {receipt.customerName ? (
                  <div className="text-[11px] text-slate-600">العميل: {receipt.customerName}</div>
                ) : null}
              </div>

              <div className="my-2.5 space-y-1.5 border-b border-dashed border-slate-300 pb-2.5">
                {receipt.items.map((it, idx) => (
                  <div key={idx} className="flex justify-between gap-2">
                    <span className="truncate font-semibold text-slate-800">
                      {it.quantity}× {it.name}
                    </span>
                    <span className="shrink-0 font-bold text-slate-900 tabular-nums">
                      {formatEgp(it.total)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="space-y-1 text-slate-700 tabular-nums">
                {receipt.discount > 0 ? (
                  <div className="flex justify-between">
                    <span>الخصم:</span>
                    <span>-{formatEgp(receipt.discount)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between text-sm font-extrabold text-slate-900">
                  <span>الإجمالي:</span>
                  <span>{formatEgp(receipt.total)}</span>
                </div>
                <div className="flex justify-between">
                  <span>الدفع ({PAYMENT_METHOD_AR[receipt.paymentMethod] ?? receipt.paymentMethod}):</span>
                  <span>{formatEgp(receipt.tendered)}</span>
                </div>
                {receipt.change > 0 ? (
                  <div className="flex justify-between font-bold text-emerald-700">
                    <span>الباقي:</span>
                    <span>{formatEgp(receipt.change)}</span>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="no-print flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                <Printer className="h-3.5 w-3.5" />
                <span>طباعة</span>
              </button>
              <button
                type="button"
                onClick={() => setReceipt(null)}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
              >
                فاتورة جديدة
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
