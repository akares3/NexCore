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
