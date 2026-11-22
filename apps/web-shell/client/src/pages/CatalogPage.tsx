import { useState, type FormEvent } from 'react';
import {
  Ban,
  CheckCircle2,
  Edit3,
  FolderPlus,
  Package,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import {
  Badge,
  Card,
  Drawer,
  EmptyState,
  Modal,
  PageHeader,
} from '../components/UiPrimitives';
import { apiPost, apiPut, callKernelAction } from '../lib/api';
import {
  ITEM_TYPE_AR,
  PREP_STATION_AR,
  SWATCH_PRESETS,
  UNIT_AR,
  formatCostMilli,
  formatEgp,
  parseEgpToPiasters,
  translateErrorAr,
} from '../lib/format';
import type { AuthUser, BootstrapData, StockMatrixItem } from '../lib/types';

export function CatalogPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const [search, setSearch] = useState<string>('');
  const [catFilter, setCatFilter] = useState<string>('all');

  // New Category Modal
  const [catModalOpen, setCatModalOpen] = useState<boolean>(false);
  const [newCatName, setNewCatName] = useState<string>('');

  // Create / Edit Item Drawer
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [editingItem, setEditingItem] = useState<StockMatrixItem | null>(null);
  const [itemName, setItemName] = useState<string>('');
  const [itemSku, setItemSku] = useState<string>('');
  const [itemBarcode, setItemBarcode] = useState<string>('');
  const [itemCategoryId, setItemCategoryId] = useState<string>(
    props.bootstrap.categories[0]?.id ?? 'cat_default',
  );
  const [itemType, setItemType] = useState<'ready_item' | 'recipe_item' | 'raw_ingredient'>(
    'ready_item',
  );
  const [baseUnit, setBaseUnit] = useState<'piece' | 'gram' | 'ml'>('piece');
  const [costEgp, setCostEgp] = useState<string>('100');
  const [salePriceEgp, setSalePriceEgp] = useState<string>('200');
  const [reorderLevel, setReorderLevel] = useState<string>('5');
  const [prepStation, setPrepStation] = useState<'none' | 'bar' | 'kitchen'>('none');
  const [vatApplicable, setVatApplicable] = useState<boolean>(true);
  const [swatchColor, setSwatchColor] = useState<string>(SWATCH_PRESETS[1]?.hex ?? '#4F46E5');
  const [openingQty, setOpeningQty] = useState<string>('0');
  const [openingWarehouseId, setOpeningWarehouseId] = useState<string>(
    props.bootstrap.warehouses[0]?.id ?? '',
  );
  const [saveBusy, setSaveBusy] = useState<boolean>(false);

  // 86 Availability Manager PIN modal
  const [itemTo86, setItemTo86] = useState<StockMatrixItem | null>(null);

  const activeBranchId = props.bootstrap.active_branch_id;
  const activeDeviceId =
    props.bootstrap.devices.find((d) => d.branch_id === activeBranchId)?.id ??
    props.bootstrap.devices[0]?.id ??
    'device_srv_br1';

  const openCreateDrawer = (): void => {
    setEditingItem(null);
    setItemName('');
    setItemSku(`SKU-${Math.floor(1000 + Math.random() * 9000)}`);
    setItemBarcode('');
    setItemCategoryId(props.bootstrap.categories[0]?.id ?? 'cat_default');
    setItemType('ready_item');
    setBaseUnit('piece');
    setCostEgp('0');
    setSalePriceEgp('0');
    setReorderLevel('5');
    setPrepStation('none');
    setVatApplicable(true);
    setSwatchColor('#4F46E5');
    setOpeningQty('0');
    const branchWh = props.bootstrap.warehouses.find((w) => w.branch_id === activeBranchId);
    setOpeningWarehouseId(branchWh?.id ?? props.bootstrap.warehouses[0]?.id ?? '');
    setDrawerOpen(true);
  };

  const openEditDrawer = (item: StockMatrixItem): void => {
    const meta = props.bootstrap.item_metadata[item.item_id];
    setEditingItem(item);
    setItemName(item.name);
    setItemSku(item.sku);
    setItemBarcode(item.barcode ?? '');
    setItemCategoryId(item.category_id);
    setItemType(meta?.item_type ?? 'ready_item');
    setBaseUnit(item.base_unit as 'piece' | 'gram' | 'ml');
    setCostEgp((item.avg_cost_milli_piasters / 100000).toFixed(2));
    setSalePriceEgp((item.sale_price_piasters / 100).toFixed(2));
    setReorderLevel(String(item.reorder_level_base_units));
    setPrepStation(meta?.prep_station ?? 'none');
    setVatApplicable(meta ? meta.vat_applicable === 1 : true);
    setSwatchColor(props.bootstrap.item_swatches[item.item_id] ?? '#4F46E5');
    setOpeningQty('0');
    setDrawerOpen(true);
  };

  const generateBarcode = (): void => {
    const rand = String(Math.floor(100000000 + Math.random() * 900000000));
    setItemBarcode(`6220${rand}`);
  };

  const handleSaveItem = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setSaveBusy(true);
    try {
      const salePiasters = parseEgpToPiasters(salePriceEgp);
      const costMilli = Math.round(Number.parseFloat(costEgp || '0') * 100000);
      const reorder = Math.max(0, Number.parseInt(reorderLevel || '0', 10) || 0);

      if (editingItem) {
        await apiPut(`/api/items/${encodeURIComponent(editingItem.item_id)}`, {
          name: itemName.trim(),
          barcode: itemBarcode.trim(),
          category_id: itemCategoryId,
          sale_price_piasters: salePiasters,
          reorder_level_base_units: reorder,
          prep_station: prepStation,
          vat_applicable: vatApplicable ? 1 : 0,
          color: swatchColor,
        });
        props.notify('success', `تم تحديث بيانات المنتج "${itemName.trim()}" بنجاح.`);
      } else {
        await apiPost('/api/items/create', {
          name: itemName.trim(),
          sku: itemSku.trim(),
          barcode: itemBarcode.trim(),
          category_id: itemCategoryId,
          item_type: itemType,
          base_unit: baseUnit,
          avg_cost_milli_piasters: Number.isFinite(costMilli) ? Math.max(0, costMilli) : 0,
          sale_price_piasters: salePiasters,
          reorder_level_base_units: reorder,
          prep_station: prepStation,
          vat_applicable: vatApplicable ? 1 : 0,
          color: swatchColor,
          opening_qty_base_units: Math.max(0, Number.parseInt(openingQty || '0', 10) || 0),
          opening_warehouse_id: openingWarehouseId,
          actor_id: props.user.id,
          device_id: activeDeviceId,
        });
        props.notify('success', `تم إضافة المنتج "${itemName.trim()}" للنظام بنجاح.`);
      }

      setDrawerOpen(false);
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setSaveBusy(false);
    }
  };

  const handleCreateCategory = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    try {
      const res = await apiPost<{
        ok: boolean;
        error?: string;
        category: { id: string; name: string };
      }>('/api/categories', { name: newCatName.trim() });
      setItemCategoryId(res.category.id);
      setNewCatName('');
      setCatModalOpen(false);
      props.notify('success', `تم إضافة التصنيف "${res.category.name}".`);
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleConfirm86 = async (approval: ManagerPinApproval): Promise<void> => {
    if (!itemTo86) return;
    const meta = props.bootstrap.item_metadata[itemTo86.item_id];
    const currentlyAvailable = meta ? meta.is_available : true;
    try {
      await callKernelAction({
        action: 'inventory.item.setAvailability',
        payload: {
          item_id: itemTo86.item_id,
          branch_id: activeBranchId,
          is_available: currentlyAvailable ? 0 : 1,
          reason: currentlyAvailable ? 'manual_86' : 'restored',
          approved_by_user_id: approval.approverUserId,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
        overrideByUserId: approval.approverUserId,
        managerPin: approval.pin,
        reason: approval.reason,
      });
      setItemTo86(null);
      props.notify(
        'success',
        currentlyAvailable
          ? 'تم إيقاف الصنف (86) بالفرع النشط.'
          : 'تم إعادة تفعيل الصنف للبيع بنجاح.',
      );
      await props.onRefresh();
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    }
  };

  const costNum = Number.parseFloat(costEgp || '0') || 0;
  const priceNum = Number.parseFloat(salePriceEgp || '0') || 0;
  const marginPct = priceNum > 0 ? Math.round(((priceNum - costNum) / priceNum) * 100) : 0;

  const filteredItems = props.bootstrap.stock_matrix.items.filter((item) => {
    if (catFilter !== 'all' && item.category_id !== catFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.sku.toLowerCase().includes(q) ||
      (item.barcode ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="المنتجات والتصنيفات والأسعار"
        subtitle="أضف منتجاتك بتكلفة الشراء وسعر البيع والباركود، أو حدد رصيداً افتتاحياً لكل مخزن"
        actions={
          <>
            <button
              type="button"
              onClick={() => setCatModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              <FolderPlus className="h-4 w-4" />
              <span>تصنيف جديد</span>
            </button>
            <button
              type="button"
              onClick={openCreateDrawer}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              <span>منتج جديد</span>
            </button>
          </>
        }
      />

      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 min-w-[220px]">
            <Search className="h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث بالاسم أو SKU أو الباركود..."
              className="w-full bg-transparent text-xs outline-none"
            />
          </div>
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
          >
            <option value="all">كل التصنيفات ({props.bootstrap.categories.length})</option>
            {props.bootstrap.categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>
      </Card>

      {filteredItems.length === 0 ? (
        <EmptyState
          icon={<Package className="h-6 w-6" />}
          title="لا توجد منتجات مسجّلة حتى الآن"
          description="ابدأ بإضافة أول منتج في نشاطك (ملابس، إكسسوارات، أو مشروبات ومأكولات) ليظهر في الكاشير والمخزن فوراً."
          action={
            <button
              type="button"
              onClick={openCreateDrawer}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
            >
              <Plus className="h-4 w-4" />
              <span>إضافة أول منتج</span>
            </button>
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">المنتج</th>
                  <th className="px-4 py-3 font-semibold">التصنيف</th>
                  <th className="px-4 py-3 font-semibold">SKU / الباركود</th>
                  <th className="px-4 py-3 font-semibold">متوسط التكلفة</th>
                  <th className="px-4 py-3 font-semibold">سعر البيع</th>
                  <th className="px-4 py-3 font-semibold">إجمالي المخزون</th>
                  <th className="px-4 py-3 font-semibold">الحالة</th>
                  <th className="px-4 py-3 font-semibold">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.map((item) => {
                  const meta = props.bootstrap.item_metadata[item.item_id];
                  const isAvailable = meta ? meta.is_available : true;
                  const swatch = props.bootstrap.item_swatches[item.item_id] ?? '#4F46E5';
                  const catName =
                    props.bootstrap.categories.find((c) => c.id === item.category_id)?.name ?? 'عام';

                  return (
                    <tr key={item.item_id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <span
                            className="h-4 w-4 shrink-0 rounded-md border border-slate-200"
                            style={{ backgroundColor: swatch }}
                          />
                          <div>
                            <div className="font-bold text-slate-900">{item.name}</div>
                            <div className="text-[11px] text-slate-400">
                              {ITEM_TYPE_AR[meta?.item_type ?? 'ready_item']} ·{' '}
                              {UNIT_AR[item.base_unit] ?? item.base_unit}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{catName}</td>
                      <td className="px-4 py-3 tabular-nums">
                        <div className="font-semibold text-slate-800">{item.sku}</div>
                        <div className="text-[11px] text-slate-400">{item.barcode ?? 'بدون باركود'}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-600 tabular-nums">
                        {formatCostMilli(item.avg_cost_milli_piasters)}
                      </td>
                      <td className="px-4 py-3 font-extrabold text-slate-900 tabular-nums">
                        {formatEgp(item.sale_price_piasters)}
                      </td>
                      <td className="px-4 py-3 font-bold tabular-nums">
                        <Badge tone={item.is_low_stock ? 'warning' : 'success'}>
                          {item.total_on_hand_base_units} {UNIT_AR[item.base_unit] ?? item.base_unit}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        {isAvailable ? (
                          <Badge tone="success">متاح للبيع</Badge>
                        ) : (
                          <Badge tone="danger">موقوف (86)</Badge>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditDrawer(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>تعديل</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setItemTo86(item)}
                            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-semibold ${
                              isAvailable
                                ? 'border-rose-200 text-rose-700 hover:bg-rose-50'
                                : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                            }`}
                          >
                            {isAvailable ? (
                              <>
                                <Ban className="h-3 w-3" />
                                <span>إيقاف 86</span>
                              </>
                            ) : (
                              <>
                                <CheckCircle2 className="h-3 w-3" />
                                <span>تفعيل</span>
                              </>
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Slide-Over Create/Edit Item Drawer */}
      <Drawer
        open={drawerOpen}
        title={editingItem ? `تعديل المنتج: ${editingItem.name}` : 'إضافة منتج جديد للكتالوج'}
        subtitle="بيانات المنتج، التسعير، الباركود، والرصيد الافتتاحي عند الإنشاء"
        onClose={() => setDrawerOpen(false)}
        wide
        footer={
          <div className="flex justify-end gap-2 text-xs">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
            >
              إلغاء
            </button>
            <button
              type="submit"
              form="catalog-item-form"
              disabled={saveBusy}
              className="rounded-lg bg-indigo-600 px-5 py-2 font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {saveBusy ? 'جاري الحفظ...' : editingItem ? 'حفظ التعديلات' : 'إضافة المنتج'}
            </button>
          </div>
        }
      >
        <form
          id="catalog-item-form"
          onSubmit={(e) => {
            void handleSaveItem(e);
          }}
          className="space-y-4 text-xs"
        >
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="mb-1 block font-semibold text-slate-700">اسم المنتج</label>
              <input
                type="text"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="مثال: تيشيرت بولو كحلي — مقاس L"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium outline-none focus:border-indigo-500"
                required
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">كود الصنف (SKU)</label>
              <input
                type="text"
                disabled={editingItem !== null}
                value={itemSku}
                onChange={(e) => setItemSku(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-bold tabular-nums disabled:bg-slate-100"
                required
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">الباركود (EAN-13)</label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={itemBarcode}
                  onChange={(e) => setItemBarcode(e.target.value)}
                  placeholder="اتركه فارغاً أو اضغط توليد"
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 tabular-nums"
                />
                <button
                  type="button"
                  onClick={generateBarcode}
                  title="توليد باركود تلقائي"
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 font-bold text-indigo-700 hover:bg-indigo-100"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>توليد</span>
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">التصنيف</label>
              <select
                value={itemCategoryId}
                onChange={(e) => setItemCategoryId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold"
              >
                {props.bootstrap.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">النوع والوحدة</label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  disabled={editingItem !== null}
                  value={itemType}
                  onChange={(e) =>
                    setItemType(e.target.value as 'ready_item' | 'recipe_item' | 'raw_ingredient')
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2 py-2 font-semibold disabled:bg-slate-100"
                >
                  <option value="ready_item">منتج بيع جاهز</option>
                  <option value="recipe_item">منتج بوصفة</option>
                  <option value="raw_ingredient">خامة / مكون</option>
                </select>
                <select
                  disabled={editingItem !== null}
                  value={baseUnit}
                  onChange={(e) => setBaseUnit(e.target.value as 'piece' | 'gram' | 'ml')}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-2 font-semibold disabled:bg-slate-100"
                >
                  <option value="piece">قطعة</option>
                  <option value="gram">جرام</option>
                  <option value="ml">مل</option>
                </select>
              </div>
            </div>

            {!editingItem ? (
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  التكلفة المبدئية (ج.م)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={costEgp}
                  onChange={(e) => setCostEgp(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-bold tabular-nums"
                />
              </div>
            ) : null}

            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                سعر البيع بالفرع (ج.م)
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={salePriceEgp}
                onChange={(e) => setSalePriceEgp(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-bold tabular-nums"
                required
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                حد التنبيه وإعادة الطلب
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={reorderLevel}
                onChange={(e) => setReorderLevel(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-bold tabular-nums"
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">محطة التحضير</label>
              <select
                value={prepStation}
                onChange={(e) => setPrepStation(e.target.value as 'none' | 'bar' | 'kitchen')}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold"
              >
                <option value="none">{PREP_STATION_AR['none']}</option>
                <option value="bar">{PREP_STATION_AR['bar']}</option>
                <option value="kitchen">{PREP_STATION_AR['kitchen']}</option>
              </select>
            </div>
          </div>

          {/* Profit margin preview */}
          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
            <span className="font-semibold text-slate-600">هامش الربح المتوقع على الوحدة:</span>
            <Badge tone={marginPct >= 20 ? 'success' : marginPct > 0 ? 'warning' : 'danger'}>
              {marginPct}% ({(priceNum - costNum).toFixed(2)} ج.م)
            </Badge>
          </div>

          {/* Color Swatch Picker */}
          <div>
            <label className="mb-1.5 block font-semibold text-slate-700">
              لون التمييز ببطاقة الكاشير
            </label>
            <div className="flex flex-wrap gap-2">
              {SWATCH_PRESETS.map((s) => (
                <button
                  key={s.hex}
                  type="button"
                  onClick={() => setSwatchColor(s.hex)}
                  title={s.name}
                  className={`h-7 w-7 rounded-lg border-2 transition-transform ${
                    swatchColor === s.hex ? 'scale-110 border-slate-900' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: s.hex }}
                />
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={vatApplicable}
              onChange={(e) => setVatApplicable(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            <span>خاضع لضريبة القيمة المضافة 14%</span>
          </label>

          {/* Optional Opening Stock on Create */}
          {!editingItem ? (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3.5 space-y-2.5">
              <div className="font-bold text-slate-900">
                رصيد مخزني افتتاحي فوري (اختياري — أو أدخل لاحقاً عبر فاتورة شراء)
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">الكمية الافتتاحية</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={openingQty}
                    onChange={(e) => setOpeningQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-bold tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">المخزن</label>
                  <select
                    value={openingWarehouseId}
                    onChange={(e) => setOpeningWarehouseId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold"
                  >
                    {props.bootstrap.warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.branch_name})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          ) : null}
        </form>
      </Drawer>

      {/* New Category Modal */}
      <Modal
        open={catModalOpen}
        title="إضافة تصنيف منتجات جديد"
        onClose={() => setCatModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            void handleCreateCategory(e);
          }}
          className="space-y-3"
        >
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">اسم التصنيف</label>
            <input
              type="text"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="مثال: أحذية رياضية / مشروبات باردة"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCatModalOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
            >
              حفظ التصنيف
            </button>
          </div>
        </form>
      </Modal>

      <ManagerPinModal
        open={itemTo86 !== null}
        title={
          (itemTo86 && props.bootstrap.item_metadata[itemTo86.item_id]?.is_available) === false
            ? `إعادة تفعيل الصنف: ${itemTo86?.name ?? ''}`
            : `إيقاف الصنف (86): ${itemTo86?.name ?? ''}`
        }
        description="تغيير حالة التوافر (86) بالفرع محمي بصلاحية المدير أو المالك ويُسجّل في سجل التدقيق."
        users={props.bootstrap.users}
        defaultReason="تحديث توافر الصنف من دليل المنتجات"
        onCancel={() => setItemTo86(null)}
        onConfirm={handleConfirm86}
      />
    </div>
  );
}
