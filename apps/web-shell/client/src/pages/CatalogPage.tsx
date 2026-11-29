import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Ban,
  ChefHat,
  CheckCircle2,
  Edit3,
  FolderPlus,
  Link2,
  Package,
  Plus,
  RefreshCw,
  Sliders,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { ManagerPinModal, type ManagerPinApproval } from '../components/ManagerPinModal';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Drawer,
  EmptyState,
  FilterBar,
  Modal,
  PageHeader,
  type DataTableColumn,
} from '../components/UiPrimitives';
import {
  apiPost,
  apiPut,
  callKernelAction,
  fetchRecipesAndModifiersApi,
} from '../lib/api';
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
import { useI18n } from '../lib/i18n';
import type { AuthUser, BootstrapData, StockMatrixItem } from '../lib/types';

export function CatalogPage(props: {
  bootstrap: BootstrapData;
  user: AuthUser;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}): JSX.Element {
  const { t, tx } = useI18n();
  const [catalogTab, setCatalogTab] = useState<'items' | 'recipes'>('items');
  const [search, setSearch] = useState<string>('');
  const [catFilter, setCatFilter] = useState<string>('all');

  // Phase 10: Recipes & Modifiers Hub
  const [recipesData, setRecipesData] = useState<
    Awaited<ReturnType<typeof fetchRecipesAndModifiersApi>> | null
  >(null);
  const [recipesLoading, setRecipesLoading] = useState<boolean>(false);
  const [recipeParentId, setRecipeParentId] = useState<string>('');
  const [recipeVariantKey, setRecipeVariantKey] = useState<string>('BASE');
  const [recipeNotes, setRecipeNotes] = useState<string>('');
  const [recipeDraftLines, setRecipeDraftLines] = useState<
    Array<{ ingredient_item_id: string; quantity_base_units: string; yield_factor_bps: string }>
  >([{ ingredient_item_id: '', quantity_base_units: '1', yield_factor_bps: '10000' }]);
  const [recipeBusy, setRecipeBusy] = useState<boolean>(false);

  const [modGroupName, setModGroupName] = useState<string>('');
  const [modMinSelect, setModMinSelect] = useState<string>('0');
  const [modMaxSelect, setModMaxSelect] = useState<string>('2');
  const [modOptionName, setModOptionName] = useState<string>('');
  const [modOptionBehavior, setModOptionBehavior] = useState<'add' | 'free_note' | 'exclude'>('add');
  const [modOptionPriceEgp, setModOptionPriceEgp] = useState<string>('0');
  const [modBusy, setModBusy] = useState<boolean>(false);

  const [attachGroupId, setAttachGroupId] = useState<string>('');
  const [attachItemId, setAttachItemId] = useState<string>('');
  const [attachBusy, setAttachBusy] = useState<boolean>(false);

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
  const [swatchColor, setSwatchColor] = useState<string>(SWATCH_PRESETS[1]?.hex ?? '#1E293B');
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

  const loadRecipesAndModifiers = async (): Promise<void> => {
    setRecipesLoading(true);
    try {
      const data = await fetchRecipesAndModifiersApi(activeBranchId);
      setRecipesData(data);
      if (!recipeParentId && data.recipe_parent_items[0]) {
        setRecipeParentId(data.recipe_parent_items[0].id);
      }
      if (data.ingredient_items[0]) {
        setRecipeDraftLines((prev) =>
          prev.map((l) =>
            l.ingredient_item_id ? l : { ...l, ingredient_item_id: data.ingredient_items[0]!.id },
          ),
        );
      }
      if (!attachGroupId && data.modifier_groups[0]) {
        setAttachGroupId(data.modifier_groups[0].id);
      }
      if (!attachItemId && props.bootstrap.stock_matrix.items[0]) {
        setAttachItemId(props.bootstrap.stock_matrix.items[0].item_id);
      }
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setRecipesLoading(false);
    }
  };

  useEffect(() => {
    if (catalogTab === 'recipes') {
      void loadRecipesAndModifiers();
    }
  }, [catalogTab, activeBranchId]);

  const handleSaveRecipe = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const validLines = recipeDraftLines.filter(
      (l) => l.ingredient_item_id && Number.parseInt(l.quantity_base_units, 10) > 0,
    );
    if (!recipeParentId || validLines.length === 0) {
      props.notify('error', tx('اختر الصنف والمكونات أولاً.', 'Select parent item and ingredients.'));
      return;
    }
    setRecipeBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.recipe.set',
        payload: {
          parent_item_id: recipeParentId,
          variant_key: recipeVariantKey.trim() || 'BASE',
          notes: recipeNotes.trim() || undefined,
          lines: validLines.map((l) => ({
            ingredient_item_id: l.ingredient_item_id,
            quantity_base_units: Math.max(1, Number.parseInt(l.quantity_base_units, 10) || 1),
            yield_factor_bps: Math.min(
              10000,
              Math.max(100, Number.parseInt(l.yield_factor_bps, 10) || 10000),
            ),
          })),
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setRecipeNotes('');
      props.notify('success', tx('تم حفظ الوصفة وتحديث التكلفة.', 'Recipe saved and costed.'));
      await Promise.all([loadRecipesAndModifiers(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setRecipeBusy(false);
    }
  };

  const handleCreateModifierGroup = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!modGroupName.trim() || !modOptionName.trim()) return;
    setModBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.modifierGroup.create',
        payload: {
          name: modGroupName.trim(),
          min_select: Math.max(0, Number.parseInt(modMinSelect, 10) || 0),
          max_select: Math.max(1, Number.parseInt(modMaxSelect, 10) || 1),
          modifiers: [
            {
              name: modOptionName.trim(),
              modifier_behavior: modOptionBehavior,
              price_piasters: parseEgpToPiasters(modOptionPriceEgp),
            },
          ],
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      setModGroupName('');
      setModOptionName('');
      setModOptionPriceEgp('0');
      props.notify('success', tx('تم إنشاء مجموعة الإضافات.', 'Modifier group created.'));
      await Promise.all([loadRecipesAndModifiers(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setModBusy(false);
    }
  };

  const handleAttachModifierGroup = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!attachGroupId || !attachItemId) return;
    setAttachBusy(true);
    try {
      await callKernelAction({
        action: 'inventory.modifier.attachToItem',
        payload: {
          group_id: attachGroupId,
          item_id: attachItemId,
        },
        actorId: props.user.id,
        deviceId: activeDeviceId,
      });
      props.notify('success', tx('تم ربط الإضافة بالصنف.', 'Modifier attached to item.'));
      await Promise.all([loadRecipesAndModifiers(), props.onRefresh()]);
    } catch (err: unknown) {
      props.notify('error', translateErrorAr(err instanceof Error ? err.message : String(err)));
    } finally {
      setAttachBusy(false);
    }
  };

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
    setSwatchColor('#1E293B');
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
    setSwatchColor(props.bootstrap.item_swatches[item.item_id] ?? '#1E293B');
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

  const filteredItems = useMemo(() => {
    return props.bootstrap.stock_matrix.items.filter((item) => {
      if (catFilter !== 'all' && item.category_id !== catFilter) return false;
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        (item.barcode ?? '').toLowerCase().includes(q)
      );
    });
  }, [props.bootstrap.stock_matrix.items, catFilter, search]);

  const columns: DataTableColumn<StockMatrixItem>[] = [
    {
      key: 'name',
      header: 'المنتج',
      sortable: true,
      sortValue: (i) => i.name,
      render: (item) => {
        const meta = props.bootstrap.item_metadata[item.item_id];
        const swatch = props.bootstrap.item_swatches[item.item_id] ?? '#1E293B';
        return (
          <div className="flex items-center gap-2.5">
            <span
              className="h-4 w-4 shrink-0 rounded border border-[var(--outline-subtle)]"
              style={{ backgroundColor: swatch }}
            />
            <div>
              <div className="font-bold text-[var(--ink-primary)]">{item.name}</div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                {ITEM_TYPE_AR[meta?.item_type ?? 'ready_item']} ·{' '}
                {UNIT_AR[item.base_unit] ?? item.base_unit}
              </div>
            </div>
          </div>
        );
      },
    },
    {
      key: 'category',
      header: 'التصنيف',
      render: (item) => (
        <span className="text-[var(--ink-secondary)]">
          {props.bootstrap.categories.find((c) => c.id === item.category_id)?.name ?? 'عام'}
        </span>
      ),
    },
    {
      key: 'sku',
      header: 'SKU / الباركود',
      numeric: true,
      sortable: true,
      sortValue: (i) => i.sku,
      render: (item) => (
        <div>
          <div className="font-semibold text-[var(--ink-primary)]">{item.sku}</div>
          <div className="text-[11px] text-[var(--ink-muted)]">
            {item.barcode ?? 'بدون باركود'}
          </div>
        </div>
      ),
    },
    {
      key: 'avg_cost',
      header: 'متوسط التكلفة',
      numeric: true,
      sortable: true,
      sortValue: (i) => i.avg_cost_milli_piasters,
      render: (item) => (
        <span className="text-[var(--ink-secondary)]">
          {formatCostMilli(item.avg_cost_milli_piasters)}
        </span>
      ),
    },
    {
      key: 'sale_price',
      header: 'سعر البيع',
      numeric: true,
      sortable: true,
      sortValue: (i) => i.sale_price_piasters,
      render: (item) => (
        <span className="font-extrabold text-[var(--ink-primary)]">
          {formatEgp(item.sale_price_piasters)}
        </span>
      ),
    },
    {
      key: 'stock',
      header: 'إجمالي المخزون',
      numeric: true,
      sortable: true,
      sortValue: (i) => i.total_on_hand_base_units,
      render: (item) => (
        <Badge tone={item.is_low_stock ? 'warning' : 'success'}>
          {item.total_on_hand_base_units} {UNIT_AR[item.base_unit] ?? item.base_unit}
        </Badge>
      ),
    },
    {
      key: 'availability',
      header: 'الحالة',
      render: (item) => {
        const meta = props.bootstrap.item_metadata[item.item_id];
        const isAvailable = meta ? meta.is_available : true;
        return isAvailable ? (
          <Badge tone="success">متاح للبيع</Badge>
        ) : (
          <Badge tone="danger">موقوف (86)</Badge>
        );
      },
    },
    {
      key: 'actions',
      header: 'إجراءات',
      render: (item) => {
        const meta = props.bootstrap.item_metadata[item.item_id];
        const isAvailable = meta ? meta.is_available : true;
        return (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => openEditDrawer(item)}
              icon={<Edit3 className="h-3 w-3" aria-hidden="true" />}
            >
              تعديل
            </Button>
            <Button
              type="button"
              variant={isAvailable ? 'danger' : 'secondary'}
              size="sm"
              onClick={() => setItemTo86(item)}
              icon={
                isAvailable ? (
                  <Ban className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                )
              }
            >
              {isAvailable ? 'إيقاف 86' : 'تفعيل'}
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('catalogTitle')}
        subtitle={tx('المنتجات والأسعار والتصنيفات والباركود', 'Products, pricing, categories, and barcodes')}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setCatModalOpen(true)}
              icon={<FolderPlus className="h-4 w-4" aria-hidden="true" />}
            >
              {tx('تصنيف جديد', 'New Category')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={openCreateDrawer}
              icon={<Plus className="h-4 w-4" aria-hidden="true" />}
            >
              {tx('صنف جديد', 'New Item')}
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap gap-2 border-b border-[var(--outline-subtle)] pb-3">
        <Button
          type="button"
          variant={catalogTab === 'items' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setCatalogTab('items')}
          icon={<Package className="h-4 w-4" aria-hidden="true" />}
        >
          {tx('المنتجات والأسعار', 'Items & Pricing')}
        </Button>
        <Button
          type="button"
          variant={catalogTab === 'recipes' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setCatalogTab('recipes')}
          icon={<ChefHat className="h-4 w-4" aria-hidden="true" />}
        >
          {tx('الوصفات والإضافات', 'Recipes & Modifiers')}
        </Button>
      </div>

      {catalogTab === 'items' ? (
        <>
          <FilterBar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="بحث بالاسم أو SKU أو الباركود..."
            activeChip={catFilter}
            onChipChange={setCatFilter}
            hasActiveFilters={catFilter !== 'all'}
            onReset={() => {
              setSearch('');
              setCatFilter('all');
            }}
            chips={[
              { id: 'all', label: 'كل التصنيفات', count: props.bootstrap.stock_matrix.items.length },
              ...props.bootstrap.categories.map((cat) => ({
                id: cat.id,
                label: cat.name,
              })),
            ]}
          />

          <DataTable
            columns={columns}
            rows={filteredItems}
            getRowKey={(i) => i.item_id}
            caption="دليل المنتجات والأسعار"
            emptyState={
              <EmptyState
                icon={<Package className="h-6 w-6" />}
                title="لا توجد منتجات مسجّلة حتى الآن"
                description="ابدأ بإضافة أول منتج في نشاطك (ملابس، إكسسوارات، أو مشروبات ومأكولات) ليظهر في الكاشير والمخزن فوراً."
                action={
                  <Button
                    type="button"
                    variant="primary"
                    onClick={openCreateDrawer}
                    icon={<Plus className="h-4 w-4" aria-hidden="true" />}
                  >
                    إضافة أول منتج
                  </Button>
                }
              />
            }
          />
        </>
      ) : (
        <div className="space-y-6">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              {tx('تكلفة الوصفات والإضافات', 'Recipe Costing & Modifiers')}
            </h3>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={recipesLoading}
              onClick={() => void loadRecipesAndModifiers()}
              icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              {tx('تحديث البيانات', 'Refresh Data')}
            </Button>
          </div>

          <div className="grid gap-6 xl:grid-cols-2">
            {/* Recipe BOM Builder & Cost Margin Table */}
            <Card className="space-y-4 p-5">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('تركيب وصفة جديدة', 'Configure Recipe BOM')}
                  </h4>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {tx('احتساب تلقائي لتكلفة الخامات وهامش الربح بالمليم', 'Automatic live food-cost and gross margin tracking')}
                  </p>
                </div>
                <ChefHat className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              </div>

              <form
                onSubmit={(e) => {
                  void handleSaveRecipe(e);
                }}
                className="space-y-3 text-xs"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('الصنف النهائي', 'Finished Item')}
                    </label>
                    <select
                      value={recipeParentId}
                      onChange={(e) => setRecipeParentId(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-semibold"
                    >
                      {(recipesData?.recipe_parent_items ?? []).map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.name} ({formatEgp(it.sale_price_piasters)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('الحجم / النسخة', 'Variant Key')}
                    </label>
                    <input
                      type="text"
                      value={recipeVariantKey}
                      onChange={(e) => setRecipeVariantKey(e.target.value)}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 font-mono"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  {recipeDraftLines.map((line, idx) => (
                    <div
                      key={idx}
                      className="grid gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2 sm:grid-cols-12"
                    >
                      <select
                        value={line.ingredient_item_id}
                        onChange={(e) =>
                          setRecipeDraftLines((prev) =>
                            prev.map((r, rIdx) =>
                              rIdx === idx ? { ...r, ingredient_item_id: e.target.value } : r,
                            ),
                          )
                        }
                        className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-semibold sm:col-span-5"
                      >
                        {(recipesData?.ingredient_items ?? []).map((ing) => (
                          <option key={ing.id} value={ing.id}>
                            {ing.name} ({UNIT_AR[ing.base_unit] ?? ing.base_unit})
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={line.quantity_base_units}
                        onChange={(e) =>
                          setRecipeDraftLines((prev) =>
                            prev.map((r, rIdx) =>
                              rIdx === idx ? { ...r, quantity_base_units: e.target.value } : r,
                            ),
                          )
                        }
                        placeholder={tx('الكمية', 'Qty')}
                        className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 tabular-nums sm:col-span-3"
                      />
                      <input
                        type="number"
                        min="100"
                        max="10000"
                        step="100"
                        value={line.yield_factor_bps}
                        onChange={(e) =>
                          setRecipeDraftLines((prev) =>
                            prev.map((r, rIdx) =>
                              rIdx === idx ? { ...r, yield_factor_bps: e.target.value } : r,
                            ),
                          )
                        }
                        placeholder="10000"
                        title={tx('معامل الصافي (10000 = 100%)', 'Yield factor bps (10000 = 100%)')}
                        className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 tabular-nums sm:col-span-3"
                      />
                      <button
                        type="button"
                        disabled={recipeDraftLines.length <= 1}
                        onClick={() =>
                          setRecipeDraftLines((prev) => prev.filter((_, rIdx) => rIdx !== idx))
                        }
                        className="inline-flex items-center justify-center rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-1.5 text-[var(--ink-muted)] hover:text-[var(--tone-danger-ink)] disabled:opacity-40 sm:col-span-1"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      setRecipeDraftLines((prev) => [
                        ...prev,
                        {
                          ingredient_item_id: recipesData?.ingredient_items[0]?.id ?? '',
                          quantity_base_units: '1',
                          yield_factor_bps: '10000',
                        },
                      ])
                    }
                    icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {tx('إضافة خامة', 'Add Line')}
                  </Button>
                  <Button type="submit" variant="primary" size="sm" loading={recipeBusy}>
                    {tx('حفظ الوصفة', 'Save Recipe')}
                  </Button>
                </div>
              </form>

              <div className="space-y-2 border-t border-[var(--outline-subtle)] pt-3">
                {(recipesData?.recipes ?? []).map((rec) => (
                  <div
                    key={rec.recipe_id}
                    className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-[var(--ink-primary)]">
                          {rec.parent_item_name}
                        </span>{' '}
                        <Badge tone="neutral">{rec.variant_key}</Badge>
                      </div>
                      <div className="flex items-center gap-2 tabular-nums">
                        <span className="text-[var(--ink-secondary)]">
                          {tx('التكلفة', 'Cost')}: {formatEgp(rec.food_cost_piasters)}
                        </span>
                        <Badge tone={rec.gross_margin_bps >= 3000 ? 'success' : 'warning'}>
                          {tx('هامش', 'Margin')}: {(rec.gross_margin_bps / 100).toFixed(1)}%
                        </Badge>
                      </div>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-[var(--ink-muted)]">
                      {rec.lines.map((l) => (
                        <span
                          key={l.id}
                          className="rounded bg-[var(--surface-base)] px-2 py-0.5 border border-[var(--outline-subtle)]"
                        >
                          {l.ingredient_name}: {l.quantity_base_units} {UNIT_AR[l.base_unit] ?? l.base_unit}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Card>

            {/* Modifier Groups & Attach to Item */}
            <Card className="space-y-4 p-5">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-bold text-[var(--ink-primary)]">
                    {tx('مجموعات الإضافات والخيارات', 'Modifier Groups & Options')}
                  </h4>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {tx('إضافات مدفوعة أو ملاحظات مجانية مرتبطة بأصناف الكاشير', 'Paid add-ons and preparation notes attached to items')}
                  </p>
                </div>
                <Sliders className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              </div>

              <form
                onSubmit={(e) => {
                  void handleCreateModifierGroup(e);
                }}
                className="space-y-3 rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 text-xs"
              >
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                      {tx('اسم المجموعة', 'Group Name')}
                    </label>
                    <input
                      type="text"
                      value={modGroupName}
                      onChange={(e) => setModGroupName(e.target.value)}
                      placeholder={tx('مثال: إضافات الجبنة', 'e.g. Cheese Add-ons')}
                      className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                      required
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                        {tx('حد أدنى', 'Min')}
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={modMinSelect}
                        onChange={(e) => setModMinSelect(e.target.value)}
                        className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                        {tx('حد أقصى', 'Max')}
                      </label>
                      <input
                        type="number"
                        min="1"
                        value={modMaxSelect}
                        onChange={(e) => setModMaxSelect(e.target.value)}
                        className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1"
                      />
                    </div>
                  </div>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <input
                    type="text"
                    value={modOptionName}
                    onChange={(e) => setModOptionName(e.target.value)}
                    placeholder={tx('أول خيار (مثال: دبل جبنة)', 'First option name')}
                    className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5"
                    required
                  />
                  <select
                    value={modOptionBehavior}
                    onChange={(e) =>
                      setModOptionBehavior(e.target.value as 'add' | 'free_note' | 'exclude')
                    }
                    className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-semibold"
                  >
                    <option value="add">{tx('إضافة بسعر', 'Paid Add-on')}</option>
                    <option value="free_note">{tx('ملاحظة تحضير', 'Prep Note')}</option>
                    <option value="exclude">{tx('بدون مكون', 'Exclude')}</option>
                  </select>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={modOptionPriceEgp}
                    onChange={(e) => setModOptionPriceEgp(e.target.value)}
                    placeholder={tx('السعر (ج.م)', 'Price (EGP)')}
                    className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div className="flex justify-end">
                  <Button type="submit" variant="primary" size="sm" loading={modBusy}>
                    {tx('إضافة مجموعة', 'Create Group')}
                  </Button>
                </div>
              </form>

              <form
                onSubmit={(e) => {
                  void handleAttachModifierGroup(e);
                }}
                className="flex flex-wrap items-end gap-2 text-xs"
              >
                <div className="flex-1 min-w-[140px]">
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('المجموعة', 'Modifier Group')}
                  </label>
                  <select
                    value={attachGroupId}
                    onChange={(e) => setAttachGroupId(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-semibold"
                  >
                    {(recipesData?.modifier_groups ?? []).map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex-1 min-w-[140px]">
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    {tx('ربط بصنف', 'Target Item')}
                  </label>
                  <select
                    value={attachItemId}
                    onChange={(e) => setAttachItemId(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-1 font-semibold"
                  >
                    {props.bootstrap.stock_matrix.items.map((it) => (
                      <option key={it.item_id} value={it.item_id}>
                        {it.name}
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  loading={attachBusy}
                  icon={<Link2 className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  {tx('ربط بالصنف', 'Attach Item')}
                </Button>
              </form>

              <div className="space-y-2 border-t border-[var(--outline-subtle)] pt-3">
                {(recipesData?.modifier_groups ?? []).map((grp) => (
                  <div
                    key={grp.id}
                    className="rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[var(--ink-primary)]">{grp.name}</span>
                      <Badge tone="neutral">
                        {grp.min_select}..{grp.max_select}
                      </Badge>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
                      {grp.modifiers.map((m) => (
                        <Badge key={m.id} tone="info">
                          {m.name} {m.price_piasters > 0 ? `+${formatEgp(m.price_piasters)}` : ''}
                        </Badge>
                      ))}
                    </div>
                    {grp.linked_items.length > 0 ? (
                      <div className="mt-1.5 text-[11px] text-[var(--ink-muted)]">
                        {tx('مرتبط بـ', 'Linked')}:{' '}
                        {grp.linked_items.map((li) => li.item_name).join('، ')}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>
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
            <Button type="button" variant="secondary" size="sm" onClick={() => setDrawerOpen(false)}>
              إلغاء
            </Button>
            <Button
              type="submit"
              form="catalog-item-form"
              variant="primary"
              size="sm"
              disabled={saveBusy}
              loading={saveBusy}
            >
              {saveBusy ? 'جاري الحفظ...' : editingItem ? 'حفظ التعديلات' : 'إضافة المنتج'}
            </Button>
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
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                اسم المنتج
              </label>
              <input
                type="text"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="مثال: تيشيرت بولو كحلي — مقاس L"
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm font-medium text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                required
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                كود الصنف (SKU)
              </label>
              <input
                type="text"
                disabled={editingItem !== null}
                value={itemSku}
                onChange={(e) => setItemSku(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-bold text-[var(--ink-primary)] tabular-nums disabled:bg-[var(--surface-subtle)]"
                required
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                الباركود (EAN-13)
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={itemBarcode}
                  onChange={(e) => setItemBarcode(e.target.value)}
                  placeholder="اتركه فارغاً أو اضغط توليد"
                  className="min-h-[var(--control-height)] flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-[var(--ink-primary)] tabular-nums"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={generateBarcode}
                  title="توليد باركود تلقائي"
                  icon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  توليد
                </Button>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">التصنيف</label>
              <select
                value={itemCategoryId}
                onChange={(e) => setItemCategoryId(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              >
                {props.bootstrap.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                النوع والوحدة
              </label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  disabled={editingItem !== null}
                  value={itemType}
                  onChange={(e) =>
                    setItemType(e.target.value as 'ready_item' | 'recipe_item' | 'raw_ingredient')
                  }
                  className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-2 font-semibold text-[var(--ink-primary)] disabled:bg-[var(--surface-subtle)]"
                >
                  <option value="ready_item">منتج بيع جاهز</option>
                  <option value="recipe_item">منتج بوصفة</option>
                  <option value="raw_ingredient">خامة / مكون</option>
                </select>
                <select
                  disabled={editingItem !== null}
                  value={baseUnit}
                  onChange={(e) => setBaseUnit(e.target.value as 'piece' | 'gram' | 'ml')}
                  className="min-h-[var(--control-height)] rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2 py-2 font-semibold text-[var(--ink-primary)] disabled:bg-[var(--surface-subtle)]"
                >
                  <option value="piece">قطعة</option>
                  <option value="gram">جرام</option>
                  <option value="ml">مل</option>
                </select>
              </div>
            </div>

            {!editingItem ? (
              <div>
                <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                  التكلفة المبدئية (ج.م)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={costEgp}
                  onChange={(e) => setCostEgp(e.target.value)}
                  className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-bold text-[var(--ink-primary)] tabular-nums"
                />
              </div>
            ) : null}

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                سعر البيع بالفرع (ج.م)
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={salePriceEgp}
                onChange={(e) => setSalePriceEgp(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-bold text-[var(--ink-primary)] tabular-nums"
                required
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                حد التنبيه وإعادة الطلب
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={reorderLevel}
                onChange={(e) => setReorderLevel(e.target.value)}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-bold text-[var(--ink-primary)] tabular-nums"
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                محطة التحضير
              </label>
              <select
                value={prepStation}
                onChange={(e) => setPrepStation(e.target.value as 'none' | 'bar' | 'kitchen')}
                className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 font-semibold text-[var(--ink-primary)]"
              >
                <option value="none">{PREP_STATION_AR['none']}</option>
                <option value="bar">{PREP_STATION_AR['bar']}</option>
                <option value="kitchen">{PREP_STATION_AR['kitchen']}</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] px-3.5 py-2.5">
            <span className="font-semibold text-[var(--ink-secondary)]">
              هامش الربح المتوقع على الوحدة:
            </span>
            <Badge tone={marginPct >= 20 ? 'success' : marginPct > 0 ? 'warning' : 'danger'}>
              {marginPct}% ({(priceNum - costNum).toFixed(2)} ج.م)
            </Badge>
          </div>

          <div>
            <label className="mb-1.5 block font-semibold text-[var(--ink-secondary)]">
              لون التمييز ببطاقة الكاشير
            </label>
            <div className="flex flex-wrap gap-2">
              {SWATCH_PRESETS.map((s) => (
                <button
                  key={s.hex}
                  type="button"
                  onClick={() => setSwatchColor(s.hex)}
                  title={s.name}
                  aria-label={s.name}
                  className={`h-7 w-7 rounded-[var(--radius-control)] border-2 transition-transform ${
                    swatchColor === s.hex
                      ? 'scale-110 border-[var(--ink-primary)]'
                      : 'border-transparent'
                  }`}
                  style={{ backgroundColor: s.hex }}
                />
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 font-semibold text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={vatApplicable}
              onChange={(e) => setVatApplicable(e.target.checked)}
              className="rounded border-[var(--outline-strong)]"
            />
            <span>خاضع لضريبة القيمة المضافة 14%</span>
          </label>

          {!editingItem ? (
            <div className="space-y-2.5 rounded-[var(--radius-card)] border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] p-3.5">
              <div className="font-bold text-[var(--tone-info-ink)]">
                رصيد مخزني افتتاحي فوري (اختياري — أو أدخل لاحقاً عبر فاتورة شراء)
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">
                    الكمية الافتتاحية
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={openingQty}
                    onChange={(e) => setOpeningQty(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-1.5 font-bold text-[var(--ink-primary)] tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[var(--ink-secondary)]">المخزن</label>
                  <select
                    value={openingWarehouseId}
                    onChange={(e) => setOpeningWarehouseId(e.target.value)}
                    className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-1.5 font-semibold text-[var(--ink-primary)]"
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
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
              اسم التصنيف
            </label>
            <input
              type="text"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="مثال: أحذية رياضية / مشروبات باردة"
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              required
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setCatModalOpen(false)}
            >
              {t('cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm">
              {t('save')}
            </Button>
          </div>
        </form>

        {props.bootstrap.categories.length > 0 ? (
          <div className="mt-4 space-y-2 border-t border-[var(--outline-subtle)] pt-3">
            <div className="text-xs font-bold text-[var(--ink-secondary)]">
              {tx('تعديل التصنيفات الحالية', 'Rename Categories')}
            </div>
            <div className="max-h-48 space-y-1.5 overflow-y-auto">
              {props.bootstrap.categories.map((cat) => (
                <form
                  key={cat.id}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fd = new FormData(e.currentTarget);
                    const rawCat = fd.get('cat_name');
                    const nextName = typeof rawCat === 'string' ? rawCat.trim() : '';
                    if (!nextName || nextName === cat.name) return;
                    void callKernelAction({
                      action: 'inventory.category.update',
                      payload: { category_id: cat.id, name: nextName },
                      actorId: props.user.id,
                      deviceId: activeDeviceId,
                    })
                      .then(async () => {
                        props.notify('success', tx('تم تحديث التصنيف', 'Category updated'));
                        await props.onRefresh();
                      })
                      .catch((err: unknown) => {
                        props.notify(
                          'error',
                          translateErrorAr(err instanceof Error ? err.message : String(err)),
                        );
                      });
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    name="cat_name"
                    type="text"
                    defaultValue={cat.name}
                    className="h-8 flex-1 rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-2.5 text-xs text-[var(--ink-primary)]"
                    required
                  />
                  <Button type="submit" variant="secondary" size="sm">
                    {t('save')}
                  </Button>
                </form>
              ))}
            </div>
          </div>
        ) : null}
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
