import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  LocalDeveloperPinProvider,
  scanPluginDirectory,
  type BoundaryScanResult,
  type CatalogPluginItem,
  type ExternalPluginManifest,
  type NexCorePluginManager,
  type PluginEntitlementProvider,
  type PluginUiFieldDefinition,
  type PluginUiKpiDefinition,
  type PluginVertical,
} from '@nexcore/plugin-harness';

export interface PluginCreatorRequest {
  slug: string;
  brand_name: string;
  title_ar: string;
  description_ar: string;
  vertical?: PluginVertical;
  icon?: string;
  primary_table_name?: string;
  fields?: PluginUiFieldDefinition[];
  kpis?: PluginUiKpiDefinition[];
  gl_binding?: {
    enabled: boolean;
    debit_account_code: string;
    credit_account_code: string;
    default_description_ar?: string;
  };
}

export interface PluginDuplicateMatch {
  id: string;
  brand_name: string;
  title_ar: string;
  availability: string;
  match_reason: string;
}

export interface PluginCreationRecommendation {
  has_exact_conflict: boolean;
  matches: PluginDuplicateMatch[];
  suggested_id: string;
  recommendation_ar: string;
}

export interface PluginCreationCard {
  id: string;
  manifest: ExternalPluginManifest;
  gl_binding?: {
    enabled: boolean;
    debit_account_code: string;
    credit_account_code: string;
    default_description_ar: string;
  };
  files_preview: readonly string[];
}

export interface PluginCreatorOptions {
  pluginManager: NexCorePluginManager;
  entitlementProvider?: PluginEntitlementProvider;
}

function normalizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned || cleaned.length < 2) {
    throw new Error(`INVALID_PLUGIN_SLUG: '${raw}'`);
  }
  return cleaned;
}

function generatePluginBundleFiles(card: PluginCreationCard): Record<string, string> {
  const manifest = card.manifest;
  const kpiKeys = (manifest.ui_schema?.kpis ?? []).map((k) => k.key);
  const debitCode = card.gl_binding?.debit_account_code ?? '5010';
  const creditCode = card.gl_binding?.credit_account_code ?? '1020';
  const defaultDesc =
    card.gl_binding?.default_description_ar ?? `قيد آلي من إضافة ${manifest.brand_name}`;

  const indexTs = [
    `export const PLUGIN_MANIFEST = ${JSON.stringify(manifest, null, 2)} as const;`,
    '',
    `export interface PluginEntryInput {`,
    `  branch_id: string;`,
    `  amount_piasters: number;`,
    `  description?: string;`,
    `}`,
    '',
    `/**`,
    ` * Builds a balanced double-entry journal request for NexBooks unified ledger bridge`,
    ` * without any direct writes to the 61 protected kernel tables.`,
    ` */`,
    `export function buildBalancedJournalPayload(input: PluginEntryInput) {`,
    `  if (!Number.isInteger(input.amount_piasters) || input.amount_piasters <= 0) {`,
    `    throw new Error('amount_piasters must be a positive integer');`,
    `  }`,
    `  return {`,
    `    branch_id: input.branch_id,`,
    `    plugin_id: PLUGIN_MANIFEST.id,`,
    `    description: input.description ?? ${JSON.stringify(defaultDesc)},`,
    `    lines: [`,
    `      { account_code: ${JSON.stringify(debitCode)}, debit_piasters: input.amount_piasters, credit_piasters: 0 },`,
    `      { account_code: ${JSON.stringify(creditCode)}, debit_piasters: 0, credit_piasters: input.amount_piasters },`,
    `    ],`,
    `  };`,
    `}`,
    '',
  ].join('\n');

  const specTs = [
    `import { PLUGIN_MANIFEST, buildBalancedJournalPayload } from './index.js';`,
    '',
    `export function runPluginSelfCheck(): { ok: boolean; pluginId: string; kpis: string[] } {`,
    `  const payload = buildBalancedJournalPayload({ branch_id: 'branch_br1', amount_piasters: 10000 });`,
    `  const debitSum = payload.lines.reduce((s, l) => s + l.debit_piasters, 0);`,
    `  const creditSum = payload.lines.reduce((s, l) => s + l.credit_piasters, 0);`,
    `  if (debitSum !== creditSum || debitSum <= 0) {`,
    `    throw new Error('Self-check failed: unbalanced GL output');`,
    `  }`,
    `  return {`,
    `    ok: true,`,
    `    pluginId: PLUGIN_MANIFEST.id,`,
    `    kpis: ${JSON.stringify(kpiKeys)},`,
    `  };`,
    `}`,
    '',
  ].join('\n');

  const readmeMd = [
    `# ${manifest.brand_name} — ${manifest.title_ar}`,
    '',
    manifest.description_ar,
    '',
    `- **ID:** \`${manifest.id}\``,
    `- **Vertical:** \`${manifest.vertical}\``,
    `- **GL Bridge:** Debit \`${debitCode}\` / Credit \`${creditCode}\``,
    '- **Isolation:** Stores records strictly inside isolated `store.json` without touching kernel SQLite tables.',
    '',
  ].join('\n');

  return {
    'index.ts': indexTs,
    'plugin.spec.ts': specTs,
    'README.md': readmeMd,
  };
}

function verifyGeneratedBundleInvariants(card: PluginCreationCard): { ok: boolean; checks: string[] } {
  const checks: string[] = [];
  if (!card.id.startsWith('custom.plugin.')) {
    throw new Error(`INVALID_CREATED_PLUGIN_ID: '${card.id}'`);
  }
  checks.push('manifest.id.prefix_valid');

  if (!card.manifest.ui_schema || card.manifest.ui_schema.version !== '1.0') {
    throw new Error('INVALID_UI_SCHEMA: missing version 1.0');
  }
  checks.push('ui_schema.v1_valid');

  if (card.gl_binding?.enabled) {
    if (
      !card.gl_binding.debit_account_code ||
      !card.gl_binding.credit_account_code ||
      card.gl_binding.debit_account_code === card.gl_binding.credit_account_code
    ) {
      throw new Error('INVALID_GL_BINDING: debit and credit accounts must be distinct');
    }
    checks.push('gl_binding.distinct_accounts_valid');
  }

  return { ok: true, checks };
}

/**
 * Developer Studio Generator inside NexPilot (`Developer PIN` gated).
 * Implements clean-room duplicate recommendation -> Creator Action Card -> boundary-guard scan -> install + Undo/Restore
 * inspired by deepseek-harness (MIT).
 */
export class NexPilotPluginCreator {
  private readonly pluginManager: NexCorePluginManager;
  private readonly entitlementProvider: PluginEntitlementProvider;

  public constructor(options: PluginCreatorOptions) {
    this.pluginManager = options.pluginManager;
    this.entitlementProvider =
      options.entitlementProvider ??
      new LocalDeveloperPinProvider();
  }

  public checkDuplicatesAndRecommend(
    db: DatabaseSync,
    branchId: string,
    request: PluginCreatorRequest,
  ): PluginCreationRecommendation {
    const slug = normalizeSlug(request.slug || request.brand_name);
    const suggestedId = `custom.plugin.${slug}`;
    const catalog = this.pluginManager.listCatalogWithStatus(db, branchId);

    const matches: PluginDuplicateMatch[] = [];
    const normBrand = request.brand_name.trim().toLowerCase();
    const normTitle = request.title_ar.trim().toLowerCase();

    for (const item of catalog) {
      if (item.id === suggestedId) {
        matches.push({
          id: item.id,
          brand_name: item.brand_name,
          title_ar: item.title_ar,
          availability: item.is_removed ? 'removed' : item.availability,
          match_reason: 'تطابق تام مع معرف الإضافة المقترح',
        });
        continue;
      }

      if (
        normBrand.length >= 3 &&
        (item.brand_name.toLowerCase().includes(normBrand) ||
          normBrand.includes(item.brand_name.toLowerCase()))
      ) {
        matches.push({
          id: item.id,
          brand_name: item.brand_name,
          title_ar: item.title_ar,
          availability: item.availability,
          match_reason: 'تشابه في الاسم التجاري مع إضافة موجودة بالكتالوج',
        });
        continue;
      }

      if (
        request.vertical &&
        request.vertical !== 'custom' &&
        item.vertical === request.vertical &&
        normTitle.length > 0 &&
        item.title_ar.toLowerCase().includes(normTitle)
      ) {
        matches.push({
          id: item.id,
          brand_name: item.brand_name,
          title_ar: item.title_ar,
          availability: item.availability,
          match_reason: 'تشابه مع نفس القطاع النشاطي في الكتالوج',
        });
      }
    }

    const hasExactConflict = matches.some((m) => m.id === suggestedId);
    const recommendationAr = hasExactConflict
      ? `توجد إضافة مسجلة بالفعل بالمعرف "${suggestedId}". اختر اسماً مختلفاً أو قم باستعادتها/تحديثها.`
      : matches.length > 0
        ? `تنبيه استرشادي: يوجد تشابه مع "${matches[0]?.brand_name ?? ''}" في الكتالوج — تأكد من عدم التكرار قبل التثبيت.`
        : `ممتاز! الاسم فريد وغير مكرر في كتالوج NexCore ويمكن توليد الإضافة "${suggestedId}" بأمان.`;

    return {
      has_exact_conflict: hasExactConflict,
      matches,
      suggested_id: suggestedId,
      recommendation_ar: recommendationAr,
    };
  }

  public buildCreationCard(request: PluginCreatorRequest): PluginCreationCard {
    const slug = normalizeSlug(request.slug || request.brand_name);
    const id = `custom.plugin.${slug}`;
    const fields: PluginUiFieldDefinition[] =
      request.fields && request.fields.length > 0
        ? request.fields
        : [
            { name: 'reference_code', label_ar: 'رقم المرجع / البيان', type: 'text', required: true },
            { name: 'amount_piasters', label_ar: 'القيمة المالية (بالجنيه)', type: 'currency_piasters', required: true },
          ];
    const kpis: PluginUiKpiDefinition[] =
      request.kpis && request.kpis.length > 0
        ? request.kpis
        : [
            { key: 'total_records', title_ar: 'إجمالي السجلات', format: 'number' },
            { key: 'posted_journals_count', title_ar: 'القيود المرحّلة لـ NexBooks', format: 'number' },
          ];

    const manifest: ExternalPluginManifest = {
      id,
      brand_name: request.brand_name.trim(),
      title_ar: request.title_ar.trim(),
      description_ar: request.description_ar.trim(),
      version: '1.0.0',
      vertical: request.vertical ?? 'custom',
      icon: request.icon ?? 'puzzle',
      requires: ['nexcore.plugin.nexbooks'],
      actions: ['accounting.journal.postFromPlugin'],
      default_enabled: true,
      availability: 'installed',
      ui_schema: {
        version: '1.0',
        primary_table_name: request.primary_table_name?.trim() || `${slug}_records`,
        kpis,
        fields,
        actions: request.gl_binding?.enabled
          ? [
              {
                action_id: 'post_gl',
                label_ar: 'ترحيل قيد متوازن إلى NexBooks',
                action_name: 'accounting.journal.postFromPlugin',
                post_to_journal: true,
              },
            ]
          : [],
      },
    };

    return {
      id,
      manifest,
      gl_binding: request.gl_binding
        ? {
            enabled: request.gl_binding.enabled,
            debit_account_code: request.gl_binding.debit_account_code.trim() || '5010',
            credit_account_code: request.gl_binding.credit_account_code.trim() || '1020',
            default_description_ar:
              request.gl_binding.default_description_ar?.trim() ||
              `قيد آلي من إضافة ${manifest.brand_name}`,
          }
        : undefined,
      files_preview: ['plugin.manifest.json', 'index.ts', 'plugin.spec.ts', 'README.md'],
    };
  }

  public async createAndInstallPlugin(
    db: DatabaseSync,
    params: {
      branchId: string;
      developerPin?: string;
      request: PluginCreatorRequest;
      actorId?: string;
      overwrite?: boolean;
      allowTestBypass?: boolean;
    },
  ): Promise<{
    card: PluginCreationCard;
    installedPath: string;
    boundaryScan: BoundaryScanResult;
    selfChecks: string[];
    catalog: CatalogPluginItem[];
  }> {
    const entitlement = await this.entitlementProvider.verifyEntitlement({
      branchId: params.branchId,
      developerPin: params.developerPin,
      actorId: params.actorId,
      allowTestBypass: params.allowTestBypass,
    });
    if (!entitlement.allowed) {
      throw new Error(entitlement.reason || 'DEVELOPER_PIN_REQUIRED');
    }

    const rec = this.checkDuplicatesAndRecommend(db, params.branchId, params.request);
    if (rec.has_exact_conflict && !params.overwrite) {
      throw new Error(`PLUGIN_DUPLICATE_CONFLICT: '${rec.suggested_id}' already exists`);
    }

    const card = this.buildCreationCard(params.request);
    const selfCheck = verifyGeneratedBundleInvariants(card);
    const bundleFiles = generatePluginBundleFiles(card);

    // Stage generated files in isolated temp directory and run boundary-guard BEFORE installation
    const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-creator-stage-'));
    try {
      for (const [relPath, content] of Object.entries(bundleFiles)) {
        const dest = path.join(stagingDir, relPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content, 'utf8');
      }

      const boundaryScan = scanPluginDirectory(stagingDir);
      if (!boundaryScan.ok) {
        throw new Error(
          `BOUNDARY_VIOLATION_DETECTED: ${boundaryScan.violations[0]?.table_name ?? 'protected_table'}`,
        );
      }

      const installed = this.pluginManager.installExternalPlugin(card.manifest, {
        files: bundleFiles,
        overwrite: params.overwrite ?? false,
        db,
        branchId: params.branchId,
      });

      const catalog = this.pluginManager.listCatalogWithStatus(db, params.branchId);
      return {
        card,
        installedPath: installed.installedPath,
        boundaryScan,
        selfChecks: selfCheck.checks,
        catalog,
      };
    } finally {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }

  public async uninstallCreatedPlugin(
    db: DatabaseSync,
    params: {
      branchId: string;
      pluginId: string;
      developerPin?: string;
      actorId?: string;
      allowTestBypass?: boolean;
    },
  ): Promise<{ removedPath: string; catalog: CatalogPluginItem[] }> {
    const entitlement = await this.entitlementProvider.verifyEntitlement({
      branchId: params.branchId,
      pluginId: params.pluginId,
      developerPin: params.developerPin,
      actorId: params.actorId,
      allowTestBypass: params.allowTestBypass,
    });
    if (!entitlement.allowed) {
      throw new Error(entitlement.reason || 'DEVELOPER_PIN_REQUIRED');
    }

    const res = this.pluginManager.uninstallExternalPlugin(params.pluginId, {
      db,
      branchId: params.branchId,
    });
    return {
      removedPath: res.removedPath,
      catalog: this.pluginManager.listCatalogWithStatus(db, params.branchId),
    };
  }

  public async restoreCreatedPlugin(
    db: DatabaseSync,
    params: {
      branchId: string;
      pluginId: string;
      developerPin?: string;
      actorId?: string;
      allowTestBypass?: boolean;
    },
  ): Promise<{ restoredPath: string; manifest: ExternalPluginManifest; catalog: CatalogPluginItem[] }> {
    const entitlement = await this.entitlementProvider.verifyEntitlement({
      branchId: params.branchId,
      pluginId: params.pluginId,
      developerPin: params.developerPin,
      actorId: params.actorId,
      allowTestBypass: params.allowTestBypass,
    });
    if (!entitlement.allowed) {
      throw new Error(entitlement.reason || 'DEVELOPER_PIN_REQUIRED');
    }

    const res = this.pluginManager.restoreExternalPlugin(params.pluginId, {
      db,
      branchId: params.branchId,
    });
    return {
      ...res,
      catalog: this.pluginManager.listCatalogWithStatus(db, params.branchId),
    };
  }
}
