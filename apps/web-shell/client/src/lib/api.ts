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
  BootstrapData,
  DocumentContextResponse,
  DocumentContextTimelineItem,
  DocumentContextType,
  PublicLoginInfo,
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

export async function fetchPilotAgentsApi(probe = false): Promise<{
  agents: PilotScannedAgentDto[];
  connections: PilotConnectionDto[];
}> {
  return apiGet<{
    ok: boolean;
    agents: PilotScannedAgentDto[];
    connections: PilotConnectionDto[];
  }>(`/api/nexpilot/agents${probe ? '?probe=1' : ''}`);
}

export async function connectPilotAgentApi(params: {
  agentId: string;
  branchId: string;
  allBranches?: boolean;
}): Promise<{ connection: PilotConnectionDto; connections: PilotConnectionDto[] }> {
  return apiPost<{
    ok: boolean;
    connection: PilotConnectionDto;
    connections: PilotConnectionDto[];
  }>('/api/nexpilot/agents/connect', {
    agent_id: params.agentId,
    branch_id: params.branchId,
    all_branches: Boolean(params.allBranches),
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
    deposits: Array<Record<string, unknown>>;
    tip_payouts: Array<Record<string, unknown>>;
    expenses: Array<Record<string, unknown>>;
    device_z_reports: Array<Record<string, unknown>>;
    events: Array<Record<string, unknown>>;
  }>(`/api/shifts/${encodeURIComponent(shiftId)}/z-report`);
}
