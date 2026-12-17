import type { BadgeTone, TimelineEntry } from '@nexcore/ui';
import type {
  CatalogPluginItem,
  ExternalPluginManifest,
  PluginUiFieldDefinition,
  PluginUiKpiDefinition,
  PluginVertical,
} from '@nexcore/plugin-harness';
import type {
  AuthUser,
  BackofficeExpenseRecord,
  BackupScheduleConfigDto,
  BackupSchedulerStatusDto,
  BootstrapData,
  BranchShiftControlsDto,
  CloudSyncStatusDto,
  CustomerDirectoryRecord,
  CustodyRevenueSourceRecord,
  CustodySettlementReportData,
  CustodySummaryData,
  CustodyTransactionRecord,
  CustodyWalletRecord,
  DirectApiMaskedConfigDto,
  DocumentContextResponse,
  DocumentContextTimelineItem,
  DocumentContextType,
  FixedAssetRecord,
  LicenseStatusSnapshot,
  PilotChatSession,
  PilotQuickPrompt,
  PilotUserMemoryDto,
  PrintHardwareConfigDto,
  PrintQueueJobDto,
  ProposalRecord,
  PublicLoginInfo,
  QuickPromptCategory,
  SecurityAutoLockConfigDto,
  SupplierBillRecord,
  UserNexPilotPolicyDto,
} from './types';

export interface ApiEnvelope {
  ok: boolean;
  error?: string;
}

let unauthorizedHandler: (() => void) | null = null;

/**
 * Registers a global handler invoked whenever an authenticated API call returns HTTP 401.
 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function parseJsonResponse<T extends ApiEnvelope>(
  res: Response,
  notifyUnauthorized = true,
): Promise<T> {
  if (res.status === 401 && notifyUnauthorized) {
    unauthorizedHandler?.();
  }
  const json = (await res.json()) as T;
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return json;
}

export async function apiGet<T extends ApiEnvelope>(
  url: string,
  options?: { notifyUnauthorized?: boolean },
): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  return parseJsonResponse<T>(res, options?.notifyUnauthorized ?? true);
}

export async function apiPost<T extends ApiEnvelope>(
  url: string,
  body: Record<string, unknown>,
  options?: { notifyUnauthorized?: boolean },
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<T>(res, options?.notifyUnauthorized ?? true);
}

export async function apiPut<T extends ApiEnvelope>(
  url: string,
  body: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(url, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<T>(res, true);
}

export async function fetchPublicLoginInfo(branchId?: string): Promise<PublicLoginInfo> {
  const suffix = branchId ? `?branch_id=${encodeURIComponent(branchId)}` : '';
  const json = await apiGet<{ ok: boolean; error?: string; data: PublicLoginInfo }>(
    `/api/auth/users${suffix}`,
    { notifyUnauthorized: false },
  );
  return json.data;
}

export async function fetchCurrentSessionUser(): Promise<AuthUser | null> {
  const res = await fetch('/api/auth/me', {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  if (res.status === 401) {
    return null;
  }
  const json = (await res.json()) as { ok: boolean; error?: string; user?: AuthUser };
  if (!res.ok || !json.ok || !json.user) {
    return null;
  }
  return json.user;
}

export async function loginWithPin(params: {
  pinCode: string;
  userId?: string;
  branchId?: string;
}): Promise<AuthUser> {
  const json = await apiPost<{ ok: boolean; error?: string; user: AuthUser }>(
    '/api/auth/login',
    {
      pin_code: params.pinCode,
      user_id: params.userId,
      branch_id: params.branchId,
    },
    { notifyUnauthorized: false },
  );
  return json.user;
}

export async function logoutSession(): Promise<void> {
  await apiPost<{ ok: boolean }>('/api/auth/logout', {}, { notifyUnauthorized: false });
}

export async function fetchBootstrap(branchId: string): Promise<BootstrapData> {
  const json = await apiGet<{ ok: boolean; error?: string; data: BootstrapData }>(
    `/api/bootstrap?branch_id=${encodeURIComponent(branchId)}`,
  );
  return json.data;
}

export async function resetSystemDatabase(params: {
  mode: 'empty' | 'demo';
  ownerPin: string;
  organizationName?: string;
  branchName?: string;
}): Promise<{ ok: boolean; mode: 'empty' | 'demo'; organization_name?: string }> {
  return apiPost<{ ok: boolean; error?: string; mode: 'empty' | 'demo'; organization_name?: string }>(
    '/api/system/reset',
    {
      mode: params.mode,
      owner_pin: params.ownerPin,
      organization_name: params.organizationName,
      branch_name: params.branchName,
    },
  );
}

export async function fetchDocumentContext(
  docType: DocumentContextType,
  docId: string,
): Promise<DocumentContextResponse> {
  return apiGet<DocumentContextResponse>(
    `/api/documents/${encodeURIComponent(docType)}/${encodeURIComponent(docId)}/context`,
  );
}

export function mapDocumentTimelineToEntries(
  items: readonly DocumentContextTimelineItem[],
): TimelineEntry[] {
  return items.map((item) => {
    let tone: BadgeTone = 'neutral';
    if (item.override_by_name) {
      tone = 'warning';
    } else if (item.kind === 'void') {
      tone = 'danger';
    } else if (item.kind === 'payment') {
      tone = 'success';
    } else if (item.kind === 'audit') {
      tone = 'info';
    }
    return {
      id: item.id,
      type: item.kind,
      title_ar: item.title_ar,
      actor_name: item.actor_name,
      timestamp: item.timestamp,
      detail: item.detail_ar ?? null,
      tone,
      override_by_name: item.override_by_name ?? null,
    };
  });
}

export async function callKernelAction<T>(params: {
  action: string;
  payload: Record<string, unknown>;
  actorId?: string;
  deviceId: string;
  overrideByUserId?: string;
  managerPin?: string;
  reason?: string;
}): Promise<T> {
  const json = await apiPost<{ ok: boolean; error?: string; result: { data: T } }>('/api/action', {
    action: params.action,
    payload: params.payload,
    device_id: params.deviceId,
    override_by_user_id: params.overrideByUserId,
    manager_pin: params.managerPin,
    reason: params.reason,
  });
  return json.result.data;
}

export async function fetchPluginCatalog(branchId?: string): Promise<CatalogPluginItem[]> {
  const query = branchId ? `?branch_id=${encodeURIComponent(branchId)}` : '';
  const json = await apiGet<{ ok: boolean; catalog: CatalogPluginItem[] }>(`/api/plugins/catalog${query}`);
  return json.catalog;
}

export async function installExternalPluginApi(params: {
  manifest: ExternalPluginManifest;
  files?: Record<string, string>;
  developerPin?: string;
  branchId?: string;
}): Promise<{ installed: ExternalPluginManifest; catalog: CatalogPluginItem[] }> {
  return apiPost<{ ok: boolean; installed: ExternalPluginManifest; catalog: CatalogPluginItem[] }>(
    '/api/plugins/external/install',
    {
      manifest: params.manifest,
      files: params.files,
      developer_pin: params.developerPin,
      branch_id: params.branchId,
    },
  );
}

export async function uninstallExternalPluginApi(params: {
  pluginId: string;
  developerPin?: string;
  branchId?: string;
}): Promise<{ plugin_id: string; catalog: CatalogPluginItem[] }> {
  return apiPost<{ ok: boolean; plugin_id: string; catalog: CatalogPluginItem[] }>(
    '/api/plugins/external/uninstall',
    {
      plugin_id: params.pluginId,
      developer_pin: params.developerPin,
      branch_id: params.branchId,
    },
  );
}

export async function restoreExternalPluginApi(params: {
  pluginId: string;
  developerPin?: string;
  branchId?: string;
}): Promise<{ restored: ExternalPluginManifest; plugin_id: string; catalog: CatalogPluginItem[] }> {
  return apiPost<{ ok: boolean; restored: ExternalPluginManifest; plugin_id: string; catalog: CatalogPluginItem[] }>(
    '/api/plugins/external/restore',
    {
      plugin_id: params.pluginId,
      developer_pin: params.developerPin,
      branch_id: params.branchId,
    },
  );
}

export async function readPluginStoreApi(
  pluginId: string,
  key?: string,
  branchId?: string,
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams();
  if (key) params.set('key', key);
  if (branchId) params.set('branch_id', branchId);
  const queryStr = params.toString();
  const query = queryStr ? `?${queryStr}` : '';
  const json = await apiGet<{ ok: boolean; store: Record<string, unknown> }>(
    `/api/plugins/external/${encodeURIComponent(pluginId)}/store${query}`,
  );
  return json.store;
}

export async function writePluginStoreApi(
  pluginId: string,
  data: Record<string, unknown>,
  key?: string,
  branchId?: string,
): Promise<void> {
  await apiPost<{ ok: boolean }>(
    `/api/plugins/external/${encodeURIComponent(pluginId)}/store`,
    { data, key, branch_id: branchId },
  );
}

export async function postPluginJournalApi(params: {
  branchId: string;
  pluginId: string;
  description: string;
  lines: Array<{
    account_code?: string;
    account_id?: string;
    system_role?: string;
    debit_piasters: number;
    credit_piasters: number;
    memo?: string | null;
  }>;
  entryDate?: string;
  periodId?: string;
}): Promise<unknown> {
  const json = await apiPost<{ ok: boolean; data: unknown }>('/api/plugins/external/journal', {
    branch_id: params.branchId,
    plugin_id: params.pluginId,
    description: params.description,
    lines: params.lines,
    entry_date: params.entryDate,
    period_id: params.periodId,
  });
  return json.data;
}

export interface PilotScannedAgentDto {
  id: 'claude' | 'codex' | 'gemini' | 'opencode' | 'agy' | 'ollama';
  displayName: string;
  displayNameAr: string;
  kind: 'cli_agent' | 'local_llm';
  installed: boolean;
  status: 'ready' | 'needs_login' | 'not_installed';
  executablePath: string | null;
  isWindowsShim: boolean;
  version?: string;
  authDetailsAr: string;
  supportsAutoConnect: boolean;
}

export interface PilotConnectionDto {
  agent_id: string;
  token_id: string;
  branch_id: string;
  all_branches: boolean;
  config_path: string;
  skill_dir: string;
  backup_path: string | null;
  connected_at: string;
}

export interface PilotCreatorRequestDto {
  slug: string;
  brand_name: string;
  title_ar: string;
  description_ar: string;
  vertical?: PluginVertical;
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

export interface PilotCreatorPreviewDto {
  recommendation: {
    has_exact_conflict: boolean;
    suggested_id: string;
    recommendation_ar: string;
    matches: Array<{
      id: string;
      brand_name: string;
      title_ar: string;
      availability: string;
      match_reason: string;
    }>;
  };
  card: {
    id: string;
    manifest: ExternalPluginManifest;
    files_preview: readonly string[];
  };
}

export interface AntigravityTempCacheReportDto {
  exists: boolean;
  matched_dirs: string[];
  file_count: number;
  total_bytes: number;
  needs_cleanup_hint: boolean;
}

export async function fetchPilotAgentsApi(probe = false): Promise<{
  agents: PilotScannedAgentDto[];
  connections: PilotConnectionDto[];
  antigravity_temp_cache?: AntigravityTempCacheReportDto;
}> {
  return apiGet<{
    ok: boolean;
    agents: PilotScannedAgentDto[];
    connections: PilotConnectionDto[];
    antigravity_temp_cache?: AntigravityTempCacheReportDto;
  }>(`/api/nexpilot/agents${probe ? '?probe=1' : ''}`);
}

export async function connectPilotAgentApi(params: {
  agentId: string;
  branchId: string;
  allBranches?: boolean;
  deploymentMode?: 'local_hub' | 'terminal';
}): Promise<{ connection: PilotConnectionDto; connections: PilotConnectionDto[] }> {
  return apiPost<{
    ok: boolean;
    connection: PilotConnectionDto;
    connections: PilotConnectionDto[];
  }>('/api/nexpilot/agents/connect', {
    agent_id: params.agentId,
    branch_id: params.branchId,
    all_branches: Boolean(params.allBranches),
    ...(params.deploymentMode ? { deployment_mode: params.deploymentMode } : {}),
  });
}

export async function disconnectPilotAgentApi(params: {
  agentId: string;
  reason?: string;
}): Promise<{ connections: PilotConnectionDto[] }> {
  return apiPost<{ ok: boolean; connections: PilotConnectionDto[] }>(
    '/api/nexpilot/agents/disconnect',
    {
      agent_id: params.agentId,
      reason: params.reason,
    },
  );
}

export async function previewCreatorPluginApi(params: {
  branchId: string;
  request: PilotCreatorRequestDto;
}): Promise<PilotCreatorPreviewDto> {
  return apiPost<PilotCreatorPreviewDto & { ok: boolean }>('/api/nexpilot/creator/preview', {
    branch_id: params.branchId,
    request: params.request,
  });
}

export async function buildCreatorPluginApi(params: {
  branchId: string;
  developerPin: string;
  request: PilotCreatorRequestDto;
  overwrite?: boolean;
}): Promise<{
  created: { id: string; manifest: ExternalPluginManifest };
  catalog: CatalogPluginItem[];
}> {
  return apiPost<{
    ok: boolean;
    created: { id: string; manifest: ExternalPluginManifest };
    catalog: CatalogPluginItem[];
  }>('/api/nexpilot/creator/build', {
    branch_id: params.branchId,
    developer_pin: params.developerPin,
    request: params.request,
    overwrite: Boolean(params.overwrite),
  });
}

// ============================================================
// Phase 10: NexReports, Ledger Preview, Ops Tabs & Verify/Restore
// ============================================================

export interface ReportFilterOptionDto {
  value: string;
  label_ar: string;
  label_en: string;
}

export interface ReportFilterFieldDto {
  key: string;
  label_ar: string;
  label_en: string;
  type: 'date' | 'select' | 'text' | 'number';
  options?: readonly ReportFilterOptionDto[];
}

export interface ReportCatalogEntryDto {
  id: string;
  kind: 'builtin' | 'custom';
  action_name: string;
  title_ar: string;
  title_en: string;
  description_ar: string;
  description_en: string;
  category: 'financial' | 'inventory' | 'pos' | 'custom';
  required_plugins: readonly string[];
  filters: readonly ReportFilterFieldDto[];
  default_filters?: Record<string, string | number | boolean>;
  blueprint?: CustomReportBlueprintDto;
}

export interface CustomReportBlueprintDto {
  id: string;
  title_ar: string;
  title_en: string;
  description_ar: string;
  description_en: string;
  dataset: string;
  required_plugins: readonly string[];
  allowed_roles: readonly ('owner' | 'accountant' | 'manager')[];
  columns: readonly string[];
  filter_keys: readonly string[];
  group_by?: string | null;
  sort_by?: string | null;
  sort_dir?: 'asc' | 'desc';
  limit?: number;
}

export interface ReportDatasetDefDto {
  id: string;
  title_ar: string;
  title_en: string;
  required_plugins: readonly string[];
  supported_filters: readonly string[];
  columns: Array<{ key: string; label_ar: string; label_en: string; format: string; numeric?: boolean }>;
}

export interface ReportExecutionResultDto {
  report_id: string;
  title_ar: string;
  title_en: string;
  generated_at: string;
  applied_filters: Record<string, unknown>;
  kpis: Array<{
    key: string;
    label_ar: string;
    label_en: string;
    value: number | string;
    format: string;
    tone?: 'neutral' | 'success' | 'warning' | 'danger';
  }>;
  columns: Array<{ key: string; label_ar: string; label_en: string; format: string }>;
  rows: Array<Record<string, unknown>>;
  parity?: {
    ok: boolean;
    variance_piasters: number;
    left_label: string;
    left_piasters: number;
    right_label: string;
    right_piasters: number;
  };
}

export interface LedgerPreviewResultDto {
  target_action: string;
  dry_run: true;
  journal_lines: Array<{
    account_id: string;
    account_code: string;
    account_name: string;
    debit_piasters: number;
    credit_piasters: number;
    memo: string | null;
    entry_date: string;
    description: string;
    reference_type: string;
  }>;
  total_debit_piasters: number;
  total_credit_piasters: number;
  balanced: boolean;
  stock_impacts: Array<{
    warehouse_id: string;
    warehouse_name: string;
    item_id: string;
    item_sku: string;
    item_name: string;
    movement_type: string;
    quantity_delta_base_units: number;
    cost_piasters_total: number;
  }>;
  warnings: string[];
}

export async function fetchReportsCatalogApi(branchId: string): Promise<{
  branch_id: string;
  reports: ReportCatalogEntryDto[];
}> {
  return apiGet<{ ok: boolean; branch_id: string; reports: ReportCatalogEntryDto[] }>(
    `/api/reports/catalog?branch_id=${encodeURIComponent(branchId)}`,
  );
}

export async function fetchReportDatasetsApi(): Promise<ReportDatasetDefDto[]> {
  const res = await apiGet<{ ok: boolean; datasets: ReportDatasetDefDto[] }>('/api/reports/datasets');
  return res.datasets;
}

export async function runNexReportApi(params: {
  reportId: string;
  filters: Record<string, unknown>;
  branchId?: string;
}): Promise<ReportExecutionResultDto> {
  const res = await apiPost<{ ok: boolean; report: ReportExecutionResultDto }>('/api/reports/run', {
    report_id: params.reportId,
    filters: params.filters,
    ...(params.branchId ? { branch_id: params.branchId } : {}),
  });
  return res.report;
}

export async function exportNexReportBlobApi(params: {
  reportId: string;
  format: 'csv' | 'xlsx';
  filters: Record<string, unknown>;
  branchId?: string;
}): Promise<Blob> {
  const res = await fetch('/api/reports/export', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      report_id: params.reportId,
      format: params.format,
      filters: params.filters,
      ...(params.branchId ? { branch_id: params.branchId } : {}),
    }),
  });
  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errJson.error ?? `HTTP ${res.status}`);
  }
  return res.blob();
}

export async function generatePilotReportApi(params: {
  branchId: string;
  prompt?: string;
  dataset?: string;
  title_ar?: string;
  title_en?: string;
  group_by?: string | null;
  sort_by?: string | null;
  save?: boolean;
  developerPin?: string;
}): Promise<{
  proposal: {
    blueprint: CustomReportBlueprintDto;
    summary_ar: string;
    summary_en: string;
  };
  saved: CustomReportBlueprintDto | null;
}> {
  return apiPost<{
    ok: boolean;
    proposal: {
      blueprint: CustomReportBlueprintDto;
      summary_ar: string;
      summary_en: string;
    };
    saved: CustomReportBlueprintDto | null;
  }>('/api/nexpilot/reports/generate', {
    branch_id: params.branchId,
    request: {
      prompt: params.prompt,
      dataset: params.dataset,
      title_ar: params.title_ar,
      title_en: params.title_en,
      group_by: params.group_by,
      sort_by: params.sort_by,
    },
    save: Boolean(params.save),
    ...(params.developerPin ? { developer_pin: params.developerPin } : {}),
  });
}

export async function previewCustomReportApi(params: {
  blueprint: Record<string, unknown>;
  filters: Record<string, unknown>;
  branchId?: string;
}): Promise<ReportExecutionResultDto> {
  const res = await apiPost<{ ok: boolean; report: ReportExecutionResultDto }>(
    '/api/reports/custom/preview',
    {
      blueprint: params.blueprint,
      filters: params.filters,
      ...(params.branchId ? { branch_id: params.branchId } : {}),
    },
  );
  return res.report;
}

export async function saveCustomReportApi(params: {
  branchId: string;
  developerPin: string;
  blueprint: Record<string, unknown>;
}): Promise<CustomReportBlueprintDto> {
  const res = await apiPost<{ ok: boolean; report: CustomReportBlueprintDto }>(
    '/api/reports/custom',
    {
      branch_id: params.branchId,
      developer_pin: params.developerPin,
      blueprint: params.blueprint,
    },
  );
  return res.report;
}

export async function deleteCustomReportApi(params: {
  reportId: string;
  developerPin: string;
}): Promise<void> {
  const res = await fetch(
    `/api/reports/custom/${encodeURIComponent(params.reportId)}?developer_pin=${encodeURIComponent(params.developerPin)}`,
    { method: 'DELETE', credentials: 'same-origin' },
  );
  const json = (await res.json()) as { ok: boolean; error?: string };
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
}

export async function previewLedgerActionApi(params: {
  targetAction: string;
  payload: Record<string, unknown>;
  branchId?: string;
}): Promise<LedgerPreviewResultDto> {
  const res = await apiPost<{ ok: boolean; preview: LedgerPreviewResultDto }>(
    '/api/accounting/ledger-preview',
    {
      target_action: params.targetAction,
      payload: params.payload,
      ...(params.branchId ? { branch_id: params.branchId } : {}),
    },
  );
  return res.preview;
}

export async function fetchAuditLogsApi(params: {
  branchId?: string;
  actionName?: string;
  actorType?: string;
  limit?: number;
}): Promise<{
  total_count: number;
  entries: Array<{
    id: string;
    timestamp: string;
    actor_type: string;
    actor_id: string | null;
    action_name: string;
    entity_type: string;
    entity_id: string;
    reason: string | null;
    override_by_user_id: string | null;
  }>;
}> {
  const qs = new URLSearchParams();
  if (params.branchId) qs.set('branch_id', params.branchId);
  if (params.actionName) qs.set('action_name', params.actionName);
  if (params.actorType) qs.set('actor_type', params.actorType);
  if (params.limit) qs.set('limit', String(params.limit));
  return apiGet<{
    ok: boolean;
    total_count: number;
    entries: Array<{
      id: string;
      timestamp: string;
      actor_type: string;
      actor_id: string | null;
      action_name: string;
      entity_type: string;
      entity_id: string;
      reason: string | null;
      override_by_user_id: string | null;
    }>;
  }>(`/api/audit?${qs.toString()}`);
}

export async function verifyBackupDeepApi(backupId: string): Promise<{
  backupId: string;
  checksumValid: boolean;
  nonPlaintextHeader: boolean;
  decryptionVerified: boolean;
  integrityCheck: string;
  tableCount: number;
  verifiedAt: string;
}> {
  const res = await apiPost<{
    ok: boolean;
    verification: {
      backupId: string;
      checksumValid: boolean;
      nonPlaintextHeader: boolean;
      decryptionVerified: boolean;
      integrityCheck: string;
      tableCount: number;
      verifiedAt: string;
    };
  }>('/api/backups/verify', { backup_id: backupId });
  return res.verification;
}

export async function restoreBackupSafeApi(params: {
  backupId: string;
  ownerPin: string;
}): Promise<{
  restored: boolean;
  backup_id: string;
  safety_backup_id: string;
  safety_backup_path: string;
  integrity_check: string;
}> {
  return apiPost<{
    ok: boolean;
    restored: boolean;
    backup_id: string;
    safety_backup_id: string;
    safety_backup_path: string;
    integrity_check: string;
  }>(
    '/api/backups/restore',
    { backup_id: params.backupId, owner_pin: params.ownerPin },
    { notifyUnauthorized: false },
  );
}

export async function fetchRecipesAndModifiersApi(branchId: string): Promise<{
  recipes: Array<{
    recipe_id: string;
    parent_item_id: string;
    parent_item_sku: string;
    parent_item_name: string;
    sale_price_piasters: number;
    variant_key: string;
    notes: string | null;
    food_cost_piasters: number;
    gross_margin_piasters: number;
    gross_margin_bps: number;
    lines: Array<{
      id: string;
      ingredient_item_id: string;
      ingredient_sku: string;
      ingredient_name: string;
      base_unit: string;
      quantity_base_units: number;
      yield_factor_bps: number;
      exact_cost_milli_piasters: number;
    }>;
  }>;
  recipe_parent_items: Array<{ id: string; sku: string; name: string; item_type: string; sale_price_piasters: number }>;
  ingredient_items: Array<{ id: string; sku: string; name: string; base_unit: string; avg_cost_milli_piasters: number }>;
  modifier_groups: Array<{
    id: string;
    name: string;
    min_select: number;
    max_select: number;
    modifiers: Array<{
      id: string;
      name: string;
      modifier_behavior: 'add' | 'free_note' | 'exclude';
      price_piasters: number;
    }>;
    linked_items: Array<{ item_id: string; item_name: string; sort_order: number }>;
  }>;
}> {
  return apiGet<
    Awaited<ReturnType<typeof fetchRecipesAndModifiersApi>> & { ok: boolean }
  >(`/api/recipes?branch_id=${encodeURIComponent(branchId)}`);
}

export async function checkDuplicateStockGuardApi(params: Record<string, unknown>): Promise<{
  has_duplicate: boolean;
  warnings: string[];
  matches: Array<Record<string, unknown>>;
}> {
  return apiPost<{
    ok: boolean;
    has_duplicate: boolean;
    warnings: string[];
    matches: Array<Record<string, unknown>>;
  }>('/api/stock/duplicate-check', params);
}

export async function fetchDiningTablesApi(branchId: string): Promise<{
  tables: Array<{
    id: string;
    branch_id: string;
    table_code: string;
    section_name: string;
    capacity: number;
    status: 'available' | 'occupied';
    current_order_id: string | null;
    order_number: string | null;
    order_total_piasters: number | null;
    amount_due_piasters: number | null;
    item_count: number;
    items: Array<{
      order_item_id: string;
      item_id: string;
      item_name: string;
      quantity: number;
      line_total_piasters: number;
    }>;
  }>;
}> {
  return apiGet<
    Awaited<ReturnType<typeof fetchDiningTablesApi>> & { ok: boolean }
  >(`/api/tables?branch_id=${encodeURIComponent(branchId)}`);
}

export async function upsertDiningTableApi(params: {
  branch_id: string;
  table_code: string;
  section_name: string;
  capacity: number;
  id?: string;
}): Promise<void> {
  await apiPost('/api/tables', params);
}

export async function fetchDeliveryCustodyApi(branchId: string): Promise<{
  open_custodies: Array<Record<string, unknown>>;
  settlements: Array<Record<string, unknown>>;
  shortages: Array<Record<string, unknown>>;
  aggregator_settlements: Array<Record<string, unknown>>;
  pending_aggregator_orders: Array<Record<string, unknown>>;
  couriers: Array<{ id: string; name: string }>;
}> {
  return apiGet<{
    ok: boolean;
    open_custodies: Array<Record<string, unknown>>;
    settlements: Array<Record<string, unknown>>;
    shortages: Array<Record<string, unknown>>;
    aggregator_settlements: Array<Record<string, unknown>>;
    pending_aggregator_orders: Array<Record<string, unknown>>;
    couriers: Array<{ id: string; name: string }>;
  }>(`/api/delivery/custody?branch_id=${encodeURIComponent(branchId)}`);
}

export async function fetchShiftZReportApi(shiftId: string): Promise<{
  shift: Record<string, unknown>;
  blind_masked: boolean;
  payment_totals: Record<string, number | null>;
  channel_totals?: {
    dine_in_piasters: number | null;
    takeaway_piasters: number | null;
    delivery_piasters: number | null;
    aggregator_piasters: number | null;
    delivery_fees_piasters: number | null;
    service_charge_piasters: number | null;
    discounts_piasters: number | null;
    paid_orders_count: number | null;
    voided_orders_count: number | null;
    open_orders_count: number | null;
  };
  deposits: Array<Record<string, unknown>>;
  tip_payouts: Array<Record<string, unknown>>;
  expenses: Array<Record<string, unknown>>;
  device_z_reports: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
}> {
  return apiGet<{
    ok: boolean;
    shift: Record<string, unknown>;
    blind_masked: boolean;
    payment_totals: Record<string, number | null>;
    channel_totals?: {
      dine_in_piasters: number | null;
      takeaway_piasters: number | null;
      delivery_piasters: number | null;
      aggregator_piasters: number | null;
      delivery_fees_piasters: number | null;
      service_charge_piasters: number | null;
      discounts_piasters: number | null;
      paid_orders_count: number | null;
      voided_orders_count: number | null;
      open_orders_count: number | null;
    };
    deposits: Array<Record<string, unknown>>;
    tip_payouts: Array<Record<string, unknown>>;
    expenses: Array<Record<string, unknown>>;
    device_z_reports: Array<Record<string, unknown>>;
    events: Array<Record<string, unknown>>;
  }>(`/api/shifts/${encodeURIComponent(shiftId)}/z-report`);
}

// ============================================================
// Phase 11: Licensing, Thermal Printing, Cloud Sync & NexPilot Chat
// ============================================================

export async function fetchLicenseStatusApi(deviceId: string): Promise<LicenseStatusSnapshot> {
  const res = await fetch('/api/license/status', {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  if (res.status === 404) {
    return callKernelAction<LicenseStatusSnapshot>({
      action: 'core.license.status',
      payload: {},
      deviceId,
    });
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    status?: LicenseStatusSnapshot;
  } & Partial<LicenseStatusSnapshot>;
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return (json.status ?? json) as LicenseStatusSnapshot;
}

export async function activateLicenseApi(licenseKey: string): Promise<{
  activated: boolean;
  status: LicenseStatusSnapshot;
}> {
  return apiPost<{
    ok: boolean;
    activated: boolean;
    status: LicenseStatusSnapshot;
  }>('/api/license/activate', { license_key: licenseKey });
}

export async function fetchPrintHardwareConfigApi(
  branchId: string,
  deviceId: string,
): Promise<PrintHardwareConfigDto> {
  const res = await fetch(`/api/printer/hardware?branch_id=${encodeURIComponent(branchId)}`, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  if (res.status === 404) {
    return callKernelAction<PrintHardwareConfigDto>({
      action: 'core.printer.getHardwareConfig',
      payload: { branch_id: branchId },
      deviceId,
    });
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    config?: PrintHardwareConfigDto;
  };
  if (!res.ok || !json.ok || !json.config) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return json.config;
}

export async function savePrintHardwareConfigApi(params: {
  branchId: string;
  deviceId: string;
  config: Partial<Omit<PrintHardwareConfigDto, 'branch_id'>>;
}): Promise<PrintHardwareConfigDto> {
  const res = await fetch('/api/printer/hardware', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      branch_id: params.branchId,
      ...params.config,
    }),
  });
  if (res.status === 404) {
    return callKernelAction<PrintHardwareConfigDto>({
      action: 'core.printer.saveHardwareConfig',
      payload: {
        branch_id: params.branchId,
        ...params.config,
      },
      deviceId: params.deviceId,
    });
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    config?: PrintHardwareConfigDto;
  };
  if (!res.ok || !json.ok || !json.config) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return json.config;
}

export async function fetchPrintQueueApi(
  branchId: string,
  deviceId: string,
): Promise<PrintQueueJobDto[]> {
  const res = await fetch(
    `/api/printer/queue?branch_id=${encodeURIComponent(branchId)}&limit=50`,
    {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    },
  );
  if (res.status === 404) {
    const fallback = await callKernelAction<{ jobs: PrintQueueJobDto[] }>({
      action: 'core.printer.queueList',
      payload: { branch_id: branchId, limit: 50 },
      deviceId,
    });
    return fallback.jobs ?? [];
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    jobs?: PrintQueueJobDto[];
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return json.jobs ?? [];
}

export async function testPrintHardwareApi(params: {
  branchId: string;
  deviceId: string;
  paperWidth?: '80mm' | '58mm';
  openCashDrawer?: boolean;
  profile?: 'receipt' | 'kitchen' | 'bar';
}): Promise<{
  job_id: string;
  status: 'queued' | 'printed' | 'failed';
  transport_mode: string;
  error: string | null;
}> {
  const res = await fetch('/api/printer/test-print', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      branch_id: params.branchId,
      paper_width: params.paperWidth,
      open_cash_drawer: params.openCashDrawer,
      ...(params.profile ? { profile: params.profile } : {}),
    }),
  });
  if (res.status === 404) {
    return callKernelAction({
      action: 'core.printer.testPrint',
      payload: {
        branch_id: params.branchId,
        paper_width: params.paperWidth,
        open_cash_drawer: params.openCashDrawer,
        ...(params.profile ? { profile: params.profile } : {}),
      },
      deviceId: params.deviceId,
    });
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    result?: {
      job_id: string;
      status: 'queued' | 'printed' | 'failed';
      transport_mode: string;
      error: string | null;
    };
    job_id?: string;
    status?: 'queued' | 'printed' | 'failed';
    transport_mode?: string;
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  if (json.result) {
    return json.result;
  }
  return {
    job_id: json.job_id ?? '',
    status: json.status ?? 'queued',
    transport_mode: json.transport_mode ?? 'browser_preview',
    error: null,
  };
}

export async function retryFailedPrintJobsApi(params: {
  branchId: string;
  deviceId: string;
  jobId?: string;
}): Promise<{ retried_count: number; retried_job_ids: string[] }> {
  const res = await fetch('/api/printer/retry', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      branch_id: params.branchId,
      ...(params.jobId ? { job_id: params.jobId } : {}),
    }),
  });
  if (res.status === 404) {
    return callKernelAction({
      action: 'core.printer.retryFailed',
      payload: {
        branch_id: params.branchId,
        ...(params.jobId ? { job_id: params.jobId } : {}),
      },
      deviceId: params.deviceId,
    });
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    retried_count?: number;
    retried_job_ids?: string[];
    result?: { retried_count: number; retried_job_ids: string[] };
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return json.result ?? {
    retried_count: json.retried_count ?? 0,
    retried_job_ids: json.retried_job_ids ?? [],
  };
}

export async function fetchSyncStatusApi(
  branchId: string,
  deviceId: string,
): Promise<CloudSyncStatusDto> {
  const res = await fetch(`/api/sync/status?branch_id=${encodeURIComponent(branchId)}`, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  if (res.status === 404) {
    return callKernelAction<CloudSyncStatusDto>({
      action: 'pulse.sync.status',
      payload: { branch_id: branchId },
      deviceId,
    });
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    status?: CloudSyncStatusDto;
  } & Partial<CloudSyncStatusDto>;
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return (json.status ?? json) as CloudSyncStatusDto;
}

export async function triggerSyncNowApi(
  branchId: string,
  deviceId: string,
): Promise<CloudSyncStatusDto & { triggered?: boolean; requeued_failed_count?: number }> {
  const res = await fetch('/api/sync/trigger', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branch_id: branchId, requeue_failed: true }),
  });
  if (res.status === 404) {
    return callKernelAction<
      CloudSyncStatusDto & { triggered?: boolean; requeued_failed_count?: number }
    >({
      action: 'pulse.sync.triggerNow',
      payload: { branch_id: branchId, requeue_failed: true },
      deviceId,
    });
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    status?: CloudSyncStatusDto & { triggered?: boolean; requeued_failed_count?: number };
  } & Partial<CloudSyncStatusDto & { triggered?: boolean; requeued_failed_count?: number }>;
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return (json.status ?? json) as CloudSyncStatusDto & {
    triggered?: boolean;
    requeued_failed_count?: number;
  };
}

export type PilotChatEngineId = 'opencode' | 'agy' | 'ollama' | 'direct-api' | 'auto';

export interface PilotChatModelDto {
  id: string;
  name: string;
  providerId: string;
  isDefault?: boolean;
}

export async function fetchPilotChatModelsApi(
  engineId: PilotChatEngineId,
): Promise<{
  models: PilotChatModelDto[];
  antigravityTempCache?: AntigravityTempCacheReportDto;
}> {
  const res = await apiGet<{
    ok: boolean;
    engines?: Array<{ engine_id: string; models: PilotChatModelDto[] }>;
    models?: PilotChatModelDto[];
    antigravity_temp_cache?: AntigravityTempCacheReportDto;
  }>(`/api/nexpilot/chat/models?engine=${encodeURIComponent(engineId)}`);
  const engineEntry = res.engines?.find((e) => e.engine_id === engineId);
  const filteredModels =
    engineEntry?.models ??
    (res.models ?? []).filter((m) => m.providerId === engineId);
  return {
    models: filteredModels,
    antigravityTempCache: res.antigravity_temp_cache,
  };
}

export async function listPilotChatSessionsApi(
  branchId: string,
  deviceId: string,
): Promise<PilotChatSession[]> {
  const res = await callKernelAction<{ branch_id: string; sessions: PilotChatSession[] }>({
    action: 'nexpilot.chat.listSessions',
    payload: { branch_id: branchId },
    deviceId,
  });
  return res.sessions ?? [];
}

export async function getPilotChatSessionApi(
  branchId: string,
  sessionId: string,
  deviceId: string,
): Promise<PilotChatSession | null> {
  const res = await callKernelAction<{ branch_id: string; session: PilotChatSession | null }>({
    action: 'nexpilot.chat.getSession',
    payload: { branch_id: branchId, session_id: sessionId },
    deviceId,
  });
  return res.session ?? null;
}

export async function deletePilotChatSessionApi(
  branchId: string,
  sessionId: string,
  deviceId: string,
): Promise<boolean> {
  const res = await callKernelAction<{ deleted: boolean }>({
    action: 'nexpilot.chat.deleteSession',
    payload: { branch_id: branchId, session_id: sessionId },
    deviceId,
  });
  return Boolean(res.deleted);
}

export async function listQuickPromptsApi(
  deviceId: string,
  includeHidden = false,
): Promise<PilotQuickPrompt[]> {
  const qs = includeHidden ? '?include_hidden=1' : '';
  const res = await fetch(`/api/nexpilot/quick-prompts${qs}`, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  if (res.status === 404) {
    const fallback = await callKernelAction<{ prompts: PilotQuickPrompt[] }>({
      action: 'nexpilot.quickPrompt.list',
      payload: { include_hidden: includeHidden },
      deviceId,
    });
    return fallback.prompts ?? [];
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    prompts?: PilotQuickPrompt[];
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return json.prompts ?? [];
}

export async function upsertQuickPromptApi(
  input: {
    id?: string;
    title_ar: string;
    title_en?: string;
    prompt_text: string;
    category?: QuickPromptCategory;
    is_hidden?: boolean;
    order?: number;
  },
  deviceId: string,
): Promise<PilotQuickPrompt> {
  const res = await fetch('/api/nexpilot/quick-prompts', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (res.status === 404) {
    return callKernelAction<PilotQuickPrompt>({
      action: 'nexpilot.quickPrompt.upsert',
      payload: input,
      deviceId,
    });
  }
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    prompt?: PilotQuickPrompt;
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return (json.prompt ?? json) as PilotQuickPrompt;
}

export async function deleteQuickPromptApi(id: string, deviceId: string): Promise<boolean> {
  const res = await fetch(`/api/nexpilot/quick-prompts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (res.status === 404) {
    const fallback = await callKernelAction<{ deleted: boolean }>({
      action: 'nexpilot.quickPrompt.delete',
      payload: { id },
      deviceId,
    });
    return Boolean(fallback.deleted);
  }
  const json = (await res.json()) as { ok: boolean; error?: string; deleted?: boolean };
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return json.deleted ?? true;
}

export interface PilotStreamEvent {
  type: 'delta' | 'proposal' | 'done' | 'error' | 'session';
  text?: string;
  error?: string;
  session_id?: string;
  offline_engine?: boolean;
  proposal?: ProposalRecord;
}

export async function streamPilotChatTurnApi(params: {
  branchId: string;
  sessionId?: string;
  engineId: PilotChatEngineId;
  model?: string;
  prompt: string;
  history?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  signal?: AbortSignal;
  onEvent: (event: PilotStreamEvent) => void;
}): Promise<void> {
  const res = await fetch('/api/nexpilot/chat/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    },
    body: JSON.stringify({
      branch_id: params.branchId,
      session_id: params.sessionId,
      engine_id: params.engineId,
      model: params.model,
      prompt: params.prompt,
      history: params.history,
    }),
    signal: params.signal,
  });

  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errJson.error ?? `HTTP ${res.status}`);
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('text/event-stream') || !res.body) {
    const json = (await res.json()) as {
      ok?: boolean;
      error?: string;
      assistant_text?: string;
      offline_engine?: boolean;
      session_id?: string;
      proposals?: ProposalRecord[];
    };
    if (json.session_id) {
      params.onEvent({ type: 'session', session_id: json.session_id });
    }
    if (json.assistant_text) {
      params.onEvent({ type: 'delta', text: json.assistant_text });
    }
    if (Array.isArray(json.proposals)) {
      for (const prop of json.proposals) {
        params.onEvent({ type: 'proposal', proposal: prop });
      }
    }
    if (json.error) {
      params.onEvent({
        type: 'error',
        error: json.error,
        offline_engine: json.offline_engine,
        text: json.assistant_text,
      });
    }
    params.onEvent({ type: 'done', session_id: json.session_id });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEventName = '';

  const dispatchFrame = (eventName: string, dataRaw: string): void => {
    const trimmed = dataRaw.trim();
    if (!trimmed) return;
    if (trimmed === '[DONE]') {
      params.onEvent({ type: 'done' });
      return;
    }
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const kind =
        typeof parsed['type'] === 'string'
          ? parsed['type']
          : eventName || 'delta';
      if (kind === 'session' || typeof parsed['session_id'] === 'string') {
        if (typeof parsed['session_id'] === 'string') {
          params.onEvent({ type: 'session', session_id: parsed['session_id'] });
        }
        if (kind === 'session') return;
      }
      if (kind === 'delta') {
        params.onEvent({
          type: 'delta',
          text: typeof parsed['text'] === 'string' ? parsed['text'] : '',
        });
      } else if (kind === 'proposal') {
        let prop: ProposalRecord | undefined;
        if (typeof parsed['proposal'] === 'object' && parsed['proposal'] !== null) {
          prop = parsed['proposal'] as ProposalRecord;
        } else if (typeof parsed['text'] === 'string') {
          try {
            prop = JSON.parse(parsed['text']) as ProposalRecord;
          } catch {
            prop = undefined;
          }
        }
        if (prop) {
          params.onEvent({ type: 'proposal', proposal: prop });
        }
      } else if (kind === 'error') {
        params.onEvent({
          type: 'error',
          error: typeof parsed['error'] === 'string' ? parsed['error'] : 'ENGINE_ERROR',
          text: typeof parsed['text'] === 'string' ? parsed['text'] : undefined,
          offline_engine:
            parsed['offline_engine'] === true ||
            (typeof parsed['error'] === 'string' && parsed['error'].startsWith('ENGINE_OFFLINE')),
        });
      } else if (kind === 'done') {
        params.onEvent({
          type: 'done',
          session_id: typeof parsed['session_id'] === 'string' ? parsed['session_id'] : undefined,
          offline_engine: parsed['offline_engine'] === true,
          error: typeof parsed['error'] === 'string' ? parsed['error'] : undefined,
        });
      }
    } catch {
      params.onEvent({ type: 'delta', text: trimmed });
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    let dataLines: string[] = [];

    for (const line of lines) {
      if (line === '') {
        if (dataLines.length > 0) {
          dispatchFrame(currentEventName, dataLines.join('\n'));
          dataLines = [];
          currentEventName = '';
        }
      } else if (line.startsWith('event:')) {
        currentEventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  }
  if (buffer.trim().startsWith('data:')) {
    dispatchFrame(currentEventName, buffer.trim().slice(5).trimStart());
  }
}

export async function lockScreenApi(): Promise<void> {
  await apiPost<{ ok: boolean }>('/api/auth/lock', {}, { notifyUnauthorized: false });
}

export async function changeOwnPinApi(params: {
  current_pin: string;
  new_pin: string;
}): Promise<{ user_id: string; pin_updated: boolean; updated_at: string }> {
  const res = await apiPost<{
    ok: boolean;
    result: { user_id: string; pin_updated: boolean; updated_at: string };
  }>('/api/auth/change-pin', params);
  return res.result;
}

export async function fetchAutoLockConfigApi(): Promise<SecurityAutoLockConfigDto> {
  const res = await apiGet<{ ok: boolean; config: SecurityAutoLockConfigDto }>(
    '/api/security/auto-lock',
  );
  return res.config;
}

export async function saveAutoLockConfigApi(params: {
  enabled?: boolean;
  idle_minutes?: number;
}): Promise<SecurityAutoLockConfigDto> {
  const res = await apiPost<{ ok: boolean; config: SecurityAutoLockConfigDto }>(
    '/api/security/auto-lock',
    params,
  );
  return res.config;
}

export async function fetchBackupScheduleApi(): Promise<{
  schedule: BackupScheduleConfigDto;
  status: BackupSchedulerStatusDto;
}> {
  const res = await apiGet<{
    ok: boolean;
    schedule: BackupScheduleConfigDto;
    status: BackupSchedulerStatusDto;
  }>('/api/backups/schedule');
  return { schedule: res.schedule, status: res.status };
}

export async function saveBackupScheduleApi(
  params: Partial<BackupScheduleConfigDto>,
): Promise<{
  schedule: BackupScheduleConfigDto;
  status: BackupSchedulerStatusDto;
}> {
  const res = await apiPost<{
    ok: boolean;
    schedule: BackupScheduleConfigDto;
    status: BackupSchedulerStatusDto;
  }>('/api/backups/schedule', params);
  return { schedule: res.schedule, status: res.status };
}

export async function fetchShiftControlsApi(branchId: string): Promise<BranchShiftControlsDto> {
  const res = await apiGet<{ ok: boolean; controls: BranchShiftControlsDto }>(
    `/api/shifts/controls?branch_id=${encodeURIComponent(branchId)}`,
  );
  return res.controls;
}

export async function saveShiftControlsApi(
  params: Partial<BranchShiftControlsDto> & { branch_id: string },
): Promise<BranchShiftControlsDto> {
  const res = await apiPost<{ ok: boolean; controls: BranchShiftControlsDto }>(
    '/api/shifts/controls',
    params,
  );
  return res.controls;
}

export async function updateCustomerApi(
  customerId: string,
  params: {
    name?: string;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    tax_id?: string | null;
  },
): Promise<CustomerDirectoryRecord> {
  const res = await apiPut<{ ok: boolean; customer: CustomerDirectoryRecord }>(
    `/api/customers/${encodeURIComponent(customerId)}`,
    params,
  );
  return res.customer;
}

export async function fetchPilotPolicyApi(): Promise<{
  caller_policy: UserNexPilotPolicyDto | null;
  users: UserNexPilotPolicyDto[];
}> {
  const res = await apiGet<{
    ok: boolean;
    caller_policy: UserNexPilotPolicyDto | null;
    users: UserNexPilotPolicyDto[];
  }>('/api/nexpilot/policy');
  return {
    caller_policy: res.caller_policy ?? null,
    users: res.users ?? [],
  };
}

export async function setPilotUserAccessApi(params: {
  user_id: string;
  allow_cli_agent?: boolean;
  allow_direct_api?: boolean;
  access_level?: 'read_only' | 'read_and_propose';
}): Promise<UserNexPilotPolicyDto> {
  const res = await apiPost<{ ok: boolean; policy: UserNexPilotPolicyDto }>(
    '/api/nexpilot/policy/user',
    params,
  );
  return res.policy;
}

export async function fetchPilotDirectApiConfigApi(): Promise<DirectApiMaskedConfigDto> {
  const res = await apiGet<{ ok: boolean; config: DirectApiMaskedConfigDto }>(
    '/api/nexpilot/direct-api',
  );
  return res.config;
}

export async function savePilotDirectApiConfigApi(params: {
  provider_label?: string;
  base_url: string;
  model: string;
  api_key?: string;
}): Promise<DirectApiMaskedConfigDto> {
  const res = await apiPost<{ ok: boolean; config: DirectApiMaskedConfigDto }>(
    '/api/nexpilot/direct-api',
    params,
  );
  return res.config;
}

export async function fetchPilotMemoryApi(
  branchId?: string,
  userId?: string,
): Promise<PilotUserMemoryDto> {
  const sp = new URLSearchParams();
  if (branchId) sp.set('branch_id', branchId);
  if (userId) sp.set('user_id', userId);
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  const res = await apiGet<{ ok: boolean; memory: PilotUserMemoryDto }>(
    `/api/nexpilot/memory${qs}`,
  );
  return res.memory;
}

export async function savePilotMemoryApi(params: {
  notes: string;
  branch_id?: string;
  user_id?: string;
}): Promise<PilotUserMemoryDto> {
  const res = await apiPost<{ ok: boolean; memory: PilotUserMemoryDto }>(
    '/api/nexpilot/memory',
    params,
  );
  return res.memory;
}

// ============================================================
// Phase 14: NexCustody & Non-POS NexBooks API Helpers
// ============================================================
export async function fetchCustodySummaryApi(params: {
  branch_id: string;
  from_date?: string;
  to_date?: string;
}): Promise<CustodySummaryData> {
  const sp = new URLSearchParams({ branch_id: params.branch_id });
  if (params.from_date) sp.set('from_date', params.from_date);
  if (params.to_date) sp.set('to_date', params.to_date);
  const res = await apiGet<{ ok: boolean } & CustodySummaryData>(
    `/api/custody/summary?${sp.toString()}`,
  );
  return res;
}

export async function fetchCustodyWalletsApi(
  branchId: string,
  includeInactive = false,
): Promise<CustodyWalletRecord[]> {
  const sp = new URLSearchParams({ branch_id: branchId });
  if (includeInactive) sp.set('include_inactive', '1');
  const res = await apiGet<{ ok: boolean; wallets: CustodyWalletRecord[] }>(
    `/api/custody/wallets?${sp.toString()}`,
  );
  return res.wallets;
}

export async function createCustodyWalletApi(params: {
  branch_id: string;
  name: string;
  wallet_kind: 'main_safe' | 'sub_safe' | 'personal_custody';
  holder_name?: string;
  holder_user_id?: string;
  allow_negative?: boolean;
  opening_balance_piasters?: number;
  opening_date?: string;
  owner_pin?: string;
  notes?: string;
}): Promise<CustodyWalletRecord> {
  const res = await apiPost<{ ok: boolean; wallet: CustodyWalletRecord }>(
    '/api/custody/wallets',
    params,
  );
  return res.wallet;
}

export async function updateCustodyWalletApi(
  walletId: string,
  params: {
    name?: string;
    holder_name?: string;
    allow_negative?: boolean;
    is_active?: boolean;
    notes?: string;
  },
): Promise<CustodyWalletRecord> {
  const res = await apiPut<{ ok: boolean; wallet: CustodyWalletRecord }>(
    `/api/custody/wallets/${encodeURIComponent(walletId)}`,
    params,
  );
  return res.wallet;
}

export async function fetchCustodyRevenueSourcesApi(
  branchId: string,
  includeInactive = false,
): Promise<CustodyRevenueSourceRecord[]> {
  const sp = new URLSearchParams({ branch_id: branchId });
  if (includeInactive) sp.set('include_inactive', '1');
  const res = await apiGet<{
    ok: boolean;
    revenue_sources: CustodyRevenueSourceRecord[];
  }>(`/api/custody/revenue-sources?${sp.toString()}`);
  return res.revenue_sources;
}

export async function createCustodyRevenueSourceApi(params: {
  branch_id: string;
  name: string;
  source_kind: 'tickets' | 'tenant_rent' | 'utility_recovery' | 'sub_activity' | 'other';
  default_sub_category?: string;
  notes?: string;
}): Promise<CustodyRevenueSourceRecord> {
  const res = await apiPost<{
    ok: boolean;
    revenue_source: CustodyRevenueSourceRecord;
  }>('/api/custody/revenue-sources', params);
  return res.revenue_source;
}

export async function recordCustodyTransferApi(params: {
  branch_id: string;
  from_wallet_id: string;
  to_wallet_id: string;
  amount_piasters: number;
  operational_date?: string;
  ref_no?: string;
  description?: string;
}): Promise<CustodyTransactionRecord> {
  const res = await apiPost<{
    ok: boolean;
    transaction: CustodyTransactionRecord;
  }>('/api/custody/transfers', params);
  return res.transaction;
}

export async function recordCustodySpendApi(params: {
  branch_id: string;
  wallet_id: string;
  spend_kind: 'expense' | 'fixed_asset' | 'supplier_payment' | 'employee_advance';
  amount_piasters: number;
  operational_date?: string;
  target_account_id?: string;
  asset_name?: string;
  supplier_id?: string;
  employee_name?: string;
  category_label?: string;
  sub_category_label?: string;
  cost_center_id?: string;
  ref_no?: string;
  description?: string;
}): Promise<CustodyTransactionRecord> {
  const res = await apiPost<{
    ok: boolean;
    transaction: CustodyTransactionRecord;
  }>('/api/custody/spend', params);
  return res.transaction;
}

export async function recoverCustodyAdvanceApi(params: {
  branch_id: string;
  wallet_id: string;
  amount_piasters: number;
  employee_name: string;
  operational_date?: string;
  ref_no?: string;
  description?: string;
}): Promise<CustodyTransactionRecord> {
  const res = await apiPost<{
    ok: boolean;
    transaction: CustodyTransactionRecord;
  }>('/api/custody/advances/recover', params);
  return res.transaction;
}

export async function recordCustodyRevenueApi(params: {
  branch_id: string;
  revenue_source_id: string;
  wallet_id: string;
  amount_piasters: number;
  operational_date?: string;
  payment_method?: string;
  category_label?: string;
  sub_category_label?: string;
  cost_center_id?: string;
  ref_no?: string;
  description?: string;
}): Promise<CustodyTransactionRecord> {
  const res = await apiPost<{
    ok: boolean;
    transaction: CustodyTransactionRecord;
  }>('/api/custody/revenues', params);
  return res.transaction;
}

export async function recordCustodyOwnerFinancingApi(params: {
  branch_id: string;
  wallet_id: string;
  direction: 'in' | 'out';
  amount_piasters: number;
  owner_pin: string;
  operational_date?: string;
  ref_no?: string;
  description?: string;
}): Promise<CustodyTransactionRecord> {
  const res = await apiPost<{
    ok: boolean;
    transaction: CustodyTransactionRecord;
  }>('/api/custody/owner-financing', params);
  return res.transaction;
}

export async function fetchCustodyTransactionsApi(params: {
  branch_id: string;
  wallet_id?: string;
  tx_type?: string;
  from_date?: string;
  to_date?: string;
  include_cancelled?: boolean;
}): Promise<CustodyTransactionRecord[]> {
  const sp = new URLSearchParams({ branch_id: params.branch_id });
  if (params.wallet_id) sp.set('wallet_id', params.wallet_id);
  if (params.tx_type) sp.set('tx_type', params.tx_type);
  if (params.from_date) sp.set('from_date', params.from_date);
  if (params.to_date) sp.set('to_date', params.to_date);
  if (params.include_cancelled === false) sp.set('include_cancelled', '0');
  const res = await apiGet<{
    ok: boolean;
    transactions: CustodyTransactionRecord[];
  }>(`/api/custody/transactions?${sp.toString()}`);
  return res.transactions;
}

export async function cancelCustodyTransactionApi(
  txId: string,
  reason: string,
): Promise<CustodyTransactionRecord> {
  const res = await apiPost<{
    ok: boolean;
    transaction: CustodyTransactionRecord;
  }>(`/api/custody/transactions/${encodeURIComponent(txId)}/cancel`, { cancel_reason: reason });
  return res.transaction;
}

export async function fetchCustodySettlementApi(params: {
  wallet_id: string;
  from_date?: string;
  to_date?: string;
}): Promise<CustodySettlementReportData> {
  const sp = new URLSearchParams({ wallet_id: params.wallet_id });
  if (params.from_date) sp.set('from_date', params.from_date);
  if (params.to_date) sp.set('to_date', params.to_date);
  const res = await apiGet<{
    ok: boolean;
    settlement: CustodySettlementReportData;
  }>(`/api/custody/reports/settlement?${sp.toString()}`);
  return res.settlement;
}

export async function fetchBackofficeExpensesApi(
  branchId: string,
): Promise<BackofficeExpenseRecord[]> {
  const res = await apiGet<{
    ok: boolean;
    backoffice_expenses: BackofficeExpenseRecord[];
  }>(`/api/accounting/backoffice-expenses?branch_id=${encodeURIComponent(branchId)}`);
  return res.backoffice_expenses;
}

export async function createBackofficeExpenseApi(params: {
  branch_id: string;
  expense_date?: string;
  expense_account_id: string;
  paid_from_account_id: string;
  cost_center_id?: string;
  amount_piasters: number;
  payment_method: string;
  ref_no?: string;
  category_label?: string;
  sub_category_label?: string;
  notes?: string;
  save_as_draft?: boolean;
}): Promise<BackofficeExpenseRecord> {
  const res = await apiPost<{
    ok: boolean;
    expense: BackofficeExpenseRecord;
  }>('/api/accounting/backoffice-expenses', params);
  return res.expense;
}

export async function cancelBackofficeExpenseApi(
  expenseId: string,
  reason: string,
): Promise<BackofficeExpenseRecord> {
  const res = await apiPost<{
    ok: boolean;
    expense: BackofficeExpenseRecord;
  }>(`/api/accounting/backoffice-expenses/${encodeURIComponent(expenseId)}/cancel`, { cancel_reason: reason });
  return res.expense;
}

export async function fetchSupplierBillsApi(
  branchId: string,
): Promise<SupplierBillRecord[]> {
  const res = await apiGet<{
    ok: boolean;
    supplier_bills: SupplierBillRecord[];
  }>(`/api/accounting/supplier-bills?branch_id=${encodeURIComponent(branchId)}`);
  return res.supplier_bills;
}

export async function createSupplierBillApi(params: {
  branch_id: string;
  supplier_id: string;
  supplier_invoice_no?: string;
  bill_date?: string;
  due_date?: string;
  cost_center_id?: string;
  notes?: string;
  save_as_draft?: boolean;
  lines: Array<{
    line_kind: 'service_expense' | 'fixed_asset';
    target_account_id: string;
    description: string;
    quantity: number;
    unit_price_piasters: number;
    line_vat_piasters: number;
    asset_name?: string;
  }>;
}): Promise<SupplierBillRecord> {
  const res = await apiPost<{
    ok: boolean;
    supplier_bill: SupplierBillRecord;
  }>('/api/accounting/supplier-bills', params);
  return res.supplier_bill;
}

export async function cancelSupplierBillApi(
  billId: string,
  reason: string,
): Promise<SupplierBillRecord> {
  const res = await apiPost<{
    ok: boolean;
    supplier_bill: SupplierBillRecord;
  }>(`/api/accounting/supplier-bills/${encodeURIComponent(billId)}/cancel`, { cancel_reason: reason });
  return res.supplier_bill;
}

export async function fetchFixedAssetsApi(
  branchId: string,
): Promise<FixedAssetRecord[]> {
  const res = await apiGet<{
    ok: boolean;
    fixed_assets: FixedAssetRecord[];
  }>(`/api/accounting/fixed-assets?branch_id=${encodeURIComponent(branchId)}`);
  return res.fixed_assets;
}

export async function registerFixedAssetApi(params: {
  branch_id: string;
  name: string;
  asset_account_id: string;
  acquisition_date?: string;
  acquisition_cost_piasters: number;
  source_type?: 'manual';
  paid_from_account_id?: string;
  notes?: string;
}): Promise<FixedAssetRecord> {
  const res = await apiPost<{
    ok: boolean;
    fixed_asset: FixedAssetRecord;
  }>('/api/accounting/fixed-assets', { source_type: 'manual', ...params });
  return res.fixed_asset;
}

export async function fetchBranchCutoffApi(
  branchId: string,
): Promise<{ branch_id: string; operational_day_cutoff_time: string; current_operational_date: string }> {
  const res = await apiGet<{
    ok: boolean;
    branch_id: string;
    operational_day_cutoff_time: string;
    current_operational_date: string;
  }>(`/api/accounting/branch-cutoff?branch_id=${encodeURIComponent(branchId)}`);
  return res;
}

export async function updateBranchCutoffApi(params: {
  branch_id: string;
  cutoff_time: string;
}): Promise<{ branch_id: string; operational_day_cutoff_time: string }> {
  const res = await apiPut<{
    ok: boolean;
    branch_id: string;
    operational_day_cutoff_time: string;
  }>('/api/accounting/branch-cutoff', {
    branch_id: params.branch_id,
    operational_day_cutoff_time: params.cutoff_time,
  });
  return res;
}
