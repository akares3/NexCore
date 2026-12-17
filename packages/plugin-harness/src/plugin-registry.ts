import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { defineAction, executeRegisteredAction } from '@nexcore/core';
import type {
  NexCorePluginManifest,
  PluginRuntimeStatus,
  PluginUiSlotDescriptor,
  PluginUiSlotKind,
  VerticalPresetDefinition,
  VerticalPresetName,
} from './types.js';

interface VerticalPresetMetadata {
  id: VerticalPresetName;
  label_ar: string;
  label_en: string;
  description_ar: string;
  nexcash_mode?: string;
}

const VERTICAL_PRESET_METADATA: readonly VerticalPresetMetadata[] = [
  {
    id: 'retail',
    label_ar: 'التجزئة والمحلات',
    label_en: 'Retail',
    description_ar: 'كاشير سريع بالباركود، مخازن متعددة الفروع، محاسبة موحدة، تقارير ديناميكية، عملاء، ولوحة مالك.',
    nexcash_mode: 'retail',
  },
  {
    id: 'fnb',
    label_ar: 'المطاعم والكافيهات',
    label_en: 'Food & Beverage',
    description_ar: 'كاشير مطاعم مع شاشة مطبخ وبار (KDS)، طاولات، وصفات، مخازن، تقارير، ومحاسبة موحدة.',
    nexcash_mode: 'fnb',
  },
  {
    id: 'services',
    label_ar: 'شركات الخدمات والمكاتب',
    label_en: 'Services',
    description_ar: 'محاسبة موحدة وتقارير ديناميكية وعملاء ولوحة مالك بدون كاشير أو مطبخ (مع مرونة تشغيل أي إضافة لاحقاً).',
  },
  {
    id: 'contracting',
    label_ar: 'المقاولات والمشاريع',
    label_en: 'Contracting',
    description_ar: 'محاسبة موحدة وتقارير ومخازن خامات وعملاء بدون كاشير، مع مرونة تشغيل أي إضافة لاحقاً.',
  },
  {
    id: 'furniture',
    label_ar: 'الموبيليا والتصنيع',
    label_en: 'Furniture & Manufacturing',
    description_ar: 'محاسبة موحدة وتقارير ومخازن خامات ومعارض وعملاء بدون كاشير، مع مرونة تشغيل أي إضافة لاحقاً.',
  },
  {
    id: 'hybrid',
    label_ar: 'نشاط مختلط (تجزئة + كافيه)',
    label_en: 'Hybrid',
    description_ar: 'يجمع بين نقطة بيع التجزئة وشاشة المطبخ والكافيه وتقارير ذكية على دفتر مالي واحد.',
    nexcash_mode: 'hybrid',
  },
];

function sortManifestsTopologically(
  manifests: readonly NexCorePluginManifest[],
): NexCorePluginManifest[] {
  const byId = new Map(manifests.map((m) => [m.id, m]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: NexCorePluginManifest[] = [];

  const visit = (manifest: NexCorePluginManifest): void => {
    if (visited.has(manifest.id) || visiting.has(manifest.id)) {
      return;
    }
    visiting.add(manifest.id);
    for (const reqId of manifest.requires) {
      const req = byId.get(reqId);
      if (req) {
        visit(req);
      }
    }
    visiting.delete(manifest.id);
    visited.add(manifest.id);
    ordered.push(manifest);
  };

  for (const manifest of manifests) {
    visit(manifest);
  }
  return ordered;
}

export function buildVerticalPresets(
  manifests: readonly NexCorePluginManifest[] = BUILTIN_NEXCORE_PLUGINS,
): Readonly<Record<VerticalPresetName, VerticalPresetDefinition>> {
  const orderedManifests = sortManifestsTopologically(
    manifests.filter((m) => m.availability !== 'coming_soon'),
  );
  const result = {} as Record<VerticalPresetName, VerticalPresetDefinition>;

  for (const meta of VERTICAL_PRESET_METADATA) {
    const tagged = orderedManifests.filter((m) => m.preset_tags?.includes(meta.id));
    const taggedSet = new Set(tagged.map((m) => m.id));
    for (const manifest of tagged) {
      for (const reqId of manifest.requires) {
        if (!taggedSet.has(reqId)) {
          throw new Error(
            `PRESET_MISSING_DEPENDENCY: preset '${meta.id}' enables '${manifest.id}' without required '${reqId}'`,
          );
        }
      }
    }

    result[meta.id] = {
      id: meta.id,
      label_ar: meta.label_ar,
      label_en: meta.label_en,
      description_ar: meta.description_ar,
      enabled_plugins: tagged.map((m) => m.id),
      ...(meta.nexcash_mode ? { nexcash_mode: meta.nexcash_mode } : {}),
    };
  }

  return result;
}

export function isVerticalPresetName(raw: string): raw is VerticalPresetName {
  return Object.prototype.hasOwnProperty.call(VERTICAL_PRESET_DEFINITIONS, raw);
}

export function getBranchActivePreset(db: DatabaseSync, branchId: string): VerticalPresetName {
  const row = db
    .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
    .get(`branch_preset:${branchId}`, branchId) as { value_json: string } | undefined;
  if (row) {
    try {
      const parsed = JSON.parse(row.value_json) as { preset?: string };
      if (typeof parsed.preset === 'string' && isVerticalPresetName(parsed.preset)) {
        return parsed.preset;
      }
    } catch {
      // fall through
    }
  }
  // Canonical plugin_state fallback (with legacy plugin_enabled compatibility)
  const cashRow =
    (db
      .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
      .get('plugin_state:nexcore.plugin.nexcash', branchId) as { value_json: string } | undefined) ??
    (db
      .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
      .get('plugin_enabled:nexcore.plugin.nexcash', branchId) as { value_json: string } | undefined);
  if (cashRow) {
    try {
      const parsed = JSON.parse(cashRow.value_json) as { config?: { mode?: string } };
      const mode = parsed.config?.mode;
      if (typeof mode === 'string' && isVerticalPresetName(mode)) {
        return mode;
      }
    } catch {
      // fall through
    }
  }
  return 'retail';
}

export const BUILTIN_NEXCORE_PLUGINS: readonly NexCorePluginManifest[] = [
  {
    id: 'nexcore.plugin.nexcash',
    brand_name: 'NexCash',
    title_ar: 'نقطة البيع والكاشير',
    description_ar: 'بيع سريع بالباركود والصور، قفل الأسعار ومنع البيع تحت التكلفة، والتقفيل الأعمى للوردية.',
    version: '1.0.0',
    vertical: 'retail',
    billing_tier: 'commercial',
    kernel_module: 'pos',
    requires: ['nexcore.plugin.nexstock', 'nexcore.plugin.nexbooks'],
    actions: [
      'pos.shift.open',
      'pos.shift.closeBlind',
      'pos.order.create',
      'pos.order.addItems',
      'pos.order.applyDiscount',
      'pos.order.overrideItemPrice',
      'pos.order.payAndComplete',
      'pos.order.refund',
      'pos.item.lookupByBarcode',
      'pos.shift.zReportSummary',
    ],
    action_prefixes: ['pos.'],
    explicit_actions: [],
    preset_tags: ['retail', 'fnb', 'hybrid'],
    ui_slots: [
      {
        slot_id: 'nexcash.pos.screen',
        kind: 'sidebar_route',
        route: '/pos',
        label_ar: 'الكاشير',
        label_en: 'NexCash POS',
        order: 10,
      },
      {
        slot_id: 'nexcash.shift.screen',
        kind: 'sidebar_route',
        route: '/shifts',
        label_ar: 'الورديات',
        label_en: 'Shifts',
        order: 20,
      },
    ],
    default_enabled: true,
    availability: 'builtin',
    icon: 'cashier',
    logo_url: '/brand/nc-icon.png',
  },
  {
    id: 'nexcore.plugin.nexstock',
    brand_name: 'NexStock',
    title_ar: 'المخازن والفروع والمشتريات',
    description_ar: 'مصفوفة أرصدة كل الفروع بالقطعة، تحويلات بين الفروع بخطوتين (إرسال←استلام)، ومشتريات الموردين.',
    version: '1.0.0',
    vertical: 'core',
    billing_tier: 'commercial',
    kernel_module: 'inventory',
    requires: [],
    actions: [
      'inventory.item.create',
      'inventory.stock.opening',
      'inventory.stock.recordPurchase',
      'inventory.stock.getBalances',
      'inventory.stock.branchMatrix',
      'inventory.transfer.dispatch',
      'inventory.transfer.confirmReceive',
      'inventory.transfer.list',
      'inventory.stock.reconcile',
      'inventory.recipe.list',
      'inventory.modifier.list',
      'inventory.modifier.attachToItem',
      'inventory.duplicateGuard.check',
    ],
    action_prefixes: ['inventory.'],
    explicit_actions: [],
    preset_tags: ['retail', 'fnb', 'contracting', 'furniture', 'hybrid'],
    ui_slots: [
      {
        slot_id: 'nexstock.matrix.screen',
        kind: 'sidebar_route',
        route: '/stock',
        label_ar: 'المخازن والفروع',
        label_en: 'NexStock',
        order: 30,
      },
      {
        slot_id: 'nexstock.lowstock.widget',
        kind: 'dashboard_widget',
        label_ar: 'تنبيهات نواقص المخزون',
        label_en: 'Low Stock Alerts',
        order: 20,
      },
    ],
    default_enabled: true,
    availability: 'builtin',
    icon: 'inventory',
  },
  {
    id: 'nexcore.plugin.nexbooks',
    brand_name: 'NexBooks',
    title_ar: 'المحاسبة والضرائب والتقارير',
    description_ar: 'شجرة الـ 35 حساب، القيود التلقائية، ضريبة القيمة المضافة، المصروفات، وتصدير Excel أوفلاين.',
    version: '1.0.0',
    vertical: 'core',
    billing_tier: 'core_free',
    kernel_module: 'accounting',
    requires: [],
    actions: [
      'accounting.expense.record',
      'accounting.reports.balances',
      'accounting.reports.dailyProfitLoss',
      'accounting.reports.vat',
      'accounting.reports.dailyExport',
      'accounting.overview.read',
      'accounting.period.close',
      'accounting.ledgerPreview',
      'accounting.backofficeExpense.create',
      'accounting.backofficeExpense.list',
      'accounting.supplierBill.create',
      'accounting.supplierBill.list',
      'accounting.fixedAsset.register',
      'accounting.fixedAsset.list',
      'accounting.branchCutoff.set',
    ],
    action_prefixes: ['accounting.'],
    explicit_actions: [],
    preset_tags: ['retail', 'fnb', 'services', 'contracting', 'furniture', 'hybrid'],
    ui_slots: [
      {
        slot_id: 'nexbooks.reports.screen',
        kind: 'sidebar_route',
        route: '/accounting',
        label_ar: 'الحسابات والضرائب',
        label_en: 'NexBooks',
        order: 50,
      },
    ],
    default_enabled: true,
    availability: 'builtin',
    icon: 'ledger',
  },
  {
    id: 'nexcore.plugin.nexreports',
    brand_name: 'NexReports',
    title_ar: 'مركز التقارير الديناميكية',
    description_ar: 'تقارير الميزانية والأستاذ العام وأعمار الديون والربحية ومطابقة المخزون مع بناء تقارير مخصصة بالفلاتر.',
    version: '1.0.0',
    vertical: 'reports',
    billing_tier: 'commercial',
    requires: ['nexcore.plugin.nexbooks'],
    actions: [
      'reports.catalog.list',
      'reports.builtin.balanceSheet',
      'reports.builtin.glDetail',
      'reports.builtin.aging',
      'reports.builtin.grossProfit',
      'reports.builtin.stockLedger',
      'reports.builtin.posRegister',
      'reports.custom.run',
      'reports.export.generate',
    ],
    action_prefixes: ['reports.'],
    explicit_actions: [],
    preset_tags: ['retail', 'fnb', 'services', 'contracting', 'furniture', 'hybrid'],
    ui_slots: [
      {
        slot_id: 'nexreports.reports.screen',
        kind: 'sidebar_route',
        route: '/reports',
        label_ar: 'التقارير',
        label_en: 'NexReports',
        order: 55,
      },
    ],
    default_enabled: true,
    availability: 'builtin',
    icon: 'bar-chart',
  },
  {
    id: 'nexcore.plugin.nexcrm',
    brand_name: 'NexCRM',
    title_ar: 'إدارة العملاء والولاء',
    description_ar: 'بحث بآخر 4 أرقام موبايل، سجل المشتريات، تصنيف VIP، نقاط الولاء، وإرسال الفاتورة عبر WhatsApp.',
    version: '1.0.0',
    vertical: 'crm',
    billing_tier: 'commercial',
    requires: [],
    actions: ['crm.customer.upsert', 'crm.customer.lookup', 'crm.customer.list', 'crm.customer.orders'],
    action_prefixes: ['crm.'],
    explicit_actions: [],
    preset_tags: ['retail', 'fnb', 'services', 'contracting', 'furniture', 'hybrid'],
    ui_slots: [
      {
        slot_id: 'nexcrm.customers.screen',
        kind: 'sidebar_route',
        route: '/customers',
        label_ar: 'العملاء',
        label_en: 'NexCRM',
        order: 40,
      },
      {
        slot_id: 'nexcrm.pos.lookup',
        kind: 'pos_toolbar',
        label_ar: 'اختيار عميل (آخر 4 أرقام)',
        label_en: 'Customer Lookup',
        order: 10,
      },
    ],
    default_enabled: true,
    availability: 'builtin',
    icon: 'users',
  },
  {
    id: 'nexcore.plugin.nexkitchen',
    brand_name: 'NexKitchen',
    title_ar: 'المطبخ والبار والطاولات (اختياري للمطاعم)',
    description_ar: 'إدارة الطاولات، شاشة تحضير المطبخ والبار (KDS)، الريسبي، وعهدة طيارين الدليفري (COD).',
    version: '1.0.0',
    vertical: 'fnb',
    billing_tier: 'commercial',
    kernel_module: 'kds',
    requires: ['nexcore.plugin.nexcash'],
    actions: [
      'pos.order.fireItems',
      'pos.order.refirePrep',
      'kds.ticket.list',
      'kds.ticket.updateItemStatus',
      'kds.ticket.recall',
      'pos.delivery.assignCourier',
      'pos.delivery.settleCourier',
      'pos.delivery.custodyList',
      'pos.aggregator.reconcile',
      'pos.table.list',
      'pos.table.upsert',
    ],
    action_prefixes: ['kds.', 'pos.delivery.', 'pos.aggregator.', 'pos.table.'],
    explicit_actions: [
      'pos.order.fireItems',
      'pos.order.refirePrep',
      'pos.order.transferTable',
      'pos.order.mergeTables',
      'pos.item.set86',
      'pos.item.openOrdersImpact',
    ],
    preset_tags: ['fnb', 'hybrid'],
    ui_slots: [
      {
        slot_id: 'nexkitchen.kds.screen',
        kind: 'sidebar_route',
        route: '/kds',
        label_ar: 'شاشة المطبخ (KDS)',
        label_en: 'NexKitchen KDS',
        order: 25,
      },
      {
        slot_id: 'nexkitchen.pos.tables',
        kind: 'pos_toolbar',
        label_ar: 'الطاولات والتحضير',
        label_en: 'Tables & Prep',
        order: 20,
      },
    ],
    default_enabled: true,
    availability: 'builtin',
    icon: 'utensils',
  },
  {
    id: 'nexcore.plugin.nexpulse',
    brand_name: 'NexPulse',
    title_ar: 'لوحة المالك للموبايل',
    description_ar: 'متابعة المبيعات والورديات والضريبة وأرصدة الفروع بالقرش أوفلاين وأونلاين.',
    version: '1.0.0',
    vertical: 'owner',
    billing_tier: 'commercial',
    requires: ['nexcore.plugin.nexbooks'],
    actions: ['pulse.owner.summary', 'pulse.sync.status', 'pulse.sync.triggerNow'],
    action_prefixes: ['pulse.'],
    explicit_actions: [],
    preset_tags: ['retail', 'fnb', 'services', 'contracting', 'furniture', 'hybrid'],
    ui_slots: [
      {
        slot_id: 'nexpulse.owner.screen',
        kind: 'sidebar_route',
        route: '/owner',
        label_ar: 'لوحة المالك',
        label_en: 'NexPulse',
        order: 60,
      },
      {
        slot_id: 'nexpulse.cloud_sync.status',
        kind: 'settings_panel',
        label_ar: 'حالة المزامنة السحابية',
        label_en: 'Cloud Sync Status',
        order: 20,
      },
    ],
    default_enabled: true,
    availability: 'builtin',
    icon: 'activity',
  },
  {
    id: 'nexcore.plugin.nexpilot',
    brand_name: 'NexPilot',
    title_ar: 'مساعد الذكاء الاصطناعي الآمن',
    description_ar: 'تحليلات قراءة فقط + مسودات اقتراحات Dry-Run لا تُنفّذ إلا بعد موافقة + PIN المالك.',
    version: '1.0.0',
    vertical: 'ai',
    billing_tier: 'commercial',
    requires: [],
    actions: [
      'nexpilot.proposal.create',
      'nexpilot.proposal.reject',
      'nexpilot.proposal.propose',
      'nexpilot.proposal.list',
      'nexpilot.chat.listSessions',
      'nexpilot.chat.getSession',
      'nexpilot.chat.appendTurn',
      'nexpilot.chat.deleteSession',
      'nexpilot.memory.get',
      'nexpilot.memory.save',
      'nexpilot.policy.get',
      'nexpilot.policy.setUserAccess',
      'nexpilot.directApi.getConfig',
      'nexpilot.directApi.saveConfig',
      'nexpilot.quickPrompt.list',
      'nexpilot.quickPrompt.upsert',
      'nexpilot.quickPrompt.delete',
    ],
    action_prefixes: ['nexpilot.'],
    explicit_actions: [],
    preset_tags: ['retail', 'fnb', 'services', 'contracting', 'furniture', 'hybrid'],
    ui_slots: [
      {
        slot_id: 'nexpilot.proposals.screen',
        kind: 'sidebar_route',
        route: '/pilot',
        label_ar: 'مساعد المالك (AI)',
        label_en: 'NexPilot',
        order: 70,
      },
    ],
    default_enabled: true,
    availability: 'builtin',
    icon: 'bot',
  },
  {
    id: 'nexcore.plugin.nexcustody',
    brand_name: 'NexCustody',
    title_ar: 'العهد والخزائن ومصادر الإيراد',
    description_ar: 'إدارة الخزائن الرئيسية والفرعية، العهد الشخصية وتصفيتها، سلف الموظفين، تمويل المالك، ومصادر الإيراد غير المرتبطة بالـ POS.',
    version: '1.0.0',
    vertical: 'custody',
    billing_tier: 'commercial',
    requires: ['nexcore.plugin.nexbooks'],
    actions: [
      'custody.wallet.create',
      'custody.wallet.update',
      'custody.wallet.list',
      'custody.revenueSource.create',
      'custody.revenueSource.update',
      'custody.revenueSource.list',
      'custody.transfer.record',
      'custody.spend.record',
      'custody.advance.recover',
      'custody.revenue.record',
      'custody.ownerFinancing.record',
      'custody.transaction.list',
      'custody.transaction.cancel',
      'custody.report.settlement',
      'custody.summary.read',
    ],
    action_prefixes: ['custody.'],
    explicit_actions: [],
    preset_tags: ['retail', 'fnb', 'services', 'contracting', 'furniture', 'hybrid'],
    ui_slots: [
      {
        slot_id: 'nexcustody.nav.screen',
        kind: 'sidebar_route',
        route: '/custody',
        label_ar: 'الخزائن والعهد',
        label_en: 'NexCustody',
        order: 55,
      },
    ],
    default_enabled: true,
    availability: 'builtin',
    icon: 'wallet',
  },
  {
    id: 'nexcore.plugin.nexcontracting',
    brand_name: 'NexContracting',
    title_ar: 'المقاولات والمشاريع',
    description_ar: 'مستخلصات المقاولين، مقاولي الباطن، عهد المهندسين، ومتابعة تكاليف المشاريع ومراكز التكلفة.',
    version: '0.1.0',
    vertical: 'contracting',
    billing_tier: 'commercial',
    requires: ['nexcore.plugin.nexbooks'],
    actions: [],
    action_prefixes: [],
    explicit_actions: [],
    preset_tags: [],
    ui_slots: [],
    default_enabled: false,
    availability: 'coming_soon',
    icon: 'building',
  },
  {
    id: 'nexcore.plugin.nexfurniture',
    brand_name: 'NexFurniture',
    title_ar: 'الموبيليا والتصنيع',
    description_ar: 'أوامر تشغيل الورش، خامات الأخشاب والأقمشة، تسليمات المعارض، والربط المخزني والمالي بالقطعة.',
    version: '0.1.0',
    vertical: 'manufacturing',
    billing_tier: 'commercial',
    requires: ['nexcore.plugin.nexstock', 'nexcore.plugin.nexbooks'],
    actions: [],
    action_prefixes: [],
    explicit_actions: [],
    preset_tags: [],
    ui_slots: [],
    default_enabled: false,
    availability: 'coming_soon',
    icon: 'hammer',
  },
];

export const VERTICAL_PRESET_DEFINITIONS: Readonly<Record<VerticalPresetName, VerticalPresetDefinition>> =
  buildVerticalPresets(BUILTIN_NEXCORE_PLUGINS);

export interface StoredPluginState {
  is_enabled: boolean;
  config: Record<string, unknown>;
}

export interface PluginToggleActorOptions {
  actorId: string;
  deviceId: string;
  idempotencyKeyPrefix?: string;
}

export interface PluginToggleInput {
  branch_id: string;
  plugin_id: string;
  is_enabled: 0 | 1;
  config_json: string;
}

export interface PluginToggleOutput {
  branch_id: string;
  plugin_id: string;
  is_enabled: 0 | 1;
  updated_at: string;
}

export const corePluginToggleAction = defineAction<PluginToggleInput, PluginToggleOutput>({
  name: 'core.plugin.toggle',
  module: 'core',
  permissionCode: 'core.module.manage',
  description: 'Audited plugin enable/disable toggle persisted per branch.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'plugin_state',
  validate(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('core.plugin.toggle input must be an object');
    }
    const obj = raw as Record<string, unknown>;
    const branchId = typeof obj['branch_id'] === 'string' ? obj['branch_id'].trim() : '';
    const pluginId = typeof obj['plugin_id'] === 'string' ? obj['plugin_id'].trim() : '';
    if (!branchId || !pluginId) {
      throw new Error('core.plugin.toggle requires non-empty branch_id and plugin_id');
    }
    const rawEnabled = obj['is_enabled'];
    const isEnabled: 0 | 1 =
      rawEnabled === 1 || rawEnabled === true || rawEnabled === '1' ? 1 : 0;
    const configJson =
      typeof obj['config_json'] === 'string' && obj['config_json'].trim()
        ? obj['config_json']
        : '{}';
    return {
      branch_id: branchId,
      plugin_id: pluginId,
      is_enabled: isEnabled,
      config_json: configJson,
    };
  },
  getEntityId(input) {
    return `${input.branch_id}:${input.plugin_id}`;
  },
  handler(ctx, input) {
    const nowIso = new Date().toISOString();
    const parsedConfig = JSON.parse(input.config_json) as Record<string, unknown>;
    const statePayload: StoredPluginState = {
      is_enabled: input.is_enabled === 1,
      config: parsedConfig,
    };
    ctx.db
      .prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key, branch_id) DO UPDATE
           SET value_json = excluded.value_json,
               updated_at = excluded.updated_at`,
      )
      .run(`plugin_state:${input.plugin_id}`, input.branch_id, JSON.stringify(statePayload), nowIso);

    return {
      branch_id: input.branch_id,
      plugin_id: input.plugin_id,
      is_enabled: input.is_enabled,
      updated_at: nowIso,
    };
  },
});

/**
 * Central Plugin Harness managing NexSolutions vertical plugins over the protected NexCore Kernel.
 */
export class NexCorePluginHarness {
  private readonly manifests = new Map<string, NexCorePluginManifest>();

  public constructor(initialManifests: readonly NexCorePluginManifest[] = BUILTIN_NEXCORE_PLUGINS) {
    for (const manifest of initialManifests) {
      this.registerManifest(manifest);
    }
  }

  public registerManifest(manifest: NexCorePluginManifest): void {
    if (this.manifests.has(manifest.id)) {
      throw new Error(`PLUGIN_ALREADY_REGISTERED: '${manifest.id}'`);
    }
    this.manifests.set(manifest.id, manifest);
  }

  public unregisterManifest(pluginId: string): boolean {
    return this.manifests.delete(pluginId);
  }

  public hasManifest(pluginId: string): boolean {
    return this.manifests.has(pluginId);
  }

  public getAllManifests(): NexCorePluginManifest[] {
    return Array.from(this.manifests.values());
  }

  public getManifest(pluginId: string): NexCorePluginManifest | undefined {
    return this.manifests.get(pluginId);
  }

  public listPlugins(db: DatabaseSync, branchId: string): PluginRuntimeStatus[] {
    const stateRows = db
      .prepare(
        `SELECT key, value_json, updated_at
         FROM settings
         WHERE branch_id = ? AND key LIKE 'plugin_state:%'`,
      )
      .all(branchId) as unknown as Array<{ key: string; value_json: string; updated_at: string }>;

    const storedById = new Map<string, { state: StoredPluginState; updated_at: string }>();
    for (const row of stateRows) {
      const pluginId = row.key.slice('plugin_state:'.length);
      storedById.set(pluginId, {
        state: JSON.parse(row.value_json) as StoredPluginState,
        updated_at: row.updated_at,
      });
    }

    return Array.from(this.manifests.values()).map((manifest) => {
      const found = storedById.get(manifest.id);
      return {
        manifest,
        branch_id: branchId,
        is_enabled: found ? found.state.is_enabled : manifest.default_enabled,
        config: found ? found.state.config : {},
        updated_at: found ? found.updated_at : null,
      };
    });
  }

  public isPluginEnabled(db: DatabaseSync, branchId: string, pluginId: string): boolean {
    const manifest = this.manifests.get(pluginId);
    if (!manifest) {
      return false;
    }
    const row = db
      .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
      .get(`plugin_state:${pluginId}`, branchId) as unknown as { value_json: string } | undefined;

    if (!row) {
      return manifest.default_enabled;
    }
    const parsed = JSON.parse(row.value_json) as StoredPluginState;
    return parsed.is_enabled;
  }

  /**
   * Computes all currently enabled transitive dependents of `pluginId` in safe reverse-dependency
   * disable order (deepest dependents first so each disable preserves dependency invariants).
   */
  public getActiveDependentPluginIds(
    db: DatabaseSync,
    branchId: string,
    pluginId: string,
  ): string[] {
    const allPlugins = this.listPlugins(db, branchId).filter((p) => p.is_enabled);
    const ordered: string[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();

    const visit = (targetId: string): void => {
      if (visited.has(targetId) || visiting.has(targetId)) {
        return;
      }
      visiting.add(targetId);
      const directDeps = allPlugins.filter(
        (p) => p.manifest.id !== targetId && p.manifest.requires.includes(targetId),
      );
      for (const dep of directDeps) {
        visit(dep.manifest.id);
        if (!ordered.includes(dep.manifest.id)) {
          ordered.push(dep.manifest.id);
        }
      }
      visiting.delete(targetId);
      visited.add(targetId);
    };

    visit(pluginId);
    return ordered;
  }

  public setPluginEnabled(
    db: DatabaseSync,
    branchId: string,
    pluginId: string,
    enabled: boolean,
    actor: PluginToggleActorOptions,
    config: Record<string, unknown> = {},
    options?: { cascadeDependents?: boolean },
  ): PluginRuntimeStatus {
    const manifest = this.manifests.get(pluginId);
    if (!manifest) {
      throw new Error(`PLUGIN_NOT_FOUND: '${pluginId}'`);
    }

    if (enabled) {
      if (manifest.availability === 'coming_soon') {
        throw new Error(`PLUGIN_NOT_AVAILABLE: plugin '${pluginId}' is marked as coming soon`);
      }
      for (const reqId of manifest.requires) {
        if (!this.isPluginEnabled(db, branchId, reqId)) {
          throw new Error(
            `PLUGIN_DEPENDENCY_DISABLED: enabling '${pluginId}' requires '${reqId}' to be enabled first`,
          );
        }
      }
    } else {
      const activeDependents = this.getActiveDependentPluginIds(db, branchId, pluginId);

      if (activeDependents.length > 0) {
        if (!options?.cascadeDependents) {
          throw new Error(
            `PLUGIN_HAS_ACTIVE_DEPENDENTS: cannot disable '${pluginId}' while dependent plugin(s) are enabled: ${activeDependents.join(', ')}`,
          );
        }
        for (const depId of activeDependents) {
          this.setPluginEnabled(db, branchId, depId, false, {
            ...actor,
            idempotencyKeyPrefix: `${actor.idempotencyKeyPrefix ?? 'plugin_toggle'}_cascade`,
          });
        }
      }
    }

    const opNonce = crypto.randomUUID();
    const prefix = actor.idempotencyKeyPrefix ?? 'plugin_toggle';

    if (manifest.kernel_module) {
      executeRegisteredAction(
        'core.module.toggle',
        {
          branch_id: branchId,
          module_id: manifest.kernel_module,
          is_enabled: enabled ? 1 : 0,
          config_json: JSON.stringify(config),
        },
        {
          db,
          actorType: 'user',
          actorId: actor.actorId,
          deviceId: actor.deviceId,
          idempotencyKey: `${prefix}:mod:${branchId}:${pluginId}:${enabled ? '1' : '0'}:${opNonce}`,
        },
      );
    }

    const pluginToggleRes = executeRegisteredAction(
      'core.plugin.toggle',
      {
        branch_id: branchId,
        plugin_id: pluginId,
        is_enabled: enabled ? 1 : 0,
        config_json: JSON.stringify(config),
      },
      {
        db,
        actorType: 'user',
        actorId: actor.actorId,
        deviceId: actor.deviceId,
        idempotencyKey: `${prefix}:plg:${branchId}:${pluginId}:${enabled ? '1' : '0'}:${opNonce}`,
      },
    ).data as PluginToggleOutput;

    return {
      manifest,
      branch_id: branchId,
      is_enabled: enabled,
      config,
      updated_at: pluginToggleRes.updated_at,
    };
  }

  public applyVerticalPreset(
    db: DatabaseSync,
    branchId: string,
    preset: VerticalPresetName,
    actor: PluginToggleActorOptions,
  ): PluginRuntimeStatus[] {
    const def = VERTICAL_PRESET_DEFINITIONS[preset];
    if (!def) {
      throw new Error(`UNKNOWN_VERTICAL_PRESET: '${String(preset)}'`);
    }
    const desiredSet = new Set<string>(def.enabled_plugins);

    // 1. Disable non-desired plugins in reverse topological dependency order (dependents first)
    const activeOrdered = sortManifestsTopologically(
      Array.from(this.manifests.values()).filter((m) => m.availability !== 'coming_soon'),
    );
    const enableOrder = activeOrdered.map((m) => m.id);
    const disableOrder = [...enableOrder].reverse();

    for (const pluginId of disableOrder) {
      if (!desiredSet.has(pluginId) && this.manifests.has(pluginId)) {
        this.setPluginEnabled(
          db,
          branchId,
          pluginId,
          false,
          {
            ...actor,
            idempotencyKeyPrefix: `${actor.idempotencyKeyPrefix ?? 'preset'}_${preset}`,
          },
          {},
          { cascadeDependents: true },
        );
      }
    }

    // 2. Enable desired plugins in topological dependency order (prerequisites first)
    for (const pluginId of enableOrder) {
      if (desiredSet.has(pluginId) && this.manifests.has(pluginId)) {
        this.setPluginEnabled(
          db,
          branchId,
          pluginId,
          true,
          {
            ...actor,
            idempotencyKeyPrefix: `${actor.idempotencyKeyPrefix ?? 'preset'}_${preset}`,
          },
          pluginId === 'nexcore.plugin.nexcash' && def.nexcash_mode
            ? { mode: def.nexcash_mode }
            : {},
        );
      }
    }

    // 3. Persist active preset independently of nexcash so non-POS verticals (services/contracting/furniture) keep their profile
    db.prepare(
      `INSERT OR REPLACE INTO settings (key, branch_id, value_json, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run(
      `branch_preset:${branchId}`,
      branchId,
      JSON.stringify({ preset }),
      new Date().toISOString(),
    );

    return this.listPlugins(db, branchId);
  }

  public getActiveUiSlots(
    db: DatabaseSync,
    branchId: string,
    kind?: PluginUiSlotKind,
  ): Array<PluginUiSlotDescriptor & { plugin_id: string; brand_name: string }> {
    const plugins = this.listPlugins(db, branchId).filter((p) => p.is_enabled);
    const slots: Array<PluginUiSlotDescriptor & { plugin_id: string; brand_name: string }> = [];

    for (const plugin of plugins) {
      for (const slot of plugin.manifest.ui_slots) {
        if (kind !== undefined && slot.kind !== kind) {
          continue;
        }
        slots.push({
          ...slot,
          plugin_id: plugin.manifest.id,
          brand_name: plugin.manifest.brand_name,
        });
      }
    }

    return slots.sort((a, b) => a.order - b.order || a.slot_id.localeCompare(b.slot_id));
  }
}
