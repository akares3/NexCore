import type {
  CatalogPluginItem,
  LicenseStatusSnapshot,
  LicenseVerificationState,
  PilotChatProposalRef,
  PilotChatSession,
  PilotChatTurn,
  PilotQuickPrompt,
  PluginAvailability,
  PluginUiSchema,
  PluginUiSlotDescriptor,
  PluginUiSlotKind,
  PluginVertical,
  QuickPromptCategory,
} from '@nexcore/plugin-harness';

export type {
  LicenseStatusSnapshot,
  LicenseVerificationState,
  PilotChatProposalRef,
  PilotChatSession,
  PilotChatTurn,
  PilotQuickPrompt,
  PluginUiSlotKind,
  QuickPromptCategory,
};

export type NavRoute =
  | 'launcher'
  | 'plugins'
  | 'plugin'
  | 'pilot'
  | 'dashboard'
  | 'pos'
  | 'orders'
  | 'shifts'
  | 'kds'
  | 'catalog'
  | 'stock'
  | 'purchases'
  | 'customers'
  | 'accounting'
  | 'custody'
  | 'reports'
  | 'settings';

export type VerticalPreset =
  | 'retail'
  | 'fnb'
  | 'services'
  | 'contracting'
  | 'furniture'
  | 'hybrid';

export interface AuthUser {
  id: string;
  name: string;
  branch_id: string | null;
  role_id?: string;
  role_code: string;
  role_name: string;
  max_order_discount_bps: number;
  must_change_default_pin?: boolean;
}

export interface PublicLoginUser {
  id: string;
  name: string;
  role_code: string;
  role_name: string;
  branch_id: string | null;
}

export interface PublicLoginInfo {
  organization: { name: string };
  data_mode: 'demo' | 'fresh';
  active_branch_id: string;
  users: PublicLoginUser[];
}

export interface BranchRecord {
  id: string;
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  is_local_server: number;
  is_active?: number;
  drawer_expense_max_piasters: number;
  cashier_max_shift_discount_piasters: number;
  tax_policy_id: string;
}

export interface WarehouseRecord {
  id: string;
  branch_id: string;
  name: string;
  branch_name: string;
  is_default_prep_warehouse: number;
  is_active?: number;
}

export interface DeviceRecord {
  id: string;
  branch_id: string;
  code: string;
  name: string;
  device_type: string;
}

export interface CategoryRecord {
  id: string;
  name: string;
  sort_order: number;
}

export interface StockMatrixWarehouseCell {
  warehouse_id: string;
  warehouse_name: string;
  branch_id: string;
  branch_name: string;
  on_hand_base_units: number;
  in_transit_in_base_units: number;
  is_low_stock: boolean;
}

export interface StockMatrixItem {
  item_id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category_id: string;
  base_unit: string;
  sale_price_piasters: number;
  avg_cost_milli_piasters: number;
  reorder_level_base_units: number;
  total_on_hand_base_units: number;
  total_in_transit_base_units: number;
  is_low_stock: boolean;
  by_warehouse: StockMatrixWarehouseCell[];
}

export interface ItemMetadataRecord {
  item_type: 'raw_ingredient' | 'recipe_item' | 'ready_item';
  prep_station: 'bar' | 'kitchen' | 'none';
  vat_applicable: number;
  auto_86_on_zero_stock: number;
  is_available: boolean;
  availability_reason: string | null;
}

export interface TransferLine {
  item_id: string;
  dispatched_quantity_base_units: number;
  received_quantity_base_units: number;
  shortage_quantity_base_units: number;
  unit_cost_milli_piasters: number;
}

export interface StockTransferRecord {
  transfer_id: string;
  transfer_number?: string;
  from_warehouse_id: string;
  from_branch_id: string;
  to_warehouse_id: string;
  to_branch_id: string;
  status: 'draft' | 'in_transit' | 'received' | 'received_with_variance' | 'cancelled';
  docstatus?: 0 | 1 | 2;
  amended_from?: string | null;
  cancel_reason?: string | null;
  items: TransferLine[];
  notes: string | null;
  receive_notes: string | null;
  dispatched_by: string | null;
  dispatched_at: string;
  received_by: string | null;
  received_at: string | null;
  cancelled_by?: string | null;
  cancelled_at?: string | null;
}

export interface PluginRuntimeStatus {
  manifest: {
    id: string;
    brand_name: string;
    title_ar: string;
    description_ar: string;
    version: string;
    vertical: PluginVertical;
    requires: string[];
    icon?: string;
    logo_url?: string;
    availability?: PluginAvailability;
    ui_slots?: readonly PluginUiSlotDescriptor[];
    ui_schema?: PluginUiSchema;
    client_entry?: string;
  };
  branch_id: string;
  is_enabled: boolean;
  config: Record<string, unknown>;
  updated_at: string | null;
}

export interface ProposalRecord {
  proposal_id: string;
  branch_id: string;
  action_name: string;
  payload: Record<string, unknown>;
  proposed_by_agent_id: string;
  summary_ar: string;
  status: 'pending_approval' | 'executed' | 'rejected' | 'failed';
  created_at: string;
  decided_at: string | null;
  decided_by_user_id: string | null;
  decision_reason: string | null;
  executed_audit_id: string | null;
}

export interface ItemModifierOption {
  id: string;
  name: string;
  modifier_behavior: 'add' | 'free_note' | 'exclude';
  price_piasters: number;
}

export interface ItemModifierGroup {
  id: string;
  name: string;
  min_select: number;
  max_select: number;
  modifiers: ItemModifierOption[];
}

export interface DiningTableRecord {
  id: string;
  branch_id: string;
  table_code: string;
  section_name: string;
  capacity: number;
  status: 'available' | 'occupied';
  current_order_id: string | null;
  order_number?: string | null;
  order_total_piasters?: number | null;
  amount_due_piasters?: number | null;
  item_count?: number;
  items?: Array<{
    order_item_id: string;
    item_id: string;
    item_name: string;
    quantity: number;
    line_total_piasters: number;
  }>;
}

export interface OpenShiftRecord {
  id: string;
  branch_id: string;
  device_id: string;
  cashier_user_id: string;
  cashier_name: string;
  tax_policy_id: string;
  status: string;
  opened_at: string;
  opening_float_piasters: number;
  used_discount_piasters?: number;
}

export interface RoleRecord {
  id: string;
  code: string;
  name: string;
  max_order_discount_bps: number;
}

export interface ExpenseCategoryRecord {
  id: string;
  name: string;
  account_id: string;
  account_code: string;
  account_name: string;
}

export interface AccountRecord {
  id: string;
  code: string;
  name: string;
  account_type: string;
  system_role: string | null;
  parent_account_id?: string | null;
  is_group?: number;
}

export interface CostCenterRecord {
  id: string;
  branch_id: string | null;
  code: string;
  name: string;
  parent_cost_center_id: string | null;
  is_group: 0 | 1;
  is_default: 0 | 1;
  is_active: 0 | 1;
  created_at?: string;
}

export interface FiscalYearRecord {
  id: string;
  name: string;
  year_start_date: string;
  year_end_date: string;
  is_short_year: 0 | 1;
  status: 'open' | 'closed';
  is_default: 0 | 1;
  created_at?: string;
}

export interface AccountTreeNode {
  id: string;
  code: string;
  name: string;
  account_type: string;
  system_role: string | null;
  parent_account_id: string | null;
  is_group: 0 | 1;
  is_active: 0 | 1;
  debit_piasters: number;
  credit_piasters: number;
  net_balance_piasters: number;
  children: AccountTreeNode[];
}

export interface PaymentEntryReferenceDto {
  reference_type: 'purchase_invoice' | 'sales_order';
  reference_id: string;
  allocated_piasters: number;
}

export interface PaymentEntryRecordDto {
  payment_entry_id: string;
  voucher_number: string;
  branch_id: string;
  payment_type: 'receive' | 'pay';
  party_type: 'customer' | 'supplier';
  party_id: string;
  payment_account_role:
    | 'cash_drawer'
    | 'main_safe'
    | 'instapay'
    | 'mobile_wallet'
    | 'bank_card_pos';
  cost_center_id: string | null;
  posting_date: string;
  paid_amount_piasters: number;
  allocated_amount_piasters: number;
  unallocated_amount_piasters: number;
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  references: PaymentEntryReferenceDto[];
}

export interface PartyOpenDocumentDto {
  document_type: 'purchase_invoice' | 'supplier_bill' | 'sales_order';
  document_id: string;
  document_number: string;
  document_date: string;
  total_piasters: number;
  allocated_piasters: number;
  remaining_piasters: number;
  status: string;
}

export interface PeriodClosingVoucherDto {
  id: string;
  voucher_number: string;
  branch_id: string;
  fiscal_year_id: string;
  period_start_date: string;
  period_end_date: string;
  closing_account_id: string;
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  net_income_piasters: number;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  remarks: string | null;
  created_at: string;
  submitted_at: string | null;
}

export interface WarehouseCostEntryDto {
  warehouse_id: string;
  warehouse_name: string;
  branch_id: string;
  item_id: string;
  sku: string;
  item_name: string;
  base_unit: string;
  qty_base_units: number;
  avg_cost_milli_piasters: number | null;
  cost_remainder_milli_piasters: number;
  total_valuation_piasters: number | null;
  updated_at: string;
}

export interface DelegatedPermissionRecordDto {
  id: string;
  user_id: string;
  user_name: string;
  role_code: string;
  permission_code: string;
  granted_by_user_id: string;
  granted_at: string;
  revoked_at: string | null;
  notes: string | null;
  active: boolean;
}

export interface SupplierSummaryRecord {
  id: string;
  name: string;
  phone: string | null;
  tax_id: string | null;
  payment_terms: string | null;
  is_active?: number;
  total_invoiced_piasters?: number;
  total_paid_piasters?: number;
}

export interface SetupProgress {
  branches_count: number;
  warehouses_count: number;
  suppliers_count: number;
  items_count: number;
  purchases_count: number;
  orders_count: number;
  customers_count: number;
  has_open_shift: boolean;
}

export type PrintPaperWidth = '80mm' | '58mm' | 'A4';
export type PrintTemplateKind =
  | 'customer_receipt'
  | 'delivery_receipt'
  | 'kitchen_ticket'
  | 'daily_close'
  | 'a4_invoice';

export interface BranchLetterheadConfig {
  branch_id: string;
  display_name: string;
  logo_url: string;
  show_logo: boolean;
  phone: string;
  address: string;
  tax_id: string;
  footer_note: string;
  default_paper_width: PrintPaperWidth;
  default_delivery_fee_piasters?: number;
}

export interface ReceiptTemplateDefinition {
  id: string;
  name_ar: string;
  kind: PrintTemplateKind;
  paper_width: PrintPaperWidth;
  header_title_ar: string;
  return_title_ar: string;
  show_logo: boolean;
  show_prices: boolean;
  show_customer: boolean;
  show_vat: boolean;
  show_cashier: boolean;
  footer_text: string;
  is_builtin: boolean;
  is_default: boolean;
}

export interface PrintConfigData {
  branch_id: string;
  letterhead: BranchLetterheadConfig;
  templates: ReceiptTemplateDefinition[];
}

export interface PrintStationProfileDto {
  enabled: boolean;
  printer_name?: string;
  transport_mode: 'tcp_9100' | 'windows_spooler' | 'browser_preview';
  paper_width: '80mm' | '58mm';
  tcp_host: string;
  tcp_port: number;
  windows_printer_name: string;
  arabic_codepage?: 'cp1256' | 'cp864' | 'utf8';
}

export interface PrintHardwareConfigDto {
  branch_id: string;
  transport_mode: 'tcp_9100' | 'windows_spooler' | 'browser_preview';
  paper_width: '80mm' | '58mm';
  tcp_host: string;
  tcp_port: number;
  windows_printer_name: string;
  arabic_codepage?: 'cp1256' | 'cp864' | 'utf8';
  open_cash_drawer: boolean;
  auto_print_receipt: boolean;
  auto_print_prep_ticket: boolean;
  profiles?: {
    receipt?: PrintStationProfileDto;
    kitchen?: PrintStationProfileDto;
    bar?: PrintStationProfileDto;
  };
}

export interface SecurityAutoLockConfigDto {
  enabled: boolean;
  idle_minutes: number;
  updated_at?: string;
}

export interface BackupScheduleConfigDto {
  enabled: boolean;
  hour: number;
  minute: number;
  catch_up_after_hours: number;
  retain_daily: number;
  retain_weekly: number;
  retain_monthly: number;
  secondary_dir: string | null;
  updated_at?: string;
}

export interface BackupSchedulerStatusDto {
  enabled: boolean;
  is_stale_over_24h: boolean;
  hours_since_last_backup: number | null;
  last_backup_at: string | null;
  last_verified_at: string | null;
  last_backup_id: string | null;
  last_status: 'idle' | 'ok' | 'warning' | 'error';
  secondary_copy_status: 'skipped' | 'copied' | 'warning' | null;
  secondary_warning: string | null;
  last_error: string | null;
}

export interface BranchShiftControlsDto {
  branch_id: string;
  write_off_approval_cap_piasters: number;
  drawer_cash_alert_piasters: number;
  kds_auto_fire_on_pay: boolean;
  updated_at?: string;
}

export interface UserNexPilotPolicyDto {
  user_id: string;
  user_name?: string;
  role_code: string;
  allow_cli_agent: boolean;
  allow_direct_api: boolean;
  access_level: 'read_only' | 'read_and_propose';
  is_owner_default: boolean;
  updated_at: string | null;
  updated_by: string | null;
}

export interface DirectApiMaskedConfigDto {
  configured: boolean;
  provider_label: string;
  base_url: string;
  model: string;
  api_key_masked: string | null;
  updated_at: string | null;
}

export interface PilotUserMemoryDto {
  user_id: string;
  notes: string;
  updated_at: string | null;
}

export interface PrintQueueJobDto {
  id: string;
  order_id: string | null;
  printer_name: string;
  document_type: string;
  status: 'queued' | 'printing' | 'printed' | 'failed';
  attempts: number;
  error: string | null;
  created_at: string;
  printed_at: string | null;
  branch_id?: string | null;
}

export interface CloudSyncStatusDto {
  branch_id?: string | null;
  mode: 'offline_only' | 'supabase_configured' | 'supabase_http' | 'invalid_partial_config';
  configured: boolean;
  supabase_url_host?: string | null;
  host?: string | null;
  key_present?: boolean;
  table_name: string | null;
  outbox_counts?: {
    pending: number;
    synced: number;
    failed: number;
    total: number;
  };
  counts?: {
    pending: number;
    synced: number;
    failed: number;
    total: number;
  };
  last_synced_at: string | null;
  last_error?: string | null;
  checked_at?: string;
}

export interface BootstrapData {
  organization: { id: string; name: string; default_currency: string };
  data_mode: 'demo' | 'fresh';
  active_branch_id: string;
  branches: BranchRecord[];
  all_branches?: BranchRecord[];
  warehouses: WarehouseRecord[];
  all_warehouses?: WarehouseRecord[];
  print_config?: PrintConfigData;
  devices: DeviceRecord[];
  categories: CategoryRecord[];
  stock_matrix: {
    warehouses: Array<{
      warehouse_id: string;
      warehouse_name: string;
      branch_id: string;
      branch_name: string;
    }>;
    items: StockMatrixItem[];
    low_stock_item_count: number;
    in_transit_transfers_count: number;
  };
  item_metadata: Record<string, ItemMetadataRecord>;
  item_swatches: Record<string, string>;
  item_modifiers?: Record<string, ItemModifierGroup[]>;
  open_shift: OpenShiftRecord | null;
  tax_policy?: {
    id: string;
    tax_rate_bps: number;
    service_charge_bps: number;
    price_includes_tax: number;
  };
  tables: DiningTableRecord[];
  users: AuthUser[];
  roles: RoleRecord[];
  suppliers: SupplierSummaryRecord[];
  expense_categories: ExpenseCategoryRecord[];
  accounts: AccountRecord[];
  cost_centers?: CostCenterRecord[];
  fiscal_years?: FiscalYearRecord[];
  plugins: PluginRuntimeStatus[];
  ui_slots: Array<{
    slot_id: string;
    kind?: string;
    route?: string;
    label_ar: string;
    label_en?: string;
    brand_name: string;
    plugin_id?: string;
    order?: number;
  }>;
  active_preset: VerticalPreset;
  transfers: StockTransferRecord[];
  proposals: ProposalRecord[];
  proposal_approver_user_ids?: string[];
  setup_progress: SetupProgress;
  catalog?: CatalogPluginItem[];
  license_status?: LicenseStatusSnapshot;
  hardware_print_config?: PrintHardwareConfigDto;
  print_hardware_config?: PrintHardwareConfigDto;
  cloud_sync_status?: CloudSyncStatusDto;
  sync_status?: CloudSyncStatusDto;
  security_auto_lock?: SecurityAutoLockConfigDto;
  shift_controls?: BranchShiftControlsDto;
}

export interface OrderItemLine {
  id: string;
  item_id: string;
  item_name: string;
  sku: string;
  quantity: number;
  unit_price_piasters: number;
  modifiers_total_piasters?: number;
  line_total_piasters: number;
  notes?: string | null;
  modifiers?: string[];
  sent_to_prep?: number;
  voided_at: string | null;
}

export interface OrderPaymentLine {
  id: string;
  payment_method: string;
  payment_kind: 'sale' | 'tip' | 'refund';
  amount_piasters: number;
  cash_tendered_piasters: number | null;
  change_piasters: number | null;
  reference_number: string | null;
  created_at: string;
}

export interface OrderVoidLine {
  id: string;
  void_type: string;
  restock: number | null;
  amount_piasters: number;
  reason: string;
  journal_entry_id: string | null;
  created_at: string;
}

export interface OrderRecord {
  id: string;
  branch_id: string;
  shift_id: string;
  order_number: string;
  order_type: string;
  status: string;
  table_id?: string | null;
  table_code?: string | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  delivery_address?: string | null;
  delivery_fee_piasters?: number;
  cashier_name: string | null;
  subtotal_piasters: number;
  discount_piasters: number;
  service_charge_piasters: number;
  tax_piasters: number;
  total_piasters: number;
  rounding_piasters: number;
  paid_piasters: number;
  amount_due_piasters: number;
  created_at: string;
  completed_at: string | null;
  items: OrderItemLine[];
  payments: OrderPaymentLine[];
  voids: OrderVoidLine[];
}

export interface ShiftRecord {
  id: string;
  branch_id: string;
  device_id: string;
  cashier_user_id: string;
  cashier_name: string;
  status: 'open' | 'pending_manager_approval' | 'closed';
  opened_at: string;
  closed_at: string | null;
  opening_float_piasters: number;
  counted_cash_piasters: number | null;
  counted_card_piasters: number | null;
  counted_wallet_piasters: number | null;
  counted_instapay_piasters: number | null;
  expected_cash_piasters: number | null;
  expected_card_piasters: number | null;
  expected_wallet_piasters: number | null;
  expected_instapay_piasters: number | null;
  variance_cash_piasters: number | null;
  variance_card_piasters: number | null;
  variance_wallet_piasters: number | null;
  variance_instapay_piasters: number | null;
  discrepancy_resolution: string | null;
  orders_count: number;
  sales_total_piasters: number | null;
}

export interface PurchaseInvoiceLine {
  id: string;
  item_id: string;
  item_name: string;
  sku: string;
  purchase_qty: number;
  quantity_base_units: number;
  unit_cost_milli_piasters: number;
  line_net_piasters: number;
  line_vat_piasters: number;
  line_total_piasters: number;
}

export interface PurchaseInvoiceRecord {
  id: string;
  branch_id: string;
  warehouse_id: string;
  warehouse_name: string;
  supplier_id: string;
  supplier_name: string;
  invoice_number: string;
  invoice_date: string;
  subtotal_piasters: number;
  vat_piasters: number;
  total_piasters: number;
  paid_amount_piasters: number;
  status: 'draft' | 'posted' | 'partially_paid' | 'paid' | 'reversed';
  docstatus?: 0 | 1 | 2;
  amended_from?: string | null;
  cost_center_id?: string | null;
  cancel_reason?: string | null;
  reversal_journal_entry_id?: string | null;
  journal_entry_id: string | null;
  created_at: string;
  lines: PurchaseInvoiceLine[];
}

export interface CustomerDirectoryRecord {
  id: string;
  name: string;
  phone_display: string;
  phone_last4: string;
  address: string | null;
  email: string | null;
  tax_id: string | null;
  created_at: string;
  orders_count: number;
  refunded_orders_count?: number;
  total_spent_piasters: number;
  outstanding_balance_piasters?: number;
  last_order_at: string | null;
  loyalty_points: number;
  is_vip: boolean;
  whatsapp_url: string;
}

export type DocumentContextType = 'order' | 'purchase' | 'transfer' | 'journal_entry' | 'customer';

export interface DocumentContextConnection {
  type: string;
  id: string;
  label_ar: string;
  route: string;
  badge?: string;
  tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info';
}

export interface DocumentContextTimelineItem {
  id: string;
  timestamp: string;
  title_ar: string;
  detail_ar?: string;
  actor_name: string;
  override_by_name?: string;
  kind: string;
}

export interface DocumentContextResponse {
  ok: true;
  doc_type: DocumentContextType;
  doc_id: string;
  connections: DocumentContextConnection[];
  timeline: DocumentContextTimelineItem[];
}

export interface CustomerOrderSummary {
  id: string;
  order_number: string;
  order_type: string;
  status: string;
  total_piasters: number;
  discount_piasters: number;
  tax_piasters: number;
  created_at: string;
  completed_at: string | null;
}

export interface AccountBalanceLine {
  account_id: string;
  code: string;
  name: string;
  account_type: string;
  system_role: string | null;
  total_debit_piasters: number;
  total_credit_piasters: number;
  net_balance_piasters: number;
  debit_balance_piasters: number;
  credit_balance_piasters: number;
}

export interface AccountingOverviewData {
  branch_id: string;
  from_date: string;
  to_date: string;
  year: number;
  month: number;
  balances: {
    accounts: AccountBalanceLine[];
    total_debits_piasters: number;
    total_credits_piasters: number;
    trial_balance_debit_piasters: number;
    trial_balance_credit_piasters: number;
    is_balanced: boolean;
  };
  pnl: {
    total_revenue_piasters: number;
    total_expense_piasters: number;
    cogs_piasters: number;
    net_profit_piasters: number;
    days: Array<{
      entry_date: string;
      revenue_piasters: number;
      expense_piasters: number;
      net_profit_piasters: number;
    }>;
  };
  vat: {
    net_vat_output_piasters: number;
    net_vat_input_piasters: number;
    net_vat_payable_piasters: number;
    taxable_revenue_piasters: number;
    journal_entry_count: number;
  };
  expenses: Array<{
    id: string;
    category_id: string;
    category_name: string;
    amount_piasters: number;
    paid_from_account_role: string;
    notes: string | null;
    journal_entry_id: string | null;
    created_at: string;
    created_by_name: string | null;
    approved_by_name: string | null;
    docstatus?: 0 | 1 | 2;
    amended_from?: string | null;
    reversal_journal_entry_id?: string | null;
    cancel_reason?: string | null;
    cost_center_id?: string | null;
  }>;
  periods: Array<{
    id: string;
    year: number;
    month: number;
    status: 'open' | 'closed';
    closed_at: string | null;
  }>;
  journal_entries: Array<{
    id: string;
    entry_number: string;
    entry_date: string;
    description: string;
    reference_type: string;
    reference_id: string;
    created_at: string;
    lines: Array<{
      id: string;
      account_id: string;
      account_code: string;
      account_name: string;
      debit_piasters: number;
      credit_piasters: number;
      memo: string | null;
    }>;
  }>;
  payment_breakdown: Array<{
    payment_method: string;
    total_piasters: number;
  }>;
  cash_and_custody_accounts?: Array<{
    id: string;
    code: string;
    name: string;
    system_role: string | null;
  }>;
  operational_day_cutoff_time?: string;
}

export interface BackupLogRecord {
  id: string;
  branch_id: string;
  backup_type: string;
  file_path: string;
  key_fingerprint: string;
  sha256_checksum: string;
  encryption_verified: number;
  verified_restore: number;
  created_at: string;
}

export interface OwnerSummaryData {
  branch_id: string;
  summary: {
    completed_orders_count: number;
    total_sales_piasters: number;
    cash_sales_piasters: number;
    card_sales_piasters: number;
    wallet_sales_piasters: number;
    instapay_sales_piasters: number;
    total_tax_piasters: number;
    total_discount_piasters: number;
    expected_cash_total_piasters: number;
    open_shift_expected_cash_piasters?: number;
  };
  parity: { ok: boolean; mismatches: Array<{ field: string; local: number; cloud: number }> };
  stock_parity: { ok: boolean; mismatches: unknown[] };
  outbox_counts: { pending: number; failed: number; synced: number };
}

export interface KdsTicketView {
  ticket_id: string;
  order_id: string;
  order_number: string;
  round_number: number;
  order_type: string;
  table_code: string | null;
  station: 'bar' | 'kitchen';
  status: string;
  items: Array<{
    ticket_item_id: string;
    order_item_id: string;
    item_id?: string;
    item_name?: string;
    quantity?: number;
    notes?: string | null;
    modifiers?: string[];
    status: 'queued' | 'firing' | 'ready' | 'served' | 'voided';
    fired_at: string;
    ready_at: string | null;
  }>;
}

export interface CartItem {
  line_key?: string;
  item_id: string;
  sku: string;
  name: string;
  unit_price_piasters: number;
  default_price_piasters: number;
  avg_cost_milli_piasters: number;
  quantity: number;
  swatch?: string;
  modifier_ids?: string[];
  modifier_names?: string[];
  modifiers_total_piasters?: number;
  notes?: string;
}

export interface CustodyWalletRecord {
  wallet_id: string;
  branch_id: string;
  code: string;
  name: string;
  wallet_kind: 'main_safe' | 'sub_safe' | 'personal_custody';
  account_id: string;
  account_code: string;
  account_name: string;
  holder_name: string | null;
  holder_user_id: string | null;
  allow_negative: boolean;
  is_active: boolean;
  notes: string | null;
  balance_piasters: number;
  total_inflow_piasters: number;
  total_outflow_piasters: number;
  is_negative_owed_to_holder: boolean;
}

export interface CustodyRevenueSourceRecord {
  revenue_source_id: string;
  branch_id: string;
  code: string;
  name: string;
  source_kind: 'tickets' | 'tenant_rent' | 'utility_recovery' | 'sub_activity' | 'other';
  revenue_account_id: string;
  revenue_account_code: string;
  revenue_account_name: string;
  default_sub_category: string | null;
  is_active: boolean;
  notes: string | null;
}

export type CustodyTxType =
  | 'transfer'
  | 'expense'
  | 'fixed_asset'
  | 'supplier_payment'
  | 'employee_advance'
  | 'advance_recovery'
  | 'revenue_collection'
  | 'owner_financing_in'
  | 'owner_financing_out';

export interface CustodyTransactionRecord {
  tx_id: string;
  tx_number: string;
  branch_id: string;
  tx_type: CustodyTxType;
  operational_date: string;
  recorded_at: string;
  wallet_id: string;
  wallet_name: string;
  counterparty_wallet_id: string | null;
  counterparty_wallet_name: string | null;
  target_account_id: string | null;
  target_account_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  revenue_source_id: string | null;
  revenue_source_name: string | null;
  employee_name: string | null;
  category_label: string | null;
  sub_category_label: string | null;
  amount_piasters: number;
  payment_method: string;
  ref_no: string | null;
  description: string;
  cost_center_id: string | null;
  docstatus: 0 | 1 | 2;
  reversal_of_tx_id: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  payment_entry_id: string | null;
  fixed_asset_id: string | null;
  cancel_reason: string | null;
  created_at: string;
}

export interface CustodySummaryData {
  branch_id: string;
  from_date: string;
  to_date: string;
  total_liquidity_piasters: number;
  safes_liquidity_piasters: number;
  custodies_net_piasters: number;
  month_revenue_piasters: number;
  month_opex_piasters: number;
  month_net_operating_profit_piasters: number;
  supplier_payable_piasters: number;
  owner_financing_balance_piasters: number;
  employee_advances_balance_piasters: number;
  fixed_assets_total_piasters: number;
  trial_balance_variance_piasters: number;
  wallets: CustodyWalletRecord[];
  revenue_by_source: Array<{ source_name: string; amount_piasters: number }>;
  operational_day_cutoff_time: string;
}

export interface CustodySettlementReportData {
  wallet: CustodyWalletRecord;
  from_date: string;
  to_date: string;
  opening_balance_piasters: number;
  total_inflow_piasters: number;
  total_outflow_piasters: number;
  direct_gl_adjustments_piasters: number;
  closing_balance_piasters: number;
  gl_account_balance_piasters: number;
  variance_piasters: number;
  system_trial_balance_variance_piasters: number;
  inflow_count: number;
  outflow_count: number;
  inflow_by_source: Array<{ label: string; amount_piasters: number; count: number }>;
  outflow_by_category: Array<{ category: string; amount_piasters: number; count: number }>;
  outflow_by_subcategory: Array<{
    category: string;
    sub_category: string;
    amount_piasters: number;
    count: number;
  }>;
  daily_summary: Array<{
    date: string;
    inflow_piasters: number;
    inflow_count: number;
    outflow_piasters: number;
    outflow_count: number;
    net_piasters: number;
  }>;
  ledger_rows: Array<
    CustodyTransactionRecord & {
      direction: 'in' | 'out';
      signed_amount_piasters: number;
      running_balance_piasters: number;
    }
  >;
}

export interface BackofficeExpenseRecord {
  backoffice_expense_id: string;
  voucher_number: string;
  branch_id: string;
  expense_date: string;
  expense_account_id: string;
  expense_account_code: string;
  expense_account_name: string;
  paid_from_account_id: string;
  paid_from_account_code: string;
  paid_from_account_name: string;
  cost_center_id: string | null;
  amount_piasters: number;
  payment_method: string;
  ref_no: string | null;
  category_label: string | null;
  sub_category_label: string | null;
  notes: string | null;
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  created_at: string;
}

export interface SupplierBillLineRecord {
  id: string;
  line_kind: 'service_expense' | 'fixed_asset';
  target_account_id: string;
  description: string;
  quantity: number;
  unit_price_piasters: number;
  line_vat_piasters: number;
  asset_name?: string;
  line_net_piasters: number;
  line_total_piasters: number;
  account_code: string;
  account_name: string;
}

export interface SupplierBillRecord {
  supplier_bill_id: string;
  bill_number: string;
  branch_id: string;
  supplier_id: string;
  supplier_name: string;
  supplier_invoice_no: string | null;
  bill_date: string;
  due_date: string | null;
  subtotal_piasters: number;
  vat_piasters: number;
  total_piasters: number;
  paid_amount_piasters: number;
  remaining_piasters: number;
  status: 'draft' | 'posted' | 'partially_paid' | 'paid' | 'cancelled';
  docstatus: 0 | 1 | 2;
  amended_from: string | null;
  cost_center_id: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  notes: string | null;
  lines: SupplierBillLineRecord[];
}

export interface FixedAssetRecord {
  fixed_asset_id: string;
  asset_code: string;
  branch_id: string;
  name: string;
  asset_account_id: string;
  asset_account_code: string;
  asset_account_name: string;
  acquisition_date: string;
  acquisition_cost_piasters: number;
  source_type: 'supplier_bill' | 'custody_tx' | 'opening_import' | 'manual';
  source_id: string | null;
  supplier_id: string | null;
  journal_entry_id: string | null;
  status: 'active' | 'disposed' | 'cancelled';
  notes: string | null;
  created_at: string;
}
