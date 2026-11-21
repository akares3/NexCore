export type PluginVertical = 'core' | 'retail' | 'fnb' | 'crm' | 'owner' | 'ai';

export type PluginUiSlotKind =
  | 'sidebar_route'
  | 'pos_toolbar'
  | 'pos_checkout_panel'
  | 'dashboard_widget'
  | 'settings_panel';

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
}

export interface PluginRuntimeStatus {
  manifest: NexCorePluginManifest;
  branch_id: string;
  is_enabled: boolean;
  config: Record<string, unknown>;
  updated_at: string | null;
}

export type VerticalPresetName = 'retail' | 'fnb' | 'hybrid';

export type DryRunProposalStatus = 'pending_approval' | 'executed' | 'rejected';

export interface DryRunProposalRecord {
  proposal_id: string;
  branch_id: string;
  action_name: string;
  payload: Record<string, unknown>;
  summary_ar: string;
  proposed_by_agent_id: string;
  dry_run_preview: unknown;
  execution_idempotency_key: string;
  status: DryRunProposalStatus;
  created_at: string;
  decided_at: string | null;
  decided_by_user_id: string | null;
  decision_reason: string | null;
  executed_audit_id: string | null;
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
