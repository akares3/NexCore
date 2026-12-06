export type SyncOutboxStatus = 'pending' | 'synced' | 'failed';

export type SyncActionName =
  | 'sync.order.upsert'
  | 'sync.payment.append'
  | 'sync.shift.upsert'
  | 'sync.shift_deposit.upsert'
  | 'sync.shift_event.append'
  | 'sync.tip_payout.append'
  | 'sync.courier_settlement.append'
  | 'sync.expense.append'
  | 'sync.journal_entry.append'
  | 'sync.warehouse.upsert'
  | 'sync.item.upsert'
  | 'sync.stock_movement.append';

export interface SyncOutboxRow {
  id: string;
  device_id: string;
  action_name: string;
  payload_json: string;
  idempotency_key: string;
  status: SyncOutboxStatus;
  created_at: string;
  synced_at: string | null;
  error: string | null;
}

export interface OrderSyncPayload {
  id: string;
  branch_id: string;
  shift_id: string;
  order_type: string;
  status: string;
  subtotal_piasters: number;
  discount_piasters: number;
  service_charge_piasters: number;
  delivery_fee_piasters: number;
  tax_piasters: number;
  total_piasters: number;
  rounding_piasters: number;
  tip_piasters: number;
  paid_piasters: number;
  amount_due_piasters: number;
  created_at: string;
  completed_at: string | null;
}

export interface PaymentSyncPayload {
  id: string;
  branch_id: string;
  order_id: string;
  shift_id: string;
  payment_method: string;
  payment_kind: string;
  amount_piasters: number;
  created_at: string;
}

export interface ShiftSyncPayload {
  id: string;
  branch_id: string;
  device_id: string;
  cashier_user_id: string;
  status: string;
  opened_at: string;
  closed_at: string | null;
  opening_float_piasters: number;
  expected_cash_piasters: number | null;
  expected_card_piasters: number | null;
  expected_wallet_piasters: number | null;
  expected_instapay_piasters: number | null;
}

export interface ShiftDepositSyncPayload {
  id: string;
  branch_id: string;
  shift_id: string;
  to_account_role: string;
  amount_piasters: number;
  status: string;
  created_at: string;
}

export interface ShiftEventSyncPayload {
  id: string;
  branch_id: string;
  shift_id: string;
  event_type: string;
  amount_piasters: number;
  created_at: string;
}

export interface TipPayoutSyncPayload {
  id: string;
  branch_id: string;
  shift_id: string;
  paid_from_account_role: string;
  payment_method: string;
  amount_piasters: number;
  created_at: string;
}

export interface CourierSettlementSyncPayload {
  id: string;
  branch_id: string;
  shift_id: string;
  amount_piasters: number;
  settled_at: string;
}

export interface ExpenseSyncPayload {
  id: string;
  branch_id: string;
  shift_id: string;
  category_id: string;
  amount_piasters: number;
  paid_from_account_role: string;
  created_at: string;
}

export interface JournalLineSyncPayload {
  id: string;
  account_id: string;
  system_role: string | null;
  debit_piasters: number;
  credit_piasters: number;
}

export interface JournalEntrySyncPayload {
  id: string;
  branch_id: string;
  entry_date: string;
  reference_type: string;
  reference_id: string;
  created_at: string;
  lines: JournalLineSyncPayload[];
}

export type CloudPushOutcome = 'applied' | 'duplicate_noop';

export interface CloudSyncRecordInput {
  outbox_id: string;
  device_id: string;
  action_name: string;
  idempotency_key: string;
  payload_json: string;
  created_at: string;
}

export interface CloudPushResult {
  idempotency_key: string;
  outcome: CloudPushOutcome;
  remote_record_id: string;
  synced_at: string;
}

export interface StoredCloudSyncRecord extends CloudSyncRecordInput {
  remote_record_id: string;
  stored_seq: number;
  synced_at: string;
}

export interface CloudSyncTransport {
  pushRecord(record: CloudSyncRecordInput): Promise<CloudPushResult>;
}

export interface EnqueueSyncOutboxInput {
  deviceId: string;
  actionName: SyncActionName;
  payload: unknown;
  idempotencyKey: string;
  createdAt?: string;
}

export interface EnqueueSyncOutboxResult {
  id: string;
  idempotency_key: string;
  inserted: boolean;
}

export interface CaptureBranchSyncOptions {
  branchId: string;
  deviceId: string;
  capturedAt?: string;
}

export interface CaptureBranchSyncResult {
  enqueued: number;
  already_present: number;
  total_scanned: number;
}

export interface SyncRunErrorItem {
  outbox_id: string;
  idempotency_key: string;
  error: string;
}

export interface SyncRunReport {
  scanned: number;
  synced: number;
  applied: number;
  duplicate_noops: number;
  failed: number;
  skipped_already_synced: number;
  skipped_offline?: boolean;
  mode?: 'offline_only' | 'supabase_http';
  errors: SyncRunErrorItem[];
}

export interface OutboxStatusCounts {
  pending: number;
  synced: number;
  failed: number;
  total: number;
}

export interface SupabaseHttpTransportConfig {
  baseUrl: string;
  apiKey: string;
  tableName?: string;
  branchId?: string;
  nowIso?: () => string;
  fetchImpl?: (
    input: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    },
  ) => Promise<{
    ok: boolean;
    status: number;
    text: () => Promise<string>;
  }>;
}

export interface OwnerBranchSummary {
  branch_id: string;
  completed_orders_count: number;
  refunded_orders_count: number;
  voided_orders_count: number;
  gross_sales_subtotal_piasters: number;
  discounts_piasters: number;
  service_charge_piasters: number;
  delivery_fee_piasters: number;
  order_vat_piasters: number;
  rounding_piasters: number;
  completed_orders_total_piasters: number;
  tips_piasters: number;
  sales_payments_total_piasters: number;
  tip_payments_total_piasters: number;
  refund_payments_total_piasters: number;
  net_collected_piasters: number;
  expenses_total_piasters: number;
  drawer_expenses_piasters: number;
  shifts_total_count: number;
  closed_shifts_count: number;
  open_shifts_count: number;
  expected_cash_total_piasters: number;
  expected_card_total_piasters: number;
  expected_wallet_total_piasters: number;
  expected_instapay_total_piasters: number;
  open_shift_expected_cash_piasters: number;
  total_sales_piasters: number;
  cash_sales_piasters: number;
  card_sales_piasters: number;
  wallet_sales_piasters: number;
  instapay_sales_piasters: number;
  total_tax_piasters: number;
  total_discount_piasters: number;
  gl_vat_output_net_piasters: number;
  gl_vat_input_net_piasters: number;
  gl_net_vat_payable_piasters: number;
}

export interface OwnerParityMismatch {
  field: string;
  local_value: number;
  cloud_value: number;
  diff: number;
}

export interface OwnerParityReport {
  ok: boolean;
  branch_id: string;
  checked_fields: number;
  mismatches: OwnerParityMismatch[];
}
