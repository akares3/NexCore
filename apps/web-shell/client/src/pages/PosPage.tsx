import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Barcode,
  CheckCircle2,
  ChefHat,
  CreditCard,
  Lock,
  MessageCircle,
  Minus,
  PauseCircle,
  Percent,
  PlayCircle,
  Plus,
  Printer,
  Search,
  ShoppingBag,
  Trash2,
  Truck,
  UserPlus,
  Wallet,
} from 'lucide-react';
import {
  matchPosShortcut,
  parseHeldCarts,
  serializeHeldCarts,
  type HeldCartEntry,
} from '@nexcore/ui';
import { PrintPortal, type PrintJobSpec, type PrintableOrderData } from '../components/PrintPortal';
import { Badge, Button, Card, EmptyState, Modal } from '../components/UiPrimitives';
import { callKernelAction } from '../lib/api';
import {
  formatEgp,
  formatPiastersInput,
  parseEgpToPiasters,
  translateError,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
import { buildHeldCartsStorageKey, computePosCartTotals } from '../lib/uxHelpers';
import { PluginSlotHost } from '../plugins/slot-registry';
import type {
  AuthUser,
  BootstrapData,
  CartItem,
  NavRoute,
  StockMatrixItem,
} from '../lib/types';

export { buildHeldCartsStorageKey, computePosCartTotals };

interface PendingPriceApproval {
  approverUserId: string;
  pin: string;
  reason: string;
  allowBelowCost: boolean;
}

export interface CartLineWithLock extends CartItem {
  approval?: PendingPriceApproval;
}

type PaymentMethodId = 'cash' | 'card' | 'wallet' | 'instapay';

interface SplitPaymentRow {
  id: string;
  method: PaymentMethodId;
  amountEgp: string;
}

const AUTO_PRINT_KEY = 'nexcore.pos.auto_print';

function readAutoPrintPref(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(AUTO_PRINT_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

function readHeldCartsFromStorage(storageKey: string): HeldCartEntry<CartLineWithLock>[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    return parseHeldCarts<CartLineWithLock>(window.localStorage.getItem(storageKey));
  } catch {
    return [];
  }
}

function writeHeldCartsToStorage(
  storageKey: string,
  entries: readonly HeldCartEntry<CartLineWithLock>[],
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(storageKey, serializeHeldCarts(entries));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function PosPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  onNavigate: (route: NavRoute) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { lang, t, tx } = useI18n();
  const barcodeInputRef = useRef<HTMLInputElement | null>(null);
  const deliveryPhoneRef = useRef<HTMLInputElement | null>(null);
  const deliveryNameRef = useRef<HTMLInputElement | null>(null);
  const deliveryAddressRef = useRef<HTMLInputElement | null>(null);
  const deliveryFeeRef = useRef<HTMLInputElement | null>(null);

  const [search, setSearch] = useState<string>('');
  const [barcodeInput, setBarcodeInput] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [cart, setCart] = useState<CartLineWithLock[]>([]);

  const [orderType, setOrderType] = useState<'takeaway' | 'dine_in' | 'delivery'>('takeaway');
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [deliveryPhone, setDeliveryPhone] = useState<string>('');
  const [deliveryName, setDeliveryName] = useState<string>('');
  const [deliveryAddress, setDeliveryAddress] = useState<string>('');
  const [deliveryFeeEgp, setDeliveryFeeEgp] = useState<string>('0');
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

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodId>('cash');
  const [cashTenderedEgp, setCashTenderedEgp] = useState<string>('');
  const [splitMode, setSplitMode] = useState<boolean>(false);
  const [splitPayments, setSplitPayments] = useState<SplitPaymentRow[]>([]);
  const [autoPrint, setAutoPrint] = useState<boolean>(readAutoPrintPref);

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

  // Open dine-in table order state
  interface ActiveOpenTableOrder {
    id: string;
    order_number: string;
    table_id: string;
    table_code: string;
    section_name: string;
    subtotal_piasters: number;
    discount_piasters: number;
    service_charge_piasters: number;
    tax_piasters: number;
    total_piasters: number;
    items: Array<{
      id: string;
      item_id: string;
      item_name: string;
      quantity: number;
      unit_price_piasters: number;
      line_total_piasters: number;
      modifiers?: string[];
      notes?: string | null;
      voided_at: string | null;
    }>;
  }
  const [activeOpenOrder, setActiveOpenOrder] = useState<ActiveOpenTableOrder | null>(null);
  const [loadingOpenOrder, setLoadingOpenOrder] = useState<boolean>(false);
  const [voidModalOpen, setVoidModalOpen] = useState<boolean>(false);
  const [voidOrderReason, setVoidOrderReason] = useState<string>('');
  const [voidOrderBusy, setVoidOrderBusy] = useState<boolean>(false);

  // Modifiers & Kitchen Note modals
  const [modifierModalItem, setModifierModalItem] = useState<StockMatrixItem | null>(null);
  const [selectedModIds, setSelectedModIds] = useState<string[]>([]);
  const [modalKitchenNote, setModalKitchenNote] = useState<string>('');
  const [noteModalLineKey, setNoteModalLineKey] = useState<string | null>(null);
  const [noteModalText, setNoteModalText] = useState<string>('');

  // Delivery phone auto-lookup matches
  const [deliveryMatches, setDeliveryMatches] = useState<
    Array<{ id: string; name: string; phone_display: string; address: string | null; is_vip: boolean; loyalty_points: number }>
  >([]);

  // Quick discount modal (supports both % and fixed EGP amount)
  const [discountModalOpen, setDiscountModalOpen] = useState<boolean>(false);
  const [discountMode, setDiscountMode] = useState<'percent' | 'amount'>('percent');
  const [discountPercent, setDiscountPercent] = useState<string>('0');
  const [discountAmountEgp, setDiscountAmountEgp] = useState<string>('0');
  const [discountApproverId, setDiscountApproverId] = useState<string>('');
  const [discountPin, setDiscountPin] = useState<string>('');
  const [discountReason, setDiscountReason] = useState<string>('خصم ترويجي للعميل');
  const [discountModalError, setDiscountModalError] = useState<string | null>(null);
  const [appliedDiscount, setAppliedDiscount] = useState<{
    type: 'percent' | 'amount';
    percent: number;
    amountPiasters: number;
    approverId?: string;
    pin?: string;
    reason: string;
  } | null>(null);

  // Quick customer add modal
  const [newCustomerOpen, setNewCustomerOpen] = useState<boolean>(false);
  const [newCustName, setNewCustName] = useState<string>('');
  const [newCustPhone, setNewCustPhone] = useState<string>('');

  // Checkout & isolated print portal
  const [checkoutBusy, setCheckoutBusy] = useState<boolean>(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [lastOrder, setLastOrder] = useState<{
    orderId: string;
    data: PrintableOrderData;
  } | null>(null);
  const [printJob, setPrintJob] = useState<PrintJobSpec | null>(null);

  // Intentional Smart Focus on desktop load (never forces touch mobile keyboard)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
      barcodeInputRef.current?.focus();
    }
  }, []);

  const toggleAutoPrint = (): void => {
    setAutoPrint((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(AUTO_PRINT_KEY, String(next));
        } catch {
          // ignore
        }
      }
      return next;
    });
  };

  const activeBranchId = props.bootstrap.active_branch_id;
  const heldStorageKey = buildHeldCartsStorageKey(activeBranchId, props.user.id);
  const [heldCarts, setHeldCarts] = useState<HeldCartEntry<CartLineWithLock>[]>(() =>
    readHeldCartsFromStorage(heldStorageKey),
  );

  useEffect(() => {
    if (!props.bootstrap.open_shift) {
      setHeldCarts([]);
      writeHeldCartsToStorage(heldStorageKey, []);
      return;
    }
    setHeldCarts(readHeldCartsFromStorage(heldStorageKey).slice(0, 10));
  }, [heldStorageKey, props.bootstrap.open_shift?.id]);

  const openShiftAgeHours = useMemo(() => {
    const openedAt = props.bootstrap.open_shift?.opened_at;
    if (!openedAt) return 0;
    const ms = Date.parse(openedAt);
    if (Number.isNaN(ms)) return 0;
    return (Date.now() - ms) / 3600000;
  }, [props.bootstrap.open_shift?.opened_at]);
  const isAgedOpenShift = Boolean(props.bootstrap.open_shift) && openShiftAgeHours >= 18;

  const activeBranch = props.bootstrap.branches.find((b) => b.id === activeBranchId);
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';
  const branchWarehouses = props.bootstrap.warehouses.filter((w) => w.branch_id === activeBranchId);
  const defaultPrepWh =
    branchWarehouses.find((w) => w.is_default_prep_warehouse === 1) ?? branchWarehouses[0];

  const kitchenMode = props.bootstrap.plugins.some(
    (p) => p.manifest.id === 'nexcore.plugin.nexkitchen' && p.is_enabled,
  );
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

  const makeCartLineKey = (itemId: string, modifierIds?: string[], notes?: string): string => {
    const sortedMods = [...(modifierIds ?? [])].sort().join(',');
    const cleanNote = (notes ?? '').trim();
    return `${itemId}|${sortedMods}|${cleanNote}`;
  };

  const getCartLineKey = (line: CartLineWithLock): string =>
    line.line_key ?? makeCartLineKey(line.item_id, line.modifier_ids, line.notes);

  const pushConfiguredItemToCart = (
    item: StockMatrixItem,
    opts?: {
      modifierIds?: string[];
      modifierNames?: string[];
      modifiersTotalPiasters?: number;
      notes?: string;
    },
  ): void => {
    const modIds = opts?.modifierIds ?? [];
    const modNames = opts?.modifierNames ?? [];
    const modTotal = opts?.modifiersTotalPiasters ?? 0;
    const cleanNote = (opts?.notes ?? '').trim();
    const key = makeCartLineKey(item.item_id, modIds, cleanNote);

    setCart((prev) => {
      const existing = prev.find((c) => getCartLineKey(c) === key);
      if (existing) {
        return prev.map((c) =>
          getCartLineKey(c) === key ? { ...c, quantity: c.quantity + 1 } : c,
        );
      }
      return [
        ...prev,
        {
          line_key: key,
          item_id: item.item_id,
          sku: item.sku,
          name: item.name,
          unit_price_piasters: item.sale_price_piasters,
          default_price_piasters: item.sale_price_piasters,
          avg_cost_milli_piasters: item.avg_cost_milli_piasters,
          quantity: 1,
          swatch: props.bootstrap.item_swatches[item.item_id],
          modifier_ids: modIds.length > 0 ? modIds : undefined,
          modifier_names: modNames.length > 0 ? modNames : undefined,
          modifiers_total_piasters: modTotal > 0 ? modTotal : undefined,
          notes: cleanNote || undefined,
        },
      ];
    });
  };

  const addItemToCart = (item: StockMatrixItem): void => {
    const meta = props.bootstrap.item_metadata[item.item_id];
    if (meta && !meta.is_available) {
      props.notify('error', `الصنف "${item.name}" موقوف حالياً (86) في هذا الفرع.`);
      return;
    }
    const groups = props.bootstrap.item_modifiers?.[item.item_id] ?? [];
    if (groups.length > 0) {
      setModifierModalItem(item);
      setSelectedModIds([]);
      setModalKitchenNote('');
      return;
    }
    pushConfiguredItemToCart(item);
  };

  const loadOpenTableOrder = useCallback(
    async (tableId: string, explicitOrderId?: string): Promise<void> => {
      const tbl = props.bootstrap.tables.find((tb) => tb.id === tableId);
      const targetOrderId = explicitOrderId ?? tbl?.current_order_id ?? null;
      if (!tbl && !targetOrderId) {
        setActiveOpenOrder(null);
        return;
      }
      setLoadingOpenOrder(true);
      try {
        const res = await callKernelAction<{
          orders: Array<{
            id: string;
            order_number: string;
            table_id?: string | null;
            table_code?: string | null;
            subtotal_piasters: number;
            discount_piasters: number;
            service_charge_piasters: number;
            tax_piasters: number;
            total_piasters: number;
            items: ActiveOpenTableOrder['items'];
          }>;
        }>({
          action: 'pos.order.list',
          payload: { branch_id: activeBranchId, status: 'open', limit: 100 },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        const found = targetOrderId
          ? res.orders.find((o) => o.id === targetOrderId)
          : res.orders.find((o) => o.table_id === tableId);
        if (!found) {
          setActiveOpenOrder(null);
          return;
        }
        setOrderType('dine_in');
        setSelectedTableId(tbl?.id ?? tableId);
        setActiveOpenOrder({
          id: found.id,
          order_number: found.order_number,
          table_id: tbl?.id ?? tableId,
          table_code: tbl?.table_code ?? found.table_code ?? tableId,
          section_name: tbl?.section_name ?? '',
          subtotal_piasters: found.subtotal_piasters,
          discount_piasters: found.discount_piasters,
          service_charge_piasters: found.service_charge_piasters,
          tax_piasters: found.tax_piasters,
          total_piasters: found.total_piasters,
          items: found.items.filter((it) => !it.voided_at),
        });
      } catch (err: unknown) {
        props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
      } finally {
        setLoadingOpenOrder(false);
      }
    },
    [props, activeBranchId, activeDeviceId, lang],
  );

  // Auto-load occupied table when arriving from KDS Floor Plan "Open in POS"
  useEffect(() => {
    if (typeof window === 'undefined' || !kitchenMode) return;
    try {
      const pendingTableId = window.sessionStorage.getItem('nexcore.pos.openTableId');
      if (pendingTableId) {
        window.sessionStorage.removeItem('nexcore.pos.openTableId');
        void loadOpenTableOrder(pendingTableId);
      }
    } catch {
      // ignore storage errors
    }
  }, [kitchenMode, loadOpenTableOrder]);

  const suppressDeliveryLookupRef = useRef<boolean>(false);

  // Debounced NexCRM lookup while typing delivery phone (3+ digits)
  const crmEnabled = props.bootstrap.plugins.some(
    (p) => p.manifest.id === 'nexcore.plugin.nexcrm' && p.is_enabled,
  );
  useEffect(() => {
    if (orderType !== 'delivery' || !crmEnabled) {
      setDeliveryMatches([]);
      return;
    }
    if (suppressDeliveryLookupRef.current) {
      suppressDeliveryLookupRef.current = false;
      setDeliveryMatches([]);
      return;
    }
    const digits = deliveryPhone.trim();
    if (digits.length < 3) {
      setDeliveryMatches([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void callKernelAction<{
        matches: Array<{
          customer_id: string;
          name: string;
          phone_display: string;
          address: string | null;
          is_vip: boolean;
          loyalty_points: number;
        }>;
      }>({
        action: 'crm.customer.lookup',
        payload: { query: digits },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      })
        .then((res) => {
          setDeliveryMatches(
            res.matches.slice(0, 5).map((m) => ({
              id: m.customer_id,
              name: m.name,
              phone_display: m.phone_display,
              address: m.address ?? null,
              is_vip: m.is_vip,
              loyalty_points: m.loyalty_points,
            })),
          );
        })
        .catch(() => setDeliveryMatches([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [orderType, deliveryPhone, crmEnabled, props.user.id, activeDeviceId]);

  const handleBarcodeSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const code = barcodeInput.trim();
    if (!code) {
      if (!checkoutBusy && cart.length > 0 && props.bootstrap.open_shift) {
        void handleCheckout();
      }
      return;
    }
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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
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

    const chosenApproverId = overrideApproverId || approvers[0]?.id || props.user.id;

    setCart((prev) =>
      prev.map((c) =>
        getCartLineKey(c) === getCartLineKey(priceModalItem)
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

  const handleHoldCurrentCart = useCallback((): void => {
    if (!props.bootstrap.open_shift) {
      props.notify('error', tx('افتح وردية أولاً لتعليق الفواتير.', 'Open a shift before holding carts.'));
      return;
    }
    if (cart.length === 0) {
      props.notify('info', 'السلة فارغة — أضف أصنافاً أولاً لتعليق الفاتورة.');
      return;
    }
    if (heldCarts.length >= 10) {
      props.notify('error', tx('الحد الأقصى 10 فواتير معلقة بالوردية.', 'Max 10 held carts reached.'));
      return;
    }
    const entry: HeldCartEntry<CartLineWithLock> = {
      id: `hold_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      label: attachedCustomer
        ? `${attachedCustomer.name} (${cart.length} أصناف)`
        : `فاتورة معلقة (${cart.length} أصناف)`,
      heldAt: new Date().toISOString(),
      branchId: activeBranchId,
      userId: props.user.id,
      items: cart,
      customerId: attachedCustomer?.id,
      notes: attachedCustomer ? `${attachedCustomer.name}|${attachedCustomer.phone}` : undefined,
    };
    const next = [entry, ...heldCarts].slice(0, 10);
    setHeldCarts(next);
    writeHeldCartsToStorage(heldStorageKey, next);
    setCart([]);
    setAppliedDiscount(null);
    setCashTenderedEgp('');
    setAttachedCustomer(null);
    props.notify('info', `تم تعليق الفاتورة محلياً (${entry.label}).`);
  }, [cart, attachedCustomer, activeBranchId, props, heldCarts, heldStorageKey]);

  const handleResumeHeldCart = (entry: HeldCartEntry<CartLineWithLock>): void => {
    setCart(entry.items);
    if (entry.customerId && entry.notes) {
      const [custName, custPhone] = entry.notes.split('|');
      setAttachedCustomer({
        id: entry.customerId,
        name: custName ?? 'عميل',
        phone: custPhone ?? '',
        isVip: false,
        points: 0,
      });
    }
    const remaining = heldCarts.filter((h) => h.id !== entry.id);
    setHeldCarts(remaining);
    writeHeldCartsToStorage(heldStorageKey, remaining);
    props.notify('success', `تم استرجاع الفاتورة المعلقة (${entry.label}).`);
  };

  const handleDiscardHeldCart = (holdId: string): void => {
    const remaining = heldCarts.filter((h) => h.id !== holdId);
    setHeldCarts(remaining);
    writeHeldCartsToStorage(heldStorageKey, remaining);
  };

  const itemVatMap: Record<string, number> = {};
  for (const [id, meta] of Object.entries(props.bootstrap.item_metadata)) {
    itemVatMap[id] = meta.vat_applicable;
  }

  const {
    subtotalPiasters,
    discountPiasters,
    serviceChargeEstimatePiasters,
    taxEstimatePiasters,
    netTotalPiasters,
  } = computePosCartTotals({
    cart,
    discountPercent: appliedDiscount?.type === 'percent' ? appliedDiscount.percent : 0,
    discountAmountPiasters: appliedDiscount?.type === 'amount' ? appliedDiscount.amountPiasters : 0,
    kitchenMode,
    orderType,
    taxPolicy: props.bootstrap.tax_policy,
    itemVatMap,
  });

  const combinedBaseSubtotal = (activeOpenOrder?.subtotal_piasters ?? 0) + subtotalPiasters;
  const cashierMaxDiscountBps = Math.max(0, props.user.max_order_discount_bps ?? 0);
  const shiftMaxDiscountPiasters = activeBranch?.cashier_max_shift_discount_piasters ?? 0;
  const shiftUsedDiscountPiasters = props.bootstrap.open_shift?.used_discount_piasters ?? 0;
  const remainingShiftDiscountPiasters = Math.max(
    0,
    shiftMaxDiscountPiasters - shiftUsedDiscountPiasters,
  );
  const modalDiscPct = Number.parseFloat(discountPercent) || 0;
  const modalDiscAmountPiasters = parseEgpToPiasters(discountAmountEgp);
  const modalDiscPiasters =
    discountMode === 'amount'
      ? Math.min(modalDiscAmountPiasters, combinedBaseSubtotal)
      : Math.round((combinedBaseSubtotal * Math.round(Math.max(0, Math.min(100, modalDiscPct)) * 100)) / 10000);
  const modalDiscBps =
    discountMode === 'amount'
      ? combinedBaseSubtotal > 0
        ? Math.round((modalDiscPiasters * 10000) / combinedBaseSubtotal)
        : 0
      : Math.round(Math.max(0, Math.min(100, modalDiscPct)) * 100);
  const isPrivilegedRole =
    props.user.role_code === 'owner' || props.user.role_code === 'manager';
  const discountNeedsApproval =
    !isPrivilegedRole &&
    modalDiscPiasters > 0 &&
    (modalDiscBps > cashierMaxDiscountBps || modalDiscPiasters > remainingShiftDiscountPiasters);

  const hasPrepItems =
    kitchenMode &&
    cart.some((c) => {
      const st = props.bootstrap.item_metadata[c.item_id]?.prep_station;
      return st === 'bar' || st === 'kitchen';
    });

  const deliveryFeePiasters =
    orderType === 'delivery' ? parseEgpToPiasters(deliveryFeeEgp) : 0;
  const grandTotalPiasters =
    (activeOpenOrder ? activeOpenOrder.total_piasters + netTotalPiasters : netTotalPiasters) +
    deliveryFeePiasters;

  const splitAllocatedPiasters = splitPayments.reduce(
    (sum, r) => sum + parseEgpToPiasters(r.amountEgp),
    0,
  );
  const splitRemainingPiasters = Math.max(0, grandTotalPiasters - splitAllocatedPiasters);

  const handleAddSplitMethod = (method: PaymentMethodId): void => {
    const remaining = Math.max(0, grandTotalPiasters - splitAllocatedPiasters);
    setSplitPayments((prev) => [
      ...prev,
      {
        id: `sp_${Date.now()}_${prev.length}`,
        method,
        amountEgp: formatPiastersInput(remaining),
      },
    ]);
  };

  const tenderedPiasters =
    cashTenderedEgp.trim() !== '' ? parseEgpToPiasters(cashTenderedEgp) : grandTotalPiasters;
  const changePiasters =
    !splitMode && paymentMethod === 'cash' && tenderedPiasters > grandTotalPiasters
      ? tenderedPiasters - grandTotalPiasters
      : 0;

  const triggerAuditedReprint = useCallback(
    (templateId: string): void => {
      if (!lastOrder) return;
      void callKernelAction({
        action: 'pos.print.reprint',
        payload: {
          order_id: lastOrder.orderId,
          job_type: templateId === 'thermal_80_kitchen' ? 'kitchen_ticket' : 'customer_receipt',
          reason: 'إعادة طباعة من شاشة الكاشير',
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      }).catch(() => undefined);
      setPrintJob({
        templateId,
        order: { ...lastOrder.data, is_reprint: true },
      });
    },
    [lastOrder, props.user.id, activeDeviceId],
  );

  const handleCheckout = useCallback(async (): Promise<void> => {
    const openShift = props.bootstrap.open_shift;
    if (!openShift) {
      props.notify('error', tx('افتح الوردية أولاً لإتمام البيع.', 'Open a shift first.'));
      return;
    }
    if (cart.length === 0 && !activeOpenOrder) {
      props.notify('error', tx('السلة فارغة — أضف أصنافاً أولاً.', 'Cart is empty.'));
      return;
    }
    if (!splitMode && paymentMethod === 'cash' && tenderedPiasters < grandTotalPiasters) {
      props.notify('error', tx('المبلغ المدفوع أقل من الإجمالي.', 'Tendered amount is less than total.'));
      return;
    }
    if (splitMode) {
      const validRows = splitPayments.filter((r) => parseEgpToPiasters(r.amountEgp) > 0);
      if (validRows.length === 0) {
        props.notify('error', tx('أضف وسيلة دفع واحدة على الأقل.', 'Add at least one payment.'));
        return;
      }
      if (splitAllocatedPiasters < grandTotalPiasters) {
        props.notify('error', tx('مجموع الدفع المجزأ أقل من الإجمالي.', 'Split payment total is below order total.'));
        return;
      }
    }

    setCheckoutBusy(true);
    setCheckoutError(null);
    let createdOrderId: string | null = activeOpenOrder?.id ?? null;
    try {
      const effectiveOrderType: 'takeaway' | 'dine_in' | 'delivery' =
        activeOpenOrder ? 'dine_in' : orderType === 'dine_in' && !kitchenMode ? 'takeaway' : orderType;

      // Auto-save/update delivery customer in NexCRM when phone & name are provided
      let resolvedCustomerId = attachedCustomer?.id;
      if (
        effectiveOrderType === 'delivery' &&
        crmEnabled &&
        deliveryPhone.trim().length >= 6 &&
        deliveryName.trim().length > 0
      ) {
        try {
          const savedCust = await callKernelAction<{ customer_id: string }>({
            action: 'crm.customer.upsert',
            payload: {
              name: deliveryName.trim(),
              phone: deliveryPhone.trim(),
              address: deliveryAddress.trim() || undefined,
            },
            actorId: props.user.id,
            deviceId: activeDeviceId,
          });
          resolvedCustomerId = savedCust.customer_id;
        } catch {
          // Never block checkout if customer auto-save fails
        }
      }

      // 1. Reuse Active Open Table Order OR Create New Order
      let targetOrderId = activeOpenOrder?.id ?? '';
      let targetOrderNumber = activeOpenOrder?.order_number ?? '';
      let latestTotal = activeOpenOrder?.total_piasters ?? 0;

      if (!targetOrderId) {
        const createdOrder = await callKernelAction<{
          order_id: string;
          order_number: string;
        }>({
          action: 'pos.order.create',
          payload: {
            branch_id: activeBranchId,
            shift_id: openShift.id,
            order_type: effectiveOrderType,
            table_id: effectiveOrderType === 'dine_in' && selectedTableId ? selectedTableId : undefined,
            customer_id: resolvedCustomerId,
            customer_name:
              effectiveOrderType === 'delivery' && deliveryName.trim()
                ? deliveryName.trim()
                : attachedCustomer?.name,
            customer_phone:
              effectiveOrderType === 'delivery' && deliveryPhone.trim()
                ? deliveryPhone.trim()
                : attachedCustomer?.phone,
            delivery_address:
              effectiveOrderType === 'delivery' && deliveryAddress.trim()
                ? deliveryAddress.trim()
                : undefined,
            delivery_fee_piasters: effectiveOrderType === 'delivery' ? deliveryFeePiasters : 0,
            device_id: activeDeviceId,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        targetOrderId = createdOrder.order_id;
        targetOrderNumber = createdOrder.order_number;
        createdOrderId = targetOrderId;
      }

      // 2. Add New Items (if any) with modifiers & kitchen notes
      if (cart.length > 0) {
        const addRes = await callKernelAction<{
          added_order_item_ids: string[];
          total_piasters: number;
        }>({
          action: 'pos.order.addItems',
          payload: {
            order_id: targetOrderId,
            items: cart.map((c) => ({
              item_id: c.item_id,
              quantity: c.quantity,
              ...(c.modifier_ids && c.modifier_ids.length > 0 ? { modifier_ids: c.modifier_ids } : {}),
              ...(c.notes ? { notes: c.notes } : {}),
            })),
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });

        latestTotal = addRes.total_piasters;

        // 2b. Auto-dispatch KDS kitchen/bar tickets on checkout when NexKitchen is enabled
        if (kitchenMode) {
          const prepOrderItemIds = cart
            .map((c, idx) => {
              const st = props.bootstrap.item_metadata[c.item_id]?.prep_station;
              return st === 'bar' || st === 'kitchen' ? addRes.added_order_item_ids[idx] : undefined;
            })
            .filter((id): id is string => Boolean(id));
          if (prepOrderItemIds.length > 0) {
            await callKernelAction({
              action: 'pos.order.fireItems',
              payload: {
                order_id: targetOrderId,
                order_item_ids: prepOrderItemIds,
              },
              actorId: props.user.id,
              deviceId: activeDeviceId,
            });
          }
        }

        // 3. Apply per-line Price Lock overrides cleanly via protected Kernel action
        for (let i = 0; i < cart.length; i += 1) {
          const line = cart[i];
          const orderItemId = addRes.added_order_item_ids[i];
          if (!line || !orderItemId) continue;
          if (line.unit_price_piasters !== line.default_price_piasters) {
            const ov = await callKernelAction<{ total_piasters: number }>({
              action: 'pos.order.overrideItemPrice',
              payload: {
                order_id: targetOrderId,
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
      }

      // 4. Apply Order Discount if configured (supports percent OR fixed EGP amount)
      if (appliedDiscount && (appliedDiscount.percent > 0 || appliedDiscount.amountPiasters > 0)) {
        const discRes = await callKernelAction<{ total_piasters: number }>({
          action: 'pos.order.applyDiscount',
          payload: {
            order_id: targetOrderId,
            discount_type: appliedDiscount.type,
            value:
              appliedDiscount.type === 'amount'
                ? appliedDiscount.amountPiasters
                : Math.round(appliedDiscount.percent * 100),
            reason: appliedDiscount.reason,
            approved_by: appliedDiscount.approverId,
            approver_pin: appliedDiscount.pin,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        latestTotal = discRes.total_piasters;
      }

      // 5. Pay & Complete (supports single OR split payments!)
      const effectiveCashTendered =
        cashTenderedEgp.trim() !== '' ? tenderedPiasters : latestTotal;
      const paymentsPayload = splitMode
        ? splitPayments
            .filter((r) => parseEgpToPiasters(r.amountEgp) > 0)
            .map((r) => {
              const amt = parseEgpToPiasters(r.amountEgp);
              return {
                payment_method: r.method,
                amount_piasters: amt,
                cash_tendered_piasters: r.method === 'cash' ? amt : undefined,
                change_piasters: 0,
              };
            })
        : [
            {
              payment_method: paymentMethod,
              amount_piasters: latestTotal,
              cash_tendered_piasters: paymentMethod === 'cash' ? effectiveCashTendered : undefined,
              change_piasters:
                paymentMethod === 'cash' ? Math.max(0, effectiveCashTendered - latestTotal) : 0,
            },
          ];

      await callKernelAction({
        action: 'pos.order.payAndComplete',
        payload: {
          order_id: targetOrderId,
          payments: paymentsPayload,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });

      const tableObj = props.bootstrap.tables.find((tbl) => tbl.id === selectedTableId);
      const mergedItems = [
        ...(activeOpenOrder?.items ?? []).map((it) => ({
          item_name: it.item_name,
          quantity: it.quantity,
          unit_price_piasters: it.unit_price_piasters,
          line_total_piasters: it.line_total_piasters,
          modifiers: it.modifiers,
          notes: it.notes,
        })),
        ...cart.map((c) => ({
          item_name: c.name,
          quantity: c.quantity,
          unit_price_piasters: c.unit_price_piasters + (c.modifiers_total_piasters ?? 0),
          line_total_piasters: (c.unit_price_piasters + (c.modifiers_total_piasters ?? 0)) * c.quantity,
          modifiers: c.modifier_names,
          notes: c.notes,
        })),
      ];
      const mergedSub = (activeOpenOrder?.subtotal_piasters ?? 0) + subtotalPiasters;
      const mergedDisc = (activeOpenOrder?.discount_piasters ?? 0) + discountPiasters;
      const mergedSvc = (activeOpenOrder?.service_charge_piasters ?? 0) + serviceChargeEstimatePiasters;
      const printableOrder: PrintableOrderData = {
        order_number: targetOrderNumber,
        order_type: effectiveOrderType,
        status: 'completed',
        created_at: new Date().toISOString(),
        cashier_name: props.user.name,
        table_code: activeOpenOrder?.table_code ?? tableObj?.table_code ?? null,
        customer_name:
          effectiveOrderType === 'delivery' && deliveryName.trim()
            ? deliveryName.trim()
            : attachedCustomer?.name ?? null,
        customer_phone:
          effectiveOrderType === 'delivery' && deliveryPhone.trim()
            ? deliveryPhone.trim()
            : attachedCustomer?.phone ?? null,
        customer_address:
          effectiveOrderType === 'delivery' && deliveryAddress.trim()
            ? deliveryAddress.trim()
            : null,
        subtotal_piasters: mergedSub,
        discount_piasters: mergedDisc,
        service_charge_piasters: mergedSvc,
        delivery_fee_piasters: effectiveOrderType === 'delivery' ? deliveryFeePiasters : 0,
        tax_piasters: Math.max(
          0,
          latestTotal -
            mergedSub +
            mergedDisc -
            mergedSvc -
            (effectiveOrderType === 'delivery' ? deliveryFeePiasters : 0),
        ),
        total_piasters: latestTotal,
        paid_piasters: latestTotal,
        items: mergedItems,
        payments: paymentsPayload,
      };

      setLastOrder({ orderId: targetOrderId, data: printableOrder });

      if (autoPrint) {
        setPrintJob({
          templateId:
            effectiveOrderType === 'delivery' ? 'thermal_80_delivery' : 'thermal_80_customer',
          order: printableOrder,
        });
      }

      // Reset cart immediately for zero-friction rush-hour speed!
      setActiveOpenOrder(null);
      setCart([]);
      setAppliedDiscount(null);
      setCashTenderedEgp('');
      setSplitMode(false);
      setSplitPayments([]);
      setAttachedCustomer(null);
      setDeliveryPhone('');
      setDeliveryName('');
      setDeliveryAddress('');
      setDeliveryMatches([]);
      setDeliveryFeeEgp('0');

      props.notify(
        'success',
        tx(
          `تم إتمام الفاتورة ${targetOrderNumber}`,
          `Invoice ${targetOrderNumber} completed`,
        ),
      );
      await props.onRefresh();
      setCheckoutError(null);
      if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
        barcodeInputRef.current?.focus();
      }
    } catch (err: unknown) {
      const msg = translateError(err instanceof Error ? err.message : String(err), lang);
      setCheckoutError(createdOrderId ? `${msg}` : msg);
      props.notify('error', msg);
    } finally {
      setCheckoutBusy(false);
    }
  }, [
    props,
    cart,
    activeOpenOrder,
    crmEnabled,
    splitMode,
    splitPayments,
    splitAllocatedPiasters,
    paymentMethod,
    tenderedPiasters,
    grandTotalPiasters,
    activeBranchId,
    kitchenMode,
    orderType,
    selectedTableId,
    attachedCustomer,
    deliveryName,
    deliveryPhone,
    deliveryAddress,
    deliveryFeePiasters,
    activeDeviceId,
    appliedDiscount,
    cashTenderedEgp,
    subtotalPiasters,
    discountPiasters,
    serviceChargeEstimatePiasters,
    autoPrint,
    lang,
    tx,
  ]);

  const handleSendToKitchen = useCallback(async (): Promise<void> => {
    const openShift = props.bootstrap.open_shift;
    if (!openShift) {
      props.notify('error', tx('افتح الوردية أولاً.', 'Open a shift first.'));
      return;
    }
    if (!kitchenMode || cart.length === 0) {
      return;
    }
    setCheckoutBusy(true);
    setCheckoutError(null);
    try {
      const effectiveOrderType: 'takeaway' | 'dine_in' | 'delivery' =
        activeOpenOrder ? 'dine_in' : orderType === 'dine_in' || orderType === 'delivery' ? orderType : 'takeaway';

      let targetOrderId = activeOpenOrder?.id ?? '';
      let targetOrderNumber = activeOpenOrder?.order_number ?? '';

      if (!targetOrderId) {
        const createdOrder = await callKernelAction<{
          order_id: string;
          order_number: string;
        }>({
          action: 'pos.order.create',
          payload: {
            branch_id: activeBranchId,
            shift_id: openShift.id,
            order_type: effectiveOrderType,
            table_id: effectiveOrderType === 'dine_in' && selectedTableId ? selectedTableId : undefined,
            customer_id: attachedCustomer?.id,
            device_id: activeDeviceId,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
        targetOrderId = createdOrder.order_id;
        targetOrderNumber = createdOrder.order_number;
      }

      const addRes = await callKernelAction<{
        added_order_item_ids: string[];
      }>({
        action: 'pos.order.addItems',
        payload: {
          order_id: targetOrderId,
          items: cart.map((c) => ({
            item_id: c.item_id,
            quantity: c.quantity,
            ...(c.modifier_ids && c.modifier_ids.length > 0 ? { modifier_ids: c.modifier_ids } : {}),
            ...(c.notes ? { notes: c.notes } : {}),
          })),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });

      const prepIds = cart
        .map((c, idx) => {
          const st = props.bootstrap.item_metadata[c.item_id]?.prep_station;
          return st === 'bar' || st === 'kitchen' ? addRes.added_order_item_ids[idx] : undefined;
        })
        .filter((id): id is string => Boolean(id));

      if (prepIds.length > 0) {
        await callKernelAction({
          action: 'pos.order.fireItems',
          payload: {
            order_id: targetOrderId,
            order_item_ids: prepIds,
          },
          actorId: props.user.id,
          deviceId: activeDeviceId,
        });
      }

      const reloadTableId = activeOpenOrder?.table_id ?? (effectiveOrderType === 'dine_in' ? selectedTableId : '');
      setCart([]);
      setAppliedDiscount(null);
      props.notify(
        'success',
        tx(
          `تم إرسال الطلب ${targetOrderNumber} إلى شاشة المطبخ`,
          `Order ${targetOrderNumber} sent to kitchen`,
        ),
      );
      await props.onRefresh();
      if (reloadTableId) {
        await loadOpenTableOrder(reloadTableId, targetOrderId);
      }
    } catch (err: unknown) {
      const msg = translateError(err instanceof Error ? err.message : String(err), lang);
      setCheckoutError(msg);
      props.notify('error', msg);
    } finally {
      setCheckoutBusy(false);
    }
  }, [
    props,
    kitchenMode,
    activeOpenOrder,
    orderType,
    activeBranchId,
    selectedTableId,
    attachedCustomer,
    activeDeviceId,
    cart,
    tx,
    lang,
    loadOpenTableOrder,
  ]);

  const handlePrintPreCheck = (): void => {
    if (!activeOpenOrder) return;
    const mergedItems = [
      ...activeOpenOrder.items.map((it) => ({
        item_name: it.item_name,
        quantity: it.quantity,
        unit_price_piasters: it.unit_price_piasters,
        line_total_piasters: it.line_total_piasters,
        modifiers: it.modifiers,
        notes: it.notes,
      })),
      ...cart.map((c) => ({
        item_name: c.name,
        quantity: c.quantity,
        unit_price_piasters: c.unit_price_piasters + (c.modifiers_total_piasters ?? 0),
        line_total_piasters: (c.unit_price_piasters + (c.modifiers_total_piasters ?? 0)) * c.quantity,
        modifiers: c.modifier_names,
        notes: c.notes,
      })),
    ];
    setPrintJob({
      templateId: 'thermal_80_customer',
      order: {
        order_number: activeOpenOrder.order_number,
        order_type: 'dine_in',
        status: 'open',
        created_at: new Date().toISOString(),
        cashier_name: props.user.name,
        table_code: activeOpenOrder.table_code,
        subtotal_piasters: activeOpenOrder.subtotal_piasters + subtotalPiasters,
        discount_piasters: activeOpenOrder.discount_piasters + discountPiasters,
        service_charge_piasters: activeOpenOrder.service_charge_piasters + serviceChargeEstimatePiasters,
        tax_piasters: activeOpenOrder.tax_piasters + taxEstimatePiasters,
        total_piasters: grandTotalPiasters,
        items: mergedItems,
        is_precheck: true,
      },
    });
  };

  const handleVoidActiveOpenOrder = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!activeOpenOrder) return;
    const reason = voidOrderReason.trim();
    if (!reason) {
      props.notify('error', tx('اكتب سبب إلغاء الطلب أولاً.', 'Enter cancellation reason first.'));
      return;
    }
    setVoidOrderBusy(true);
    try {
      await callKernelAction({
        action: 'pos.order.voidOrder',
        payload: {
          order_id: activeOpenOrder.id,
          reason,
          approved_by_user_id: props.user.id,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setVoidModalOpen(false);
      setVoidOrderReason('');
      setActiveOpenOrder(null);
      setCart([]);
      setAppliedDiscount(null);
      props.notify('success', tx('تم إلغاء الطلب وتحرير الطاولة بنجاح.', 'Open order cancelled cleanly.'));
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateError(err instanceof Error ? err.message : String(err), lang));
    } finally {
      setVoidOrderBusy(false);
    }
  };

  // POS Keyboard Shortcuts (F2, F4, F9, Ctrl+Enter, Ctrl+P, Esc)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        if (!checkoutBusy && cart.length > 0 && props.bootstrap.open_shift) {
          void handleCheckout();
        }
        return;
      }

      if ((event.ctrlKey || event.metaKey) && (event.code === 'KeyP' || event.key.toLowerCase() === 'p')) {
        if (lastOrder) {
          event.preventDefault();
          triggerAuditedReprint(
            lastOrder.data.order_type === 'delivery'
              ? 'thermal_80_delivery'
              : 'thermal_80_customer',
          );
        }
        return;
      }

      const action = matchPosShortcut(event.key);
      if (!action) return;

      if (action === 'focus_barcode') {
        event.preventDefault();
        barcodeInputRef.current?.focus();
        return;
      }

      if (action === 'hold_cart') {
        event.preventDefault();
        handleHoldCurrentCart();
        return;
      }

      if (action === 'checkout') {
        event.preventDefault();
        if (!checkoutBusy && cart.length > 0 && props.bootstrap.open_shift) {
          void handleCheckout();
        }
        return;
      }

      if (action === 'clear_or_close') {
        if (newCustomerOpen) {
          setNewCustomerOpen(false);
        } else if (discountModalOpen) {
          setDiscountModalOpen(false);
        } else if (priceModalItem) {
          setPriceModalItem(null);
        } else {
          setSearch('');
          setBarcodeInput('');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleHoldCurrentCart,
    handleCheckout,
    checkoutBusy,
    cart.length,
    props.bootstrap.open_shift,
    lastOrder,
    triggerAuditedReprint,
    newCustomerOpen,
    discountModalOpen,
    priceModalItem,
  ]);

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
        description="أضف منتجاتك أولاً في شاشة المنتجات ليظهر المخزون جاهزاً للبيع هنا."
        action={
          <Button type="button" variant="primary" onClick={() => props.onNavigate('catalog')}>
            الانتقال لإضافة المنتجات
          </Button>
        }
      />
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-12">
      {/* Main Products Side (7 cols) */}
      <div className="space-y-4 lg:col-span-7">
        {/* Search, Barcode & Keyboard Shortcuts Strip */}
        <Card className="p-[var(--card-pad)]">
          <div className="grid gap-[var(--touch-gap)] sm:grid-cols-2">
            <form
              onSubmit={(e) => {
                void handleBarcodeSubmit(e);
              }}
              className="flex min-h-[var(--control-height)] items-center gap-2 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3"
            >
              <Barcode className="h-4 w-4 shrink-0 text-[var(--ink-primary)]" aria-hidden="true" />
              <input
                ref={barcodeInputRef}
                type="text"
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                placeholder={tx('امسح الباركود أو اكتب SKU (F2)...', 'Scan barcode or SKU (F2)...')}
                aria-label={tx('إدخال الباركود أو كود الصنف', 'Barcode or SKU input')}
                className="w-full bg-transparent text-xs font-medium text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none tabular-nums"
              />
            </form>

            <div className="flex min-h-[var(--control-height)] items-center gap-2 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3">
              <Search className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tx('بحث باسم المنتج أو الكود...', 'Search item or code...')}
                aria-label={tx('بحث في أصناف الكاشير', 'Search POS items')}
                className="w-full bg-transparent text-xs font-medium text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none"
              />
            </div>
          </div>

          {/* Category Tabs */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`min-h-[var(--control-height)] rounded-[var(--radius-control)] border px-3 py-1 text-xs font-semibold transition-colors ${
                  selectedCategory === 'all'
                    ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                    : 'border-[var(--outline-strong)] bg-[var(--surface-base)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                كل المنتجات
              </button>
              {props.bootstrap.categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`min-h-[var(--control-height)] rounded-[var(--radius-control)] border px-3 py-1 text-xs font-semibold transition-colors ${
                    selectedCategory === cat.id
                      ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                      : 'border-[var(--outline-strong)] bg-[var(--surface-base)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>

            <div className="hidden items-center gap-2 text-[11px] text-[var(--ink-muted)] sm:flex">
              <span>F2 باركود</span>
              <span>·</span>
              <span>F4 تعليق</span>
              <span>·</span>
              <span>F9 إتمام</span>
              <span>·</span>
              <span>Esc مسح</span>
            </div>
          </div>
        </Card>

        {/* Plugin POS Toolbar Widgets Slot Host */}
        <PluginSlotHost
          slotKind="pos_toolbar"
          context={{
            bootstrap: props.bootstrap,
            user: props.user,
            onNavigate: (target) => props.onNavigate(typeof target === 'string' ? target : target.route),
            onRefresh: props.onRefresh,
            notify: props.notify,
            onSelectCustomer: (cust) => setAttachedCustomer(cust),
          }}
        />

        {/* Held / Parked Carts Resume Strip */}
        {heldCarts.length > 0 ? (
          <Card className="border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[var(--tone-warning-ink)]">
              <PauseCircle className="h-4 w-4" aria-hidden="true" />
              <span>
                {tx(
                  `فواتير معلّقة محلياً (${heldCarts.length}) — اضغط للاسترجاع:`,
                  `Held Carts (${heldCarts.length}) — Click to Resume:`,
                )}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {heldCarts.map((hc) => (
                <div
                  key={hc.id}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => handleResumeHeldCart(hc)}
                    className="inline-flex min-h-[32px] items-center gap-1 font-bold text-[var(--ink-primary)] hover:opacity-80"
                  >
                    <PlayCircle className="h-3.5 w-3.5 text-[var(--tone-success-ink)]" aria-hidden="true" />
                    <span>{hc.label}</span>
                  </button>
                  <button
                    type="button"
                    aria-label="حذف الفاتورة المعلقة"
                    onClick={() => handleDiscardHeldCart(hc.id)}
                    className="rounded p-1 text-[var(--ink-muted)] hover:text-[var(--tone-danger-ink)]"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          </Card>
        ) : null}

        {/* Visual Product Cards Grid */}
        <div className="grid gap-[var(--touch-gap)] sm:grid-cols-2 lg:grid-cols-3">
          {filteredItems.map((item) => {
            const onHand = getBranchStock(item);
            const meta = props.bootstrap.item_metadata[item.item_id];
            const isAvailable = meta ? meta.is_available : true;
            const swatch = props.bootstrap.item_swatches[item.item_id] ?? '#171717';
            const catName =
              props.bootstrap.categories.find((c) => c.id === item.category_id)?.name ?? 'عام';

            return (
              <button
                key={item.item_id}
                type="button"
                disabled={!isAvailable}
                onClick={() => addItemToCart(item)}
                className={`group flex min-h-[112px] flex-col justify-between overflow-hidden rounded-[var(--radius-card)] border bg-[var(--surface-base)] text-right shadow-[var(--elevation-sm)] transition-all ${
                  isAvailable
                    ? 'border-[var(--outline-subtle)] hover:-translate-y-0.5 hover:border-[var(--outline-strong)] hover:shadow-[var(--elevation-md)]'
                    : 'cursor-not-allowed border-[var(--outline-subtle)] opacity-55'
                }`}
              >
                <div className="h-1.5 w-full" style={{ backgroundColor: swatch }} />
                <div className="flex flex-1 flex-col justify-between p-[var(--card-pad)]">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="truncate text-[10px] font-semibold text-[var(--ink-muted)]">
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
                    <h3 className="text-sm font-bold leading-snug text-[var(--ink-primary)]">
                      {item.name}
                    </h3>
                  </div>

                  <div className="mt-3 flex items-end justify-between border-t border-[var(--outline-subtle)] pt-2.5">
                    <span className="text-[11px] font-medium text-[var(--ink-muted)] tabular-nums">
                      {item.sku}
                    </span>
                    <span className="text-base font-extrabold text-[var(--ink-primary)] tabular-nums">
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
      <div className="lg:col-span-5">
        <Card className="sticky top-4 flex flex-col overflow-hidden">
          {/* Open Shift Gate or Header */}
          {!props.bootstrap.open_shift ? (
            <form
              onSubmit={(e) => {
                void handleOpenShift(e);
              }}
              className="border-b border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-[var(--card-pad)]"
            >
              <div className="mb-2 text-xs font-bold text-[var(--tone-warning-ink)]">
                الوردية مغلقة — افتح وردية الكاشير بالفرع لبدء البيع:
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={floatEgp}
                  onChange={(e) => setFloatEgp(e.target.value)}
                  className="min-h-[var(--control-height)] w-28 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 text-xs font-bold text-[var(--ink-primary)] tabular-nums outline-none"
                />
                <span className="text-xs font-medium text-[var(--tone-warning-ink)]">
                  ج.م عهدة بداية
                </span>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={shiftBusy}
                  loading={shiftBusy}
                  className="mr-auto"
                >
                  {shiftBusy ? tx('جاري الفتح...', 'Opening...') : tx('فتح الوردية', 'Open Shift')}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-4 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-[var(--tone-success-ink)]" />
                  <span className="font-bold text-[var(--ink-primary)]">
                    {props.bootstrap.open_shift.cashier_name}
                  </span>
                </div>
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[var(--ink-secondary)]">
                  <input
                    type="checkbox"
                    checked={autoPrint}
                    onChange={toggleAutoPrint}
                    className="rounded border-[var(--outline-strong)]"
                  />
                  <Printer className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                  <span>{t('posAutoPrint')}</span>
                </label>
              </div>
              {isAgedOpenShift ? (
                <div className="border-b border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-2 text-[11px] font-bold text-[var(--tone-warning-ink)]">
                  {tx(
                    `تنبيه: هذه الوردية مفتوحة منذ ${Math.floor(openShiftAgeHours)} ساعة — يُنصح بتقفيل الوردية.`,
                    `Notice: Shift open for ${Math.floor(openShiftAgeHours)}h — daily close recommended.`,
                  )}
                </div>
              ) : null}
            </>
          )}

          {/* Non-Blocking Last-Order Quick Reprint Bar */}
          {lastOrder ? (
            <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-2 text-[11px]">
              <div className="flex items-center gap-1.5 font-bold text-[var(--tone-success-ink)] tabular-nums">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {t('posLastInvoice')}: {lastOrder.data.order_number}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    triggerAuditedReprint(
                      lastOrder.data.order_type === 'delivery'
                        ? 'thermal_80_delivery'
                        : 'thermal_80_customer',
                    )
                  }
                  className="rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                >
                  {lastOrder.data.order_type === 'delivery'
                    ? t('posReprintDelivery')
                    : t('posReprintCustomer')}
                </button>
                <button
                  type="button"
                  onClick={() => triggerAuditedReprint('thermal_80_kitchen')}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                >
                  {t('posReprintKitchen')}
                </button>
                <button
                  type="button"
                  onClick={() => triggerAuditedReprint('a4_invoice')}
                  className="rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                >
                  {t('posReprintA4')}
                </button>
                {lastOrder.data.customer_phone ? (
                  <a
                    href={`https://wa.me/${lastOrder.data.customer_phone.replace(/\D+/g, '')}?text=${encodeURIComponent(
                      `فاتورة ${lastOrder.data.order_number} - الإجمالي: ${formatEgp(lastOrder.data.total_piasters, 'ar')} - ${props.bootstrap.organization.name}`,
                    )}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-[var(--tone-success-border)] bg-[var(--surface-base)] px-2 py-1 text-[11px] font-semibold text-[var(--tone-success-ink)] hover:opacity-80"
                  >
                    <MessageCircle className="h-3 w-3" aria-hidden="true" />
                    <span>{t('posSendWhatsapp')}</span>
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Order Channel Selector (Takeaway / Dine-In / Delivery) */}
          <div className="border-b border-[var(--outline-subtle)] px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'takeaway' as const, label: t('posOrderTakeaway'), show: true },
                  { id: 'dine_in' as const, label: t('posOrderDineIn'), show: kitchenMode },
                  { id: 'delivery' as const, label: t('posOrderDelivery'), show: true },
                ]
              )
                .filter((opt) => opt.show)
                .map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setOrderType(opt.id);
                      if (opt.id !== 'dine_in') {
                        setActiveOpenOrder(null);
                      }
                      if (opt.id === 'delivery') {
                        const defFee =
                          props.bootstrap.print_config?.letterhead.default_delivery_fee_piasters ?? 0;
                        if (defFee > 0 && (deliveryFeeEgp === '' || deliveryFeeEgp === '0')) {
                          setDeliveryFeeEgp(formatPiastersInput(defFee));
                        }
                        window.setTimeout(() => deliveryPhoneRef.current?.focus(), 40);
                      }
                    }}
                    className={`flex h-8 items-center gap-1 rounded-[var(--radius-control)] border px-2.5 text-xs font-semibold transition-colors ${
                      orderType === opt.id
                        ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                        : 'border-[var(--outline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    {opt.id === 'delivery' ? <Truck className="h-3.5 w-3.5" strokeWidth={1.5} /> : null}
                    <span>{opt.label}</span>
                  </button>
                ))}
              {orderType === 'dine_in' && kitchenMode ? (
                <select
                  value={selectedTableId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedTableId(nextId);
                    const picked = props.bootstrap.tables.find((tb) => tb.id === nextId);
                    if (picked?.status === 'occupied' && picked.current_order_id) {
                      void loadOpenTableOrder(picked.id);
                    } else {
                      setActiveOpenOrder(null);
                    }
                  }}
                  aria-label={tx('اختيار الطاولة', 'Select table')}
                  className="ms-auto h-8 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs font-semibold text-[var(--ink-primary)]"
                >
                  <option value="">{tx('اختر الطاولة', 'Table')}</option>
                  {props.bootstrap.tables.map((tbl) => (
                    <option key={tbl.id} value={tbl.id}>
                      {tbl.table_code} — {tbl.section_name}
                      {tbl.status === 'occupied' ? ` (${tx('مشغولة', 'Occupied')})` : ''}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>

            {/* Occupied Tables Quick Resume Strip */}
            {kitchenMode && props.bootstrap.tables.some((tb) => tb.status === 'occupied' && tb.current_order_id) ? (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-[var(--tone-warning-ink)]">
                  {tx('طاولات مفتوحة:', 'Open Tables:')}
                </span>
                {props.bootstrap.tables
                  .filter((tb) => tb.status === 'occupied' && tb.current_order_id)
                  .map((tb) => (
                    <button
                      key={tb.id}
                      type="button"
                      disabled={loadingOpenOrder}
                      onClick={() => void loadOpenTableOrder(tb.id)}
                      className={`inline-flex items-center gap-1 rounded-[var(--radius-control)] border px-2 py-1 text-[11px] font-bold transition ${
                        activeOpenOrder?.table_id === tb.id
                          ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                          : 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)] hover:opacity-85'
                      }`}
                    >
                      <span>{tb.table_code}</span>
                      {typeof tb.order_total_piasters === 'number' ? (
                        <span className="tabular-nums">· {formatEgp(tb.order_total_piasters, lang)}</span>
                      ) : null}
                    </button>
                  ))}
              </div>
            ) : null}

            {/* Inline Delivery Details with Auto-Lookup & Smooth Enter-Advance */}
            {orderType === 'delivery' ? (
              <div className="mt-2.5 space-y-1.5">
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    ref={deliveryPhoneRef}
                    type="tel"
                    value={deliveryPhone}
                    onChange={(e) => setDeliveryPhone(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        deliveryNameRef.current?.focus();
                      }
                    }}
                    placeholder={t('posDeliveryPhone')}
                    className="h-8 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)] tabular-nums"
                  />
                  <input
                    ref={deliveryNameRef}
                    type="text"
                    value={deliveryName}
                    onChange={(e) => setDeliveryName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        deliveryAddressRef.current?.focus();
                      }
                    }}
                    placeholder={t('posDeliveryName')}
                    className="h-8 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                  />
                  <input
                    ref={deliveryAddressRef}
                    type="text"
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        deliveryFeeRef.current?.focus();
                      }
                    }}
                    placeholder={t('posDeliveryAddress')}
                    className="h-8 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                  />
                  <div className="flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 focus-within:border-[var(--ink-primary)]">
                    <span className="shrink-0 text-[10px] font-semibold text-[var(--ink-muted)]">
                      {tx('التوصيل (ج.م)', 'Fee (EGP)')}
                    </span>
                    <input
                      ref={deliveryFeeRef}
                      type="number"
                      min="0"
                      step="1"
                      value={deliveryFeeEgp}
                      onChange={(e) => setDeliveryFeeEgp(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && cart.length > 0 && props.bootstrap.open_shift) {
                          e.preventDefault();
                          void handleCheckout();
                        }
                      }}
                      placeholder={t('posDeliveryFee')}
                      aria-label={tx('رسوم التوصيل بالجنيه', 'Delivery fee in EGP')}
                      className="min-w-0 flex-1 bg-transparent text-xs font-semibold text-[var(--ink-primary)] outline-none tabular-nums"
                    />
                  </div>
                </div>
                {deliveryMatches.length > 0 ? (
                  <div className="max-h-24 space-y-1 overflow-y-auto rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-1.5">
                    {deliveryMatches.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          suppressDeliveryLookupRef.current = true;
                          setDeliveryPhone(m.phone_display);
                          setDeliveryName(m.name);
                          setDeliveryAddress(m.address ?? '');
                          setAttachedCustomer({
                            id: m.id,
                            name: m.name,
                            phone: m.phone_display,
                            isVip: m.is_vip,
                            points: m.loyalty_points,
                          });
                          setDeliveryMatches([]);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] bg-[var(--surface-base)] px-2 py-1 text-[11px] hover:bg-[var(--surface-hover)]"
                      >
                        <span className="truncate font-bold text-[var(--ink-primary)]">
                          {m.name} {m.address ? `· ${m.address}` : ''}
                        </span>
                        <span className="shrink-0 text-[var(--ink-secondary)] tabular-nums">
                          {m.phone_display}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* NexCRM 4-digit Customer Lookup */}
          <div className="border-b border-[var(--outline-subtle)] px-4 py-3">
            {attachedCustomer ? (
              <div className="flex items-center justify-between rounded-[var(--radius-card)] border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-3 py-2 text-xs">
                <div>
                  <span className="font-bold text-[var(--ink-primary)]">{attachedCustomer.name}</span>
                  <span className="mr-2 text-[var(--ink-secondary)] tabular-nums">
                    {attachedCustomer.phone}
                  </span>
                  {attachedCustomer.isVip ? (
                    <Badge tone="warning" className="mr-2">
                      VIP
                    </Badge>
                  ) : null}
                  <span className="mr-2 font-semibold text-[var(--tone-info-ink)] tabular-nums">
                    نقاط: {attachedCustomer.points}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setAttachedCustomer(null)}
                  className="text-xs font-bold text-[var(--tone-danger-ink)] hover:opacity-80"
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
                    placeholder={tx('ربط عميل بآخر 4 أرقام أو الاسم...', 'Search customer by phone/name...')}
                    aria-label={tx('بحث عن عميل', 'Search customer')}
                    className="min-h-[var(--control-height)] flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-1.5 text-xs text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleSearchCustomer()}
                  >
                    بحث
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon"
                    onClick={() => setNewCustomerOpen(true)}
                    title="إضافة عميل جديد"
                    aria-label="إضافة عميل جديد"
                  >
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
                {customerMatches.length > 0 ? (
                  <div className="max-h-28 space-y-1 overflow-y-auto rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-1.5">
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
                        className="flex w-full items-center justify-between rounded-[var(--radius-control)] bg-[var(--surface-base)] px-2.5 py-1.5 text-xs hover:bg-[var(--surface-hover)]"
                      >
                        <span className="font-bold text-[var(--ink-primary)]">{m.name}</span>
                        <span className="text-[var(--ink-secondary)] tabular-nums">
                          {m.phone_display}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {/* Active Open Dine-In Table Banner */}
          {activeOpenOrder ? (
            <div className="border-b border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-extrabold text-[var(--tone-warning-ink)]">
                  {tx('طاولة مفتوحة:', 'Open Table:')} {activeOpenOrder.table_code} ({activeOpenOrder.order_number})
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handlePrintPreCheck}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 text-[11px] font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                  >
                    {tx('شيك مبدئي', 'Pre-Check')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setVoidModalOpen(true)}
                    className="rounded-[var(--radius-control)] border border-[var(--tone-danger-border)] bg-[var(--surface-base)] px-2 py-1 text-[11px] font-bold text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
                  >
                    {tx('إلغاء الطلب', 'Void Order')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveOpenOrder(null);
                      setSelectedTableId('');
                      setCart([]);
                      setAppliedDiscount(null);
                    }}
                    className="rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 text-[11px] font-semibold text-[var(--ink-secondary)]"
                  >
                    {tx('طلب جديد', 'New Order')}
                  </button>
                </div>
              </div>
              {activeOpenOrder.items.length > 0 ? (
                <div className="mt-2 max-h-28 space-y-1 overflow-y-auto rounded-[var(--radius-control)] bg-[var(--surface-base)] p-2 text-[11px]">
                  <div className="font-bold text-[var(--ink-muted)]">
                    {tx('أصناف مسجلة على الطاولة:', 'Already Ordered on Table:')}
                  </div>
                  {activeOpenOrder.items.map((it) => (
                    <div key={it.id} className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-bold text-[var(--ink-primary)]">
                          {it.quantity}× {it.item_name}
                        </span>
                        {it.modifiers && it.modifiers.length > 0 ? (
                          <span className="mr-1.5 text-[10px] text-[var(--tone-info-ink)]">
                            (+ {it.modifiers.join('، ')})
                          </span>
                        ) : null}
                        {it.notes ? (
                          <span className="mr-1.5 text-[10px] text-[var(--tone-warning-ink)]">
                            * {it.notes}
                          </span>
                        ) : null}
                      </div>
                      <span className="shrink-0 font-bold tabular-nums">
                        {formatEgp(it.line_total_piasters, lang)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Cart Items */}
          <div className="max-h-72 flex-1 divide-y divide-[var(--outline-subtle)] overflow-y-auto px-4">
            {cart.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--ink-muted)]">
                {activeOpenOrder
                  ? tx('أضف أصنافاً جديدة للطاولة أو اضغط «إتمام الدفع» لإغلاق الحساب', 'Add more items to table or click Complete Sale to settle')
                  : tx('اضغط على أي صنف لإضافته إلى الفاتورة', 'Tap any item to add to cart')}
              </div>
            ) : (
              cart.map((line) => {
                const lineKey = getCartLineKey(line);
                const effectiveUnit = line.unit_price_piasters + (line.modifiers_total_piasters ?? 0);
                return (
                <div key={lineKey} className="py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold text-[var(--ink-primary)]">
                        {line.name}
                      </div>
                      {line.modifier_names && line.modifier_names.length > 0 ? (
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {line.modifier_names.map((mn, mIdx) => (
                            <Badge key={`${lineKey}-m-${mIdx}`} tone="info">
                              + {mn}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                      {line.notes ? (
                        <div className="mt-0.5 text-[11px] font-semibold text-[var(--tone-warning-ink)]">
                          * {line.notes}
                        </div>
                      ) : null}
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--ink-secondary)] tabular-nums">
                        <span>{formatEgp(effectiveUnit, lang)} / {tx('وحدة', 'unit')}</span>
                        {line.unit_price_piasters !== line.default_price_piasters ? (
                          <Badge tone="warning">{tx('سعر معدّل', 'Price Override')}</Badge>
                        ) : null}
                      </div>
                    </div>
                    <span className="text-xs font-extrabold text-[var(--ink-primary)] tabular-nums">
                      {formatEgp(effectiveUnit * line.quantity, lang)}
                    </span>
                  </div>

                  <div className="mt-2 flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`إنقاص كمية ${line.name}`}
                        onClick={() =>
                          setCart((prev) =>
                            prev
                              .map((c) =>
                                getCartLineKey(c) === lineKey
                                  ? { ...c, quantity: c.quantity - 1 }
                                  : c,
                              )
                              .filter((c) => c.quantity > 0),
                          )
                        }
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span className="w-7 text-center text-xs font-bold text-[var(--ink-primary)] tabular-nums">
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        aria-label={`زيادة كمية ${line.name}`}
                        onClick={() =>
                          setCart((prev) =>
                            prev.map((c) =>
                              getCartLineKey(c) === lineKey
                                ? { ...c, quantity: c.quantity + 1 }
                                : c,
                            ),
                          )
                        }
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setNoteModalLineKey(lineKey);
                          setNoteModalText(line.notes ?? '');
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 text-[11px] font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                      >
                        <span>{tx('ملاحظة', 'Note')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPriceModalItem(line);
                          setOverridePriceEgp((line.unit_price_piasters / 100).toFixed(2));
                          setOverrideApproverId(approvers[0]?.id ?? '');
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        <Lock className="h-3 w-3 text-[var(--tone-warning-ink)]" aria-hidden="true" />
                        <span>{tx('تعديل السعر', 'Price')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setCart((prev) => prev.filter((c) => getCartLineKey(c) !== lineKey))
                        }
                        aria-label={`حذف ${line.name}`}
                        className="rounded-[var(--radius-control)] p-1.5 text-[var(--ink-muted)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
                );
              })
            )}
          </div>

          {/* Totals & Payment Footer */}
          <div className="space-y-3 border-t border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-[var(--card-pad)]">
            <div className="space-y-1 text-xs">
              <div className="flex justify-between text-[var(--ink-secondary)]">
                <span>المجموع الفرعي</span>
                <span className="font-semibold text-[var(--ink-primary)] tabular-nums">
                  {formatEgp(subtotalPiasters)}
                </span>
              </div>
              <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                <button
                  type="button"
                  disabled={cart.length === 0 && !activeOpenOrder}
                  onClick={() => {
                    setDiscountApproverId(approvers[0]?.id ?? '');
                    setDiscountModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 font-semibold text-[var(--ink-primary)] underline-offset-4 hover:underline disabled:opacity-40"
                >
                  <Percent className="h-3 w-3" aria-hidden="true" />
                  <span>
                    {appliedDiscount
                      ? appliedDiscount.type === 'amount'
                        ? tx(`خصم (${formatEgp(appliedDiscount.amountPiasters, lang)}) — تعديل`, `Discount (${formatEgp(appliedDiscount.amountPiasters, lang)})`)
                        : tx(`خصم (${appliedDiscount.percent}%) — تعديل`, `Discount (${appliedDiscount.percent}%)`)
                      : tx('إضافة خصم على الفاتورة', 'Add Discount')}
                  </span>
                </button>
                <span className="font-semibold text-[var(--tone-danger-ink)] tabular-nums">
                  -{formatEgp(discountPiasters)}
                </span>
              </div>
              {serviceChargeEstimatePiasters > 0 ? (
                <div className="flex justify-between text-[var(--ink-secondary)]">
                  <span>{tx('تقدير خدمة الصالة (12%)', 'Service Charge (12%)')}</span>
                  <span className="font-semibold text-[var(--ink-primary)] tabular-nums">
                    +{formatEgp(serviceChargeEstimatePiasters, lang)}
                  </span>
                </div>
              ) : null}
              {taxEstimatePiasters > 0 ? (
                <div className="flex justify-between text-[var(--ink-secondary)]">
                  <span>{tx('ضريبة القيمة المضافة (14%)', 'VAT (14%)')}</span>
                  <span className="font-semibold text-[var(--ink-primary)] tabular-nums">
                    +{formatEgp(taxEstimatePiasters, lang)}
                  </span>
                </div>
              ) : null}
              {deliveryFeePiasters > 0 ? (
                <div className="flex justify-between text-[var(--ink-secondary)]">
                  <span>{t('posDeliveryFee')}</span>
                  <span className="tabular-nums">+{formatEgp(deliveryFeePiasters, lang)}</span>
                </div>
              ) : null}
              <div className="flex justify-between border-t border-[var(--outline-subtle)] pt-2 text-base font-extrabold text-[var(--ink-primary)]">
                <span>{t('total')}</span>
                <span className="tabular-nums">{formatEgp(grandTotalPiasters, lang)}</span>
              </div>
            </div>

            {/* Payment Method Selector + ERPNext Split Payment Mode */}
            <div className="space-y-2">
              <div className="grid grid-cols-5 gap-1.5">
                {(
                  [
                    { id: 'cash' as const, label: t('posPayCash'), icon: <Wallet className="h-3.5 w-3.5" aria-hidden="true" /> },
                    { id: 'card' as const, label: t('posPayCard'), icon: <CreditCard className="h-3.5 w-3.5" aria-hidden="true" /> },
                    { id: 'wallet' as const, label: t('posPayWallet'), icon: <Wallet className="h-3.5 w-3.5" aria-hidden="true" /> },
                    { id: 'instapay' as const, label: t('posPayInstapay'), icon: <CreditCard className="h-3.5 w-3.5" aria-hidden="true" /> },
                  ]
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      if (splitMode) {
                        handleAddSplitMethod(m.id);
                      } else {
                        setPaymentMethod(m.id);
                      }
                    }}
                    className={`flex min-h-[var(--control-height)] flex-col items-center justify-center gap-0.5 rounded-[var(--radius-control)] border py-1.5 text-[11px] font-bold transition-colors ${
                      !splitMode && paymentMethod === m.id
                        ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                        : 'border-[var(--outline-strong)] bg-[var(--surface-base)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    {m.icon}
                    <span>{m.label}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    if (!splitMode) {
                      setSplitMode(true);
                      if (splitPayments.length === 0 && grandTotalPiasters > 0) {
                        setSplitPayments([
                          {
                            id: `sp_${Date.now()}_0`,
                            method: paymentMethod,
                            amountEgp: formatPiastersInput(grandTotalPiasters),
                          },
                        ]);
                      }
                    } else {
                      setSplitMode(false);
                      setSplitPayments([]);
                    }
                  }}
                  className={`flex min-h-[var(--control-height)] flex-col items-center justify-center gap-0.5 rounded-[var(--radius-control)] border py-1.5 text-[11px] font-bold transition-colors ${
                    splitMode
                      ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                      : 'border-[var(--outline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('posPaySplit')}</span>
                </button>
              </div>

              {splitMode ? (
                <div className="space-y-1.5 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-2.5 text-xs">
                  {splitPayments.map((row) => (
                    <div key={row.id} className="flex items-center gap-1.5">
                      <select
                        value={row.method}
                        onChange={(e) =>
                          setSplitPayments((prev) =>
                            prev.map((r) =>
                              r.id === row.id
                                ? { ...r, method: e.target.value as PaymentMethodId }
                                : r,
                            ),
                          )
                        }
                        className="h-8 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2 text-xs font-semibold text-[var(--ink-primary)]"
                      >
                        <option value="cash">{t('posPayCash')}</option>
                        <option value="card">{t('posPayCard')}</option>
                        <option value="instapay">{t('posPayInstapay')}</option>
                        <option value="wallet">{t('posPayWallet')}</option>
                      </select>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={row.amountEgp}
                        onChange={(e) =>
                          setSplitPayments((prev) =>
                            prev.map((r) =>
                              r.id === row.id ? { ...r, amountEgp: e.target.value } : r,
                            ),
                          )
                        }
                        className="h-8 flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 text-xs font-bold text-[var(--ink-primary)] tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setSplitPayments((prev) => prev.filter((r) => r.id !== row.id))
                        }
                        aria-label={t('delete')}
                        className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] text-[var(--ink-muted)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] font-semibold">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          const allMethods: PaymentMethodId[] = ['cash', 'card', 'wallet', 'instapay'];
                          const unused =
                            allMethods.find((m) => !splitPayments.some((sp) => sp.method === m)) ??
                            'card';
                          handleAddSplitMethod(unused);
                        }}
                        icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                      >
                        {tx('+ إضافة دفعة', '+ Add Payment')}
                      </Button>
                      {splitRemainingPiasters > 0 ? (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            const emptyIdx = splitPayments.findIndex(
                              (sp) => parseEgpToPiasters(sp.amountEgp) <= 0,
                            );
                            if (emptyIdx >= 0) {
                              setSplitPayments((prev) =>
                                prev.map((row, idx) =>
                                  idx === emptyIdx
                                    ? { ...row, amountEgp: formatPiastersInput(splitRemainingPiasters) }
                                    : row,
                                ),
                              );
                            } else {
                              const allMethods: PaymentMethodId[] = ['cash', 'card', 'wallet', 'instapay'];
                              const unused =
                                allMethods.find((m) => !splitPayments.some((sp) => sp.method === m)) ??
                                'cash';
                              handleAddSplitMethod(unused);
                            }
                          }}
                        >
                          {tx('ملء المتبقي', 'Fill Remaining')}
                        </Button>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[var(--ink-muted)]">{t('posRemaining')}</span>
                      <span
                        className={`tabular-nums ${
                          splitRemainingPiasters === 0
                            ? 'text-[var(--tone-success-ink)]'
                            : 'text-[var(--tone-danger-ink)]'
                        }`}
                      >
                        {formatEgp(splitRemainingPiasters, lang)}
                      </span>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Quick Banknotes for Cash */}
            {!splitMode && paymentMethod === 'cash' && cart.length > 0 ? (
              <div className="space-y-2 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCashTenderedEgp(formatPiastersInput(grandTotalPiasters))}
                    className="min-h-[32px] rounded-[var(--radius-control)] bg-[var(--ink-primary)] px-2.5 py-1 text-[11px] font-bold text-[var(--ink-on-accent)]"
                  >
                    {tx('المبلغ بالضبط', 'Exact')}
                  </button>
                  {[100, 200, 500, 1000].map((note) => (
                    <button
                      key={note}
                      type="button"
                      onClick={() => setCashTenderedEgp(String(note))}
                      className="min-h-[32px] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-bold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] tabular-nums"
                    >
                      {note}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[var(--ink-secondary)]">{t('posTendered')}:</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={cashTenderedEgp}
                      onChange={(e) => setCashTenderedEgp(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !checkoutBusy && cart.length > 0 && props.bootstrap.open_shift) {
                          e.preventDefault();
                          void handleCheckout();
                        }
                      }}
                      placeholder={formatPiastersInput(grandTotalPiasters)}
                      className="min-h-[34px] w-24 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 text-xs font-bold text-[var(--ink-primary)] tabular-nums outline-none focus:border-[var(--ink-primary)]"
                    />
                  </div>
                  <div className="font-bold text-[var(--tone-success-ink)] tabular-nums">
                    {t('posChange')}: {formatEgp(changePiasters, lang)}
                  </div>
                </div>
              </div>
            ) : null}

            {checkoutError ? (
              <div
                role="alert"
                className="rounded-[var(--radius-control)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs font-semibold text-[var(--tone-danger-ink)]"
              >
                {checkoutError}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={cart.length === 0}
                onClick={handleHoldCurrentCart}
                icon={<PauseCircle className="h-4 w-4" aria-hidden="true" />}
              >
                {t('posHoldCart')}
              </Button>
              {hasPrepItems || (kitchenMode && orderType === 'dine_in' && cart.length > 0) ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={checkoutBusy || cart.length === 0 || !props.bootstrap.open_shift}
                  onClick={() => void handleSendToKitchen()}
                  icon={<ChefHat className="h-4 w-4" aria-hidden="true" />}
                >
                  {activeOpenOrder ? tx('إضافة للمطبخ', 'Add to Kitchen') : tx('إرسال للمطبخ', 'Send Kitchen')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="primary"
                disabled={checkoutBusy || (cart.length === 0 && !activeOpenOrder) || !props.bootstrap.open_shift}
                loading={checkoutBusy}
                onClick={() => void handleCheckout()}
                icon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                className="flex-1 text-sm font-bold"
              >
                {checkoutBusy ? tx('جاري الحفظ...', 'Saving...') : t('posCompleteSale')}
              </Button>
            </div>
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
            <div className="flex justify-between rounded-[var(--radius-control)] bg-[var(--surface-subtle)] p-2.5 text-xs text-[var(--ink-secondary)]">
              <span>متوسط التكلفة (الحد الأدنى):</span>
              <strong className="text-[var(--ink-primary)] tabular-nums">
                {formatEgp(Math.round(priceModalItem.avg_cost_milli_piasters / 1000))}
              </strong>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                السعر الجديد (ج.م)
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={overridePriceEgp}
                onChange={(e) => setOverridePriceEgp(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm font-bold text-[var(--ink-primary)] tabular-nums outline-none focus:border-[var(--ink-primary)]"
                required
              />
            </div>

            <label className="flex items-center gap-2 text-xs font-medium text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={allowBelowCost}
                onChange={(e) => setAllowBelowCost(e.target.checked)}
                className="rounded border-[var(--outline-strong)]"
              />
              <span>السماح بالبيع بأقل من التكلفة (يتطلب PIN المدير)</span>
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  المدير المعتمد
                </label>
                <select
                  value={overrideApproverId}
                  onChange={(e) => setOverrideApproverId(e.target.value)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-2 text-xs text-[var(--ink-primary)]"
                >
                  {approvers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  PIN المدير
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  value={overridePin}
                  onChange={(e) => setOverridePin(e.target.value)}
                  placeholder="9988 أو 0000"
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-center text-sm font-bold tracking-widest text-[var(--ink-primary)]"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                سبب التعديل
              </label>
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-xs text-[var(--ink-primary)]"
                required
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setPriceModalItem(null)}>
                إلغاء
              </Button>
              <Button type="submit" variant="primary" size="sm">
                تطبيق السعر
              </Button>
            </div>
          </form>
        ) : null}
      </Modal>

      {/* Discount Modal (% or Fixed EGP) */}
      <Modal
        open={discountModalOpen}
        title={tx('تطبيق خصم على الفاتورة', 'Apply Invoice Discount')}
        onClose={() => {
          setDiscountModalError(null);
          setDiscountModalOpen(false);
        }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (discountMode === 'amount') {
              const amtPiasters = parseEgpToPiasters(discountAmountEgp);
              if (!Number.isFinite(amtPiasters) || amtPiasters < 0 || amtPiasters > combinedBaseSubtotal) {
                setDiscountModalError(
                  tx('أدخل مبلغ خصم صحيح لا يتجاوز إجمالي الفاتورة.', 'Enter a valid discount amount within subtotal.'),
                );
                return;
              }
              if (amtPiasters > 0 && discountNeedsApproval && !discountPin.trim()) {
                setDiscountModalError(
                  tx('هذا الخصم يتجاوز حد الكاشير — أدخل PIN المدير للاعتماد.', 'Exceeds cashier limit — manager PIN is required.'),
                );
                return;
              }
              setDiscountModalError(null);
              if (amtPiasters === 0) {
                setAppliedDiscount(null);
              } else {
                setAppliedDiscount({
                  type: 'amount',
                  percent: 0,
                  amountPiasters: amtPiasters,
                  approverId: discountNeedsApproval ? discountApproverId || undefined : undefined,
                  pin: discountNeedsApproval ? discountPin.trim() || undefined : undefined,
                  reason: discountReason.trim() || 'خصم على الفاتورة',
                });
              }
              setDiscountModalOpen(false);
              return;
            }

            const pct = Number.parseFloat(discountPercent);
            if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
              setDiscountModalError(tx('أدخل نسبة خصم صحيحة بين 0 و 100.', 'Enter a valid percent between 0 and 100.'));
              return;
            }
            if (pct > 0 && discountNeedsApproval && !discountPin.trim()) {
              setDiscountModalError(
                tx('هذا الخصم يتجاوز حد الكاشير — أدخل PIN المدير للاعتماد.', 'Exceeds cashier limit — manager PIN is required.'),
              );
              return;
            }
            setDiscountModalError(null);
            if (pct === 0) {
              setAppliedDiscount(null);
            } else {
              setAppliedDiscount({
                type: 'percent',
                percent: pct,
                amountPiasters: 0,
                approverId: discountNeedsApproval ? discountApproverId || undefined : undefined,
                pin: discountNeedsApproval ? discountPin.trim() || undefined : undefined,
                reason: discountReason.trim() || 'خصم على الفاتورة',
              });
            }
            setDiscountModalOpen(false);
          }}
          className="space-y-3.5"
        >
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant={discountMode === 'percent' ? 'primary' : 'secondary'}
              onClick={() => {
                setDiscountMode('percent');
                setDiscountModalError(null);
              }}
            >
              {tx('نسبة (%)', 'Percent (%)')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={discountMode === 'amount' ? 'primary' : 'secondary'}
              onClick={() => {
                setDiscountMode('amount');
                setDiscountModalError(null);
              }}
            >
              {tx('مبلغ (ج.م)', 'Fixed (EGP)')}
            </Button>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
              {discountMode === 'amount'
                ? tx('قيمة الخصم (ج.م) — حد الكاشير:', 'Discount Amount (EGP) — Cashier limit:')
                : tx('نسبة الخصم (%) — حد الكاشير:', 'Discount (%) — Cashier limit:')}{' '}
              {(cashierMaxDiscountBps / 100).toFixed(0)}%
              {' · '}
              {tx('المتاح بالوردية:', 'Shift remaining:')}{' '}
              {formatEgp(remainingShiftDiscountPiasters, lang)}
            </label>
            {discountMode === 'amount' ? (
              <input
                type="number"
                min="0"
                step="0.5"
                value={discountAmountEgp}
                onChange={(e) => {
                  setDiscountAmountEgp(e.target.value);
                  setDiscountModalError(null);
                }}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm font-bold text-[var(--ink-primary)] tabular-nums"
                required
              />
            ) : (
              <input
                type="number"
                min="0"
                max="100"
                step="1"
                value={discountPercent}
                onChange={(e) => {
                  setDiscountPercent(e.target.value);
                  setDiscountModalError(null);
                }}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm font-bold text-[var(--ink-primary)] tabular-nums"
                required
              />
            )}
          </div>
          {discountNeedsApproval ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  {tx('المدير المعتمد', 'Approving Manager')}
                </label>
                <select
                  value={discountApproverId}
                  onChange={(e) => setDiscountApproverId(e.target.value)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-2 text-xs text-[var(--ink-primary)]"
                >
                  {approvers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  {tx('PIN المدير', 'Manager PIN')}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  value={discountPin}
                  onChange={(e) => {
                    setDiscountPin(e.target.value);
                    setDiscountModalError(null);
                  }}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-center text-sm font-bold text-[var(--ink-primary)]"
                />
              </div>
            </div>
          ) : null}
          {discountModalError ? (
            <div
              role="alert"
              className="rounded-[var(--radius-control)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs font-semibold text-[var(--tone-danger-ink)]"
            >
              {discountModalError}
            </div>
          ) : null}
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
              {tx('سبب الخصم', 'Discount Reason')}
            </label>
            <input
              type="text"
              value={discountReason}
              onChange={(e) => setDiscountReason(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-xs text-[var(--ink-primary)]"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setDiscountModalError(null);
                setDiscountModalOpen(false);
              }}
            >
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm">
              {tx('تطبيق الخصم', 'Apply Discount')}
            </Button>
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
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
              اسم العميل
            </label>
            <input
              type="text"
              value={newCustName}
              onChange={(e) => setNewCustName(e.target.value)}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
              رقم الموبايل
            </label>
            <input
              type="tel"
              value={newCustPhone}
              onChange={(e) => setNewCustPhone(e.target.value)}
              placeholder="010xxxxxxxx"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)] tabular-nums"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setNewCustomerOpen(false)}
            >
              إلغاء
            </Button>
            <Button type="submit" variant="primary" size="sm">
              حفظ وربط بالفاتورة
            </Button>
          </div>
        </form>
      </Modal>

      {/* Touch Modifiers & Kitchen Note Modal */}
      <Modal
        open={modifierModalItem !== null}
        title={modifierModalItem ? `${tx('تعديلات:', 'Options:')} ${modifierModalItem.name}` : ''}
        onClose={() => setModifierModalItem(null)}
      >
        {modifierModalItem ? (
          <div className="space-y-4 text-xs">
            {(props.bootstrap.item_modifiers?.[modifierModalItem.item_id] ?? []).map((grp) => (
              <div key={grp.id} className="space-y-2">
                <div className="flex items-center justify-between font-bold text-[var(--ink-primary)]">
                  <span>{grp.name}</span>
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    {grp.min_select > 0
                      ? tx(`إجباري (${grp.min_select}–${grp.max_select})`, `Required (${grp.min_select}-${grp.max_select})`)
                      : tx(`اختياري (حتى ${grp.max_select})`, `Optional (max ${grp.max_select})`)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {grp.modifiers.map((mod) => {
                    const active = selectedModIds.includes(mod.id);
                    return (
                      <button
                        key={mod.id}
                        type="button"
                        onClick={() => {
                          setSelectedModIds((prev) => {
                            if (prev.includes(mod.id)) {
                              return prev.filter((id) => id !== mod.id);
                            }
                            const groupIds = new Set(grp.modifiers.map((m) => m.id));
                            const selectedInGroup = prev.filter((id) => groupIds.has(id));
                            if (grp.max_select === 1) {
                              return [...prev.filter((id) => !groupIds.has(id)), mod.id];
                            }
                            if (selectedInGroup.length >= grp.max_select) {
                              return prev;
                            }
                            return [...prev, mod.id];
                          });
                        }}
                        className={`min-h-[var(--control-height)] rounded-[var(--radius-control)] border px-3 py-1.5 font-bold transition ${
                          active
                            ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--ink-on-accent)]'
                            : 'border-[var(--outline-strong)] bg-[var(--surface-base)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        {mod.name}
                        {mod.price_piasters > 0 ? ` (+${formatEgp(mod.price_piasters, lang)})` : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                {tx('ملاحظة للمطبخ / البار', 'Kitchen / Bar Note')}
              </label>
              <input
                type="text"
                value={modalKitchenNote}
                onChange={(e) => setModalKitchenNote(e.target.value)}
                placeholder={tx('مثال: سكر زيادة، بدون بصل، ثلج خفيف...', 'e.g. extra sugar, no onions...')}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-xs text-[var(--ink-primary)]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setModifierModalItem(null)}>
                {tx('إلغاء', 'Cancel')}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => {
                  const groups = props.bootstrap.item_modifiers?.[modifierModalItem.item_id] ?? [];
                  for (const grp of groups) {
                    if (grp.min_select > 0) {
                      const grpIds = new Set(grp.modifiers.map((m) => m.id));
                      const count = selectedModIds.filter((id) => grpIds.has(id)).length;
                      if (count < grp.min_select) {
                        props.notify('error', tx(`يرجى اختيار "${grp.name}" أولاً.`, `Please select "${grp.name}".`));
                        return;
                      }
                    }
                  }
                  const allMods = groups.flatMap((g) => g.modifiers);
                  const chosen = allMods.filter((m) => selectedModIds.includes(m.id));
                  pushConfiguredItemToCart(modifierModalItem, {
                    modifierIds: chosen.map((m) => m.id),
                    modifierNames: chosen.map((m) => m.name),
                    modifiersTotalPiasters: chosen.reduce((s, m) => s + m.price_piasters, 0),
                    notes: modalKitchenNote,
                  });
                  setModifierModalItem(null);
                }}
              >
                {tx('إضافة للسلة', 'Add to Cart')}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Line Kitchen Note Modal */}
      <Modal
        open={noteModalLineKey !== null}
        title={tx('ملاحظة للمطبخ', 'Kitchen Note')}
        onClose={() => setNoteModalLineKey(null)}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!noteModalLineKey) return;
            const clean = noteModalText.trim();
            setCart((prev) =>
              prev.map((c) =>
                getCartLineKey(c) === noteModalLineKey
                  ? {
                      ...c,
                      notes: clean || undefined,
                      line_key: makeCartLineKey(c.item_id, c.modifier_ids, clean),
                    }
                  : c,
              ),
            );
            setNoteModalLineKey(null);
          }}
          className="space-y-3"
        >
          <input
            type="text"
            value={noteModalText}
            onChange={(e) => setNoteModalText(e.target.value)}
            placeholder={tx('اكتب ملاحظة للبار أو المطبخ...', 'Enter note for kitchen or bar...')}
            className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-xs text-[var(--ink-primary)]"
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setNoteModalLineKey(null)}>
              {tx('إلغاء', 'Cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm">
              {tx('حفظ الملاحظة', 'Save Note')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Void Open Table Order Modal */}
      <Modal
        open={voidModalOpen}
        title={tx('إلغاء الطلب المفتوح', 'Void Open Order')}
        onClose={() => setVoidModalOpen(false)}
      >
        <form onSubmit={(e) => void handleVoidActiveOpenOrder(e)} className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
              {tx('سبب إلغاء الطلب', 'Cancellation Reason')}
            </label>
            <input
              type="text"
              value={voidOrderReason}
              onChange={(e) => setVoidOrderReason(e.target.value)}
              placeholder={tx('مثال: تراجع العميل عن الطلب', 'e.g. Customer cancelled')}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)]"
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setVoidModalOpen(false)}>
              {tx('تراجع', 'Cancel')}
            </Button>
            <Button type="submit" variant="danger" size="sm" loading={voidOrderBusy}>
              {tx('تأكيد الإلغاء', 'Confirm Void')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Isolated Top-Level 80mm / 58mm / A4 Print Portal (Zero Blank PDFs) */}
      <PrintPortal
        job={printJob}
        printConfig={props.bootstrap.print_config}
        onComplete={() => setPrintJob(null)}
      />
    </div>
  );
}
