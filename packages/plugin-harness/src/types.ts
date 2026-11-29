export type PluginVertical =
  | 'core'
  | 'retail'
  | 'fnb'
  | 'crm'
  | 'owner'
  | 'ai'
  | 'custody'
  | 'contracting'
  | 'manufacturing'
  | 'custom';

export type PluginUiSlotKind =
  | 'sidebar_route'
  | 'pos_toolbar'
  | 'pos_checkout_panel'
  | 'dashboard_widget'
  | 'settings_panel'
  | 'launcher_tile';

export type PluginAvailability = 'installed' | 'builtin' | 'coming_soon';

export interface PluginUiFieldDefinition {
  name: string;
  label_ar: string;
  label_en?: string;
  type: 'text' | 'number' | 'date' | 'select' | 'boolean' | 'currency_piasters';
  required?: boolean;
  options?: Array<{ label_ar: string; value: string }>;
}

export interface PluginUiKpiDefinition {
  key: string;
  title_ar: string;
  title_en?: string;
  format?: 'number' | 'currency_egp' | 'percent';
}

export interface PluginUiActionDefinition {
  action_id: string;
  label_ar: string;
  action_name?: string;
  post_to_journal?: boolean;
  requires_confirmation?: boolean;
}

export interface PluginUiSchema {
  version: '1.0';
  kpis?: PluginUiKpiDefinition[];
  fields?: PluginUiFieldDefinition[];
  actions?: PluginUiActionDefinition[];
  primary_table_name?: string;
}

export interface PluginEntitlementContext {
  branchId: string;
  pluginId?: string;
  developerPin?: string;
  deviceId?: string;
  actorId?: string;
  allowTestBypass?: boolean;
}

export interface PluginEntitlementResult {
  allowed: boolean;
  reason?: string;
  lockoutRemainingMs?: number;
  tier?: 'none' | 'tier_5_attempts' | 'tier_10_attempts' | 'tier_15_attempts';
}

export interface PluginEntitlementProvider {
  id: string;
  verifyEntitlement: (
    ctx: PluginEntitlementContext,
  ) => Promise<PluginEntitlementResult> | PluginEntitlementResult;
}

export type KernelModuleId = 'inventory' | 'accounting' | 'pos' | 'kds';

export interface PluginUiSlotDescriptor {
  slot_id: string;
  kind: PluginUiSlotKind;
  route?: string;
  label_ar: string;
  label_en: string;
  order: number;
}

export interface NexCorePluginManifest {
  id: string;
  brand_name: string;
  title_ar: string;
  description_ar: string;
  version: string;
  vertical: PluginVertical;
  kernel_module?: KernelModuleId;
  requires: readonly string[];
  actions: readonly string[];
  ui_slots: readonly PluginUiSlotDescriptor[];
  default_enabled: boolean;
  availability?: PluginAvailability;
  icon?: string;
  logo_url?: string;
  ui_schema?: PluginUiSchema;
  client_entry?: string;
}

export interface ExternalPluginManifest {
  id: string;
  brand_name: string;
  title_ar: string;
  description_ar: string;
  version: string;
  vertical: PluginVertical;
  requires?: readonly string[];
  actions?: readonly string[];
  ui_slots?: readonly PluginUiSlotDescriptor[];
  default_enabled?: boolean;
  availability?: PluginAvailability;
  icon?: string;
  logo_url?: string;
  ui_schema?: PluginUiSchema;
  client_entry?: string;
  author?: string;
  created_at?: string;
}

export interface CatalogPluginItem {
  id: string;
  brand_name: string;
  title_ar: string;
  description_ar: string;
  version: string;
  vertical: PluginVertical;
  icon?: string;
  logo_url?: string;
  availability: PluginAvailability;
  is_installed: boolean;
  is_enabled: boolean;
  is_external: boolean;
  is_removed: boolean;
  requires: readonly string[];
  ui_slots: readonly PluginUiSlotDescriptor[];
  ui_schema?: PluginUiSchema;
  client_entry?: string;
  updated_at?: string | null;
}

export interface PluginRuntimeStatus {
  manifest: NexCorePluginManifest;
  branch_id: string;
  is_enabled: boolean;
  config: Record<string, unknown>;
  updated_at: string | null;
}

export type VerticalPresetName =
  | 'retail'
  | 'fnb'
  | 'services'
  | 'contracting'
  | 'furniture'
  | 'hybrid';

export interface VerticalPresetDefinition {
  id: VerticalPresetName;
  label_ar: string;
  label_en: string;
  description_ar: string;
  enabled_plugins: readonly string[];
  nexcash_mode?: string;
}

export type DryRunProposalStatus = 'pending_approval' | 'executed' | 'rejected';

export interface DryRunProposalRecord {
  proposal_id: string;
  branch_id: string;
  action_name: string;
  payload: Record<string, unknown>;
  summary_ar: string;
  proposed_by_agent_id: string;
  dry_run_preview: unknown;
  preview_ids_are_ephemeral?: boolean;
  preview_id_note?: string;
  stabilized_id_field?: string | null;
  stabilized_id_value?: string | null;
  execution_idempotency_key: string;
  status: DryRunProposalStatus;
  created_at: string;
  decided_at: string | null;
  decided_by_user_id: string | null;
  decision_reason: string | null;
  executed_audit_id: string | null;
  confirmed_entity_id?: string | null;
  execution_result: unknown;
}

export interface BoundaryViolation {
  file_path: string;
  line: number;
  table_name: string;
  statement_snippet: string;
}

export interface BoundaryScanResult {
  ok: boolean;
  scanned_files: number;
  violations: BoundaryViolation[];
}
