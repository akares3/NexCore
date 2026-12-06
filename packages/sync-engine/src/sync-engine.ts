import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CaptureBranchSyncOptions,
  CaptureBranchSyncResult,
  CloudPushResult,
  CloudSyncRecordInput,
  CloudSyncTransport,
  CourierSettlementSyncPayload,
  EnqueueSyncOutboxInput,
  EnqueueSyncOutboxResult,
  ExpenseSyncPayload,
  JournalEntrySyncPayload,
  JournalLineSyncPayload,
  OrderSyncPayload,
  OutboxStatusCounts,
  PaymentSyncPayload,
  ShiftDepositSyncPayload,
  ShiftEventSyncPayload,
  ShiftSyncPayload,
  StoredCloudSyncRecord,
  SupabaseHttpTransportConfig,
  SyncOutboxRow,
  SyncOutboxStatus,
  SyncRunErrorItem,
  SyncRunReport,
  TipPayoutSyncPayload,
} from './types.js';

interface OrderQueryRow {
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

interface PaymentQueryRow {
  id: string;
  branch_id: string;
  order_id: string;
  shift_id: string;
  payment_method: string;
  payment_kind: string;
  amount_piasters: number;
  created_at: string;
}

interface ShiftQueryRow {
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

interface ShiftDepositQueryRow {
  id: string;
  branch_id: string;
  shift_id: string;
  to_account_role: string;
  amount_piasters: number;
  status: string;
  created_at: string;
}

interface ShiftEventQueryRow {
  id: string;
  branch_id: string;
  shift_id: string;
  event_type: string;
  amount_piasters: number;
  created_at: string;
}

interface TipPayoutQueryRow {
  id: string;
  branch_id: string;
  shift_id: string;
  paid_from_account_role: string;
  payment_method: string;
  amount_piasters: number;
  created_at: string;
}

interface CourierSettlementQueryRow {
  id: string;
  branch_id: string;
  shift_id: string;
  amount_piasters: number;
  settled_at: string;
}

interface ExpenseQueryRow {
  id: string;
  branch_id: string;
  shift_id: string;
  category_id: string;
  amount_piasters: number;
  paid_from_account_role: string;
  created_at: string;
}

interface JournalEntryQueryRow {
  id: string;
  branch_id: string;
  entry_date: string;
  reference_type: string;
  reference_id: string;
  created_at: string;
}

interface JournalLineQueryRow {
  id: string;
  account_id: string;
  system_role: string | null;
  debit_piasters: number;
  credit_piasters: number;
}

export interface InMemoryPushLogEntry {
  attempt_number: number;
  idempotency_key: string;
  outbox_id: string;
  action_name: string;
  outcome: 'applied' | 'duplicate_noop' | 'failed';
  error?: string;
}

/**
 * Inserts a record into sync_outbox idempotently using UNIQUE(idempotency_key).
 */
export function enqueueSyncOutboxRecord(
  db: DatabaseSync,
  input: EnqueueSyncOutboxInput,
): EnqueueSyncOutboxResult {
  const newId = `sync_${crypto.randomUUID()}`;
  const createdAt = input.createdAt ?? new Date().toISOString();
  const payloadJson = JSON.stringify(input.payload);

  const info = db
    .prepare(
      `INSERT OR IGNORE INTO sync_outbox (
        id, device_id, action_name, payload_json, idempotency_key, status, created_at
      ) VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    )
    .run(newId, input.deviceId, input.actionName, payloadJson, input.idempotencyKey, createdAt);

  if (Number(info.changes) > 0) {
    return {
      id: newId,
      idempotency_key: input.idempotencyKey,
      inserted: true,
    };
  }

  const existing = db
    .prepare('SELECT id FROM sync_outbox WHERE idempotency_key = ?')
    .get(input.idempotencyKey) as unknown as { id: string } | undefined;

  return {
    id: existing?.id ?? newId,
    idempotency_key: input.idempotencyKey,
    inserted: false,
  };
}

/**
 * Captures committed local branch operations from SQLite into sync_outbox with deterministic idempotency keys.
 * Re-running on unchanged state produces zero duplicate rows.
 */
export function captureBranchOperationsToSyncOutbox(
  db: DatabaseSync,
  options: CaptureBranchSyncOptions,
): CaptureBranchSyncResult {
  const savepointName = `nexcore_sync_cap_${crypto.randomBytes(6).toString('hex')}`;
  const capturedAt = options.capturedAt ?? new Date().toISOString();

  let enqueued = 0;
  let alreadyPresent = 0;
  let totalScanned = 0;

  const track = (input: EnqueueSyncOutboxInput): void => {
    totalScanned += 1;
    const res = enqueueSyncOutboxRecord(db, input);
    if (res.inserted) {
      enqueued += 1;
    } else {
      alreadyPresent += 1;
    }
  };

  db.exec(`SAVEPOINT ${savepointName}`);
  try {
    const shifts = db
      .prepare(
        `SELECT id, branch_id, device_id, cashier_user_id, status, opened_at, closed_at,
                opening_float_piasters, expected_cash_piasters, expected_card_piasters,
                expected_wallet_piasters, expected_instapay_piasters
         FROM shifts
         WHERE branch_id = ?
         ORDER BY opened_at ASC, id ASC`,
      )
      .all(options.branchId) as unknown as ShiftQueryRow[];

    for (const s of shifts) {
      const payload: ShiftSyncPayload = {
        id: s.id,
        branch_id: s.branch_id,
        device_id: s.device_id,
        cashier_user_id: s.cashier_user_id,
        status: s.status,
        opened_at: s.opened_at,
        closed_at: s.closed_at,
        opening_float_piasters: s.opening_float_piasters,
        expected_cash_piasters: s.expected_cash_piasters,
        expected_card_piasters: s.expected_card_piasters,
        expected_wallet_piasters: s.expected_wallet_piasters,
        expected_instapay_piasters: s.expected_instapay_piasters,
      };
      track({
        deviceId: options.deviceId,
        actionName: 'sync.shift.upsert',
        payload,
        idempotencyKey: `sync:shift:${s.id}:${s.status}:${s.closed_at ?? 'open'}:${String(s.expected_cash_piasters)}:${String(s.expected_card_piasters)}:${String(s.expected_wallet_piasters)}:${String(s.expected_instapay_piasters)}`,
        createdAt: s.closed_at ?? s.opened_at ?? capturedAt,
      });
    }

    const orders = db
      .prepare(
        `SELECT id, branch_id, shift_id, order_type, status, subtotal_piasters, discount_piasters,
                service_charge_piasters, delivery_fee_piasters, tax_piasters, total_piasters,
                rounding_piasters, tip_piasters, paid_piasters, amount_due_piasters,
                created_at, completed_at
         FROM orders
         WHERE branch_id = ? AND status NOT IN ('open', 'on_hold')
         ORDER BY created_at ASC, id ASC`,
      )
      .all(options.branchId) as unknown as OrderQueryRow[];

    for (const o of orders) {
      const payload: OrderSyncPayload = {
        id: o.id,
        branch_id: o.branch_id,
        shift_id: o.shift_id,
        order_type: o.order_type,
        status: o.status,
        subtotal_piasters: o.subtotal_piasters,
        discount_piasters: o.discount_piasters,
        service_charge_piasters: o.service_charge_piasters,
        delivery_fee_piasters: o.delivery_fee_piasters,
        tax_piasters: o.tax_piasters,
        total_piasters: o.total_piasters,
        rounding_piasters: o.rounding_piasters,
        tip_piasters: o.tip_piasters,
        paid_piasters: o.paid_piasters,
        amount_due_piasters: o.amount_due_piasters,
        created_at: o.created_at,
        completed_at: o.completed_at,
      };
      track({
        deviceId: options.deviceId,
        actionName: 'sync.order.upsert',
        payload,
        idempotencyKey: `sync:order:${o.id}:${o.status}:${o.total_piasters}:${o.paid_piasters}:${o.tax_piasters}:${o.tip_piasters}`,
        createdAt: o.completed_at ?? o.created_at ?? capturedAt,
      });
    }

    const payments = db
      .prepare(
        `SELECT p.id, o.branch_id, p.order_id, p.shift_id, p.payment_method,
                p.payment_kind, p.amount_piasters, p.created_at
         FROM order_payments p
         JOIN orders o ON o.id = p.order_id
         WHERE o.branch_id = ?
         ORDER BY p.created_at ASC, p.id ASC`,
      )
      .all(options.branchId) as unknown as PaymentQueryRow[];

    for (const p of payments) {
      const payload: PaymentSyncPayload = {
        id: p.id,
        branch_id: p.branch_id,
        order_id: p.order_id,
        shift_id: p.shift_id,
        payment_method: p.payment_method,
        payment_kind: p.payment_kind,
        amount_piasters: p.amount_piasters,
        created_at: p.created_at,
      };
      track({
        deviceId: options.deviceId,
        actionName: 'sync.payment.append',
        payload,
        idempotencyKey: `sync:payment:${p.id}`,
        createdAt: p.created_at ?? capturedAt,
      });
    }

    const deposits = db
      .prepare(
        `SELECT sd.id, s.branch_id, sd.shift_id, sd.to_account_role,
                sd.amount_piasters, sd.status, sd.created_at
         FROM shift_deposits sd
         JOIN shifts s ON s.id = sd.shift_id
         WHERE s.branch_id = ?
         ORDER BY sd.created_at ASC, sd.id ASC`,
      )
      .all(options.branchId) as unknown as ShiftDepositQueryRow[];

    for (const sd of deposits) {
      const payload: ShiftDepositSyncPayload = {
        id: sd.id,
        branch_id: sd.branch_id,
        shift_id: sd.shift_id,
        to_account_role: sd.to_account_role,
        amount_piasters: sd.amount_piasters,
        status: sd.status,
        created_at: sd.created_at,
      };
      track({
        deviceId: options.deviceId,
        actionName: 'sync.shift_deposit.upsert',
        payload,
        idempotencyKey: `sync:shift_deposit:${sd.id}:${sd.status}`,
        createdAt: sd.created_at ?? capturedAt,
      });
    }

    const events = db
      .prepare(
        `SELECT se.id, s.branch_id, se.shift_id, se.event_type, se.amount_piasters, se.created_at
         FROM shift_events se
         JOIN shifts s ON s.id = se.shift_id
         WHERE s.branch_id = ?
         ORDER BY se.created_at ASC, se.id ASC`,
      )
      .all(options.branchId) as unknown as ShiftEventQueryRow[];

    for (const se of events) {
      const payload: ShiftEventSyncPayload = {
        id: se.id,
        branch_id: se.branch_id,
        shift_id: se.shift_id,
        event_type: se.event_type,
        amount_piasters: se.amount_piasters,
        created_at: se.created_at,
      };
      track({
        deviceId: options.deviceId,
        actionName: 'sync.shift_event.append',
        payload,
        idempotencyKey: `sync:shift_event:${se.id}`,
        createdAt: se.created_at ?? capturedAt,
      });
    }

    const tipPayouts = db
      .prepare(
        `SELECT tp.id, s.branch_id, tp.shift_id, tp.paid_from_account_role,
                tp.payment_method, tp.amount_piasters, tp.created_at
         FROM tip_payouts tp
         JOIN shifts s ON s.id = tp.shift_id
         WHERE s.branch_id = ?
         ORDER BY tp.created_at ASC, tp.id ASC`,
      )
      .all(options.branchId) as unknown as TipPayoutQueryRow[];

    for (const tp of tipPayouts) {
      const payload: TipPayoutSyncPayload = {
        id: tp.id,
        branch_id: tp.branch_id,
        shift_id: tp.shift_id,
        paid_from_account_role: tp.paid_from_account_role,
        payment_method: tp.payment_method,
        amount_piasters: tp.amount_piasters,
        created_at: tp.created_at,
      };
      track({
        deviceId: options.deviceId,
        actionName: 'sync.tip_payout.append',
        payload,
        idempotencyKey: `sync:tip_payout:${tp.id}`,
        createdAt: tp.created_at ?? capturedAt,
      });
    }

    const settlements = db
      .prepare(
        `SELECT cs.id, s.branch_id, cs.shift_id, cs.amount_piasters, cs.settled_at
         FROM courier_settlements cs
         JOIN shifts s ON s.id = cs.shift_id
         WHERE s.branch_id = ?
         ORDER BY cs.settled_at ASC, cs.id ASC`,
      )
      .all(options.branchId) as unknown as CourierSettlementQueryRow[];

    for (const cs of settlements) {
      const payload: CourierSettlementSyncPayload = {
        id: cs.id,
        branch_id: cs.branch_id,
        shift_id: cs.shift_id,
        amount_piasters: cs.amount_piasters,
        settled_at: cs.settled_at,
      };
      track({
        deviceId: options.deviceId,
        actionName: 'sync.courier_settlement.append',
        payload,
        idempotencyKey: `sync:courier_settlement:${cs.id}`,
        createdAt: cs.settled_at ?? capturedAt,
      });
    }

    const expenses = db
      .prepare(
        `SELECT id, branch_id, shift_id, category_id, amount_piasters,
                paid_from_account_role, created_at
         FROM expenses
         WHERE branch_id = ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(options.branchId) as unknown as ExpenseQueryRow[];

    for (const exp of expenses) {
      const payload: ExpenseSyncPayload = {
        id: exp.id,
        branch_id: exp.branch_id,
        shift_id: exp.shift_id,
        category_id: exp.category_id,
        amount_piasters: exp.amount_piasters,
        paid_from_account_role: exp.paid_from_account_role,
        created_at: exp.created_at,
      };
      track({
        deviceId: options.deviceId,
        actionName: 'sync.expense.append',
        payload,
        idempotencyKey: `sync:expense:${exp.id}`,
        createdAt: exp.created_at ?? capturedAt,
      });
    }

    const journalEntries = db
      .prepare(
        `SELECT id, branch_id, entry_date, reference_type, reference_id, created_at
         FROM journal_entries
         WHERE branch_id = ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(options.branchId) as unknown as JournalEntryQueryRow[];

    const selectLinesStmt = db.prepare(
      `SELECT jl.id, jl.account_id, a.system_role, jl.debit_piasters, jl.credit_piasters
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.journal_entry_id = ?
       ORDER BY jl.id ASC`,
    );

    for (const je of journalEntries) {
      const rawLines = selectLinesStmt.all(je.id) as unknown as JournalLineQueryRow[];
      const lines: JournalLineSyncPayload[] = rawLines.map((ln) => ({
        id: ln.id,
        account_id: ln.account_id,
        system_role: ln.system_role,
        debit_piasters: ln.debit_piasters,
        credit_piasters: ln.credit_piasters,
      }));
      const payload: JournalEntrySyncPayload = {
        id: je.id,
        branch_id: je.branch_id,
        entry_date: je.entry_date,
        reference_type: je.reference_type,
        reference_id: je.reference_id,
        created_at: je.created_at,
        lines,
      };
      track({
        deviceId: options.deviceId,
        actionName: 'sync.journal_entry.append',
        payload,
        idempotencyKey: `sync:journal_entry:${je.id}`,
        createdAt: je.created_at ?? capturedAt,
      });
    }

    db.exec(`RELEASE SAVEPOINT ${savepointName}`);
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
    db.exec(`RELEASE SAVEPOINT ${savepointName}`);
    throw err;
  }

  return {
    enqueued,
    already_present: alreadyPresent,
    total_scanned: totalScanned,
  };
}

/**
 * Offline deterministic CloudSyncTransport mirroring PostgreSQL/Supabase UNIQUE(idempotency_key) semantics.
 * Re-sending an existing idempotency_key returns 'duplicate_noop' with zero duplicate storage rows.
 */
export class InMemoryCloudSyncTransport implements CloudSyncTransport {
  private readonly recordsByIdempotencyKey = new Map<string, StoredCloudSyncRecord>();
  private readonly failOnceErrors = new Map<string, string>();
  private readonly failAlwaysErrors = new Map<string, string>();
  private readonly dropAckOnceKeys = new Set<string>();
  private offline = false;
  private seqCounter = 0;
  private readonly nowIso: () => string;

  public totalPushCalls = 0;
  public appliedCount = 0;
  public duplicateNoopCount = 0;
  public failedCallCount = 0;
  public readonly pushLog: InMemoryPushLogEntry[] = [];

  public constructor(nowIso: () => string = () => new Date().toISOString()) {
    this.nowIso = nowIso;
  }

  public setOffline(isOffline: boolean): void {
    this.offline = isOffline;
  }

  public isOffline(): boolean {
    return this.offline;
  }

  public failOnceForKey(idempotencyKey: string, errorMessage = 'TRANSIENT_CLOUD_ERROR'): void {
    this.failOnceErrors.set(idempotencyKey, errorMessage);
  }

  public failAlwaysForKey(idempotencyKey: string, errorMessage = 'PERMANENT_CLOUD_REJECTION'): void {
    this.failAlwaysErrors.set(idempotencyKey, errorMessage);
  }

  public clearAlwaysFailForKey(idempotencyKey: string): void {
    this.failAlwaysErrors.delete(idempotencyKey);
  }

  public dropAckAfterPersistOnce(idempotencyKey: string): void {
    this.dropAckOnceKeys.add(idempotencyKey);
  }

  public getRecordCount(): number {
    return this.recordsByIdempotencyKey.size;
  }

  public hasIdempotencyKey(idempotencyKey: string): boolean {
    return this.recordsByIdempotencyKey.has(idempotencyKey);
  }

  public getRecords(): readonly StoredCloudSyncRecord[] {
    return Array.from(this.recordsByIdempotencyKey.values()).sort(
      (a, b) => a.stored_seq - b.stored_seq,
    );
  }

  public pushRecord(record: CloudSyncRecordInput): Promise<CloudPushResult> {
    this.totalPushCalls += 1;
    const attemptNumber = this.totalPushCalls;

    const rejectFailure = (errorMessage: string): Promise<CloudPushResult> => {
      this.failedCallCount += 1;
      this.pushLog.push({
        attempt_number: attemptNumber,
        idempotency_key: record.idempotency_key,
        outbox_id: record.outbox_id,
        action_name: record.action_name,
        outcome: 'failed',
        error: errorMessage,
      });
      return Promise.reject(new Error(errorMessage));
    };

    const alwaysError = this.failAlwaysErrors.get(record.idempotency_key);
    if (alwaysError !== undefined) {
      return rejectFailure(alwaysError);
    }

    if (this.offline) {
      return rejectFailure('CLOUD_TRANSPORT_OFFLINE: network unavailable');
    }

    const onceError = this.failOnceErrors.get(record.idempotency_key);
    if (onceError !== undefined) {
      this.failOnceErrors.delete(record.idempotency_key);
      return rejectFailure(onceError);
    }

    const existing = this.recordsByIdempotencyKey.get(record.idempotency_key);
    if (existing !== undefined) {
      if (this.dropAckOnceKeys.delete(record.idempotency_key)) {
        return rejectFailure('CLOUD_TRANSPORT_ACK_LOST: connection interrupted after cloud commit');
      }

      this.duplicateNoopCount += 1;
      this.pushLog.push({
        attempt_number: attemptNumber,
        idempotency_key: record.idempotency_key,
        outbox_id: record.outbox_id,
        action_name: record.action_name,
        outcome: 'duplicate_noop',
      });
      return Promise.resolve({
        idempotency_key: existing.idempotency_key,
        outcome: 'duplicate_noop',
        remote_record_id: existing.remote_record_id,
        synced_at: existing.synced_at,
      });
    }

    this.seqCounter += 1;
    const syncedAt = this.nowIso();
    const stored: StoredCloudSyncRecord = {
      ...record,
      remote_record_id: `cloud_${crypto.randomUUID()}`,
      stored_seq: this.seqCounter,
      synced_at: syncedAt,
    };
    this.recordsByIdempotencyKey.set(record.idempotency_key, stored);

    if (this.dropAckOnceKeys.delete(record.idempotency_key)) {
      // Simulate server commit succeeded, but network died before HTTP 201 returned to POS branch
      return rejectFailure('CLOUD_TRANSPORT_ACK_LOST: connection interrupted after cloud commit');
    }

    this.appliedCount += 1;
    this.pushLog.push({
      attempt_number: attemptNumber,
      idempotency_key: record.idempotency_key,
      outbox_id: record.outbox_id,
      action_name: record.action_name,
      outcome: 'applied',
    });

    return Promise.resolve({
      idempotency_key: stored.idempotency_key,
      outcome: 'applied',
      remote_record_id: stored.remote_record_id,
      synced_at: stored.synced_at,
    });
  }
}

/**
 * Safe fail-closed transport used when Supabase cloud sync is not configured.
 * Leaves `sync_outbox` rows untouched as `'pending'` until cloud credentials are provided.
 */
export class OfflineOnlyCloudSyncTransport implements CloudSyncTransport {
  public readonly isOfflineOnly = true;
  public readonly mode = 'offline_only' as const;

  public pushRecord(_record: CloudSyncRecordInput): Promise<CloudPushResult> {
    return Promise.reject(
      new Error('CLOUD_SYNC_OFFLINE_ONLY: Supabase cloud credentials are not configured'),
    );
  }
}

/**
 * Production PostgREST / Supabase HTTP adapter implementing ON CONFLICT (idempotency_key) DO NOTHING.
 * Never invoked in offline unit/gate tests unless configured with an explicit non-network callback.
 */
export class SupabaseHttpCloudSyncTransport implements CloudSyncTransport {
  private readonly endpointUrl: string;
  private readonly apiKey: string;
  private readonly branchId?: string;
  private readonly nowIso: () => string;
  private readonly fetchImpl: NonNullable<SupabaseHttpTransportConfig['fetchImpl']>;

  public constructor(config: SupabaseHttpTransportConfig) {
    const trimmedBase = config.baseUrl.replace(/\/+$/, '');
    const tableName = config.tableName ?? 'sync_events';
    const branchQuery = config.branchId
      ? `&branch_id=eq.${encodeURIComponent(config.branchId)}`
      : '';
    this.endpointUrl = `${trimmedBase}/rest/v1/${encodeURIComponent(tableName)}?on_conflict=idempotency_key${branchQuery}`;
    this.apiKey = config.apiKey;
    this.branchId = config.branchId;
    this.nowIso = config.nowIso ?? (() => new Date().toISOString());
    this.fetchImpl =
      config.fetchImpl ??
      ((input, init) =>
        globalThis.fetch(input, init).then((res) => ({
          ok: res.ok,
          status: res.status,
          text: () => res.text(),
        })));
  }

  public async pushRecord(record: CloudSyncRecordInput): Promise<CloudPushResult> {
    const syncedAt = this.nowIso();
    let payloadBranchId: string | undefined = this.branchId;
    if (!payloadBranchId) {
      try {
        const parsed = JSON.parse(record.payload_json) as { branch_id?: unknown };
        if (typeof parsed.branch_id === 'string' && parsed.branch_id.trim().length > 0) {
          payloadBranchId = parsed.branch_id.trim();
        }
      } catch {
        // leave undefined when payload is not JSON object
      }
    }
    const headers: Record<string, string> = {
      apikey: this.apiKey,
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=ignore-duplicates,return=representation',
    };
    if (payloadBranchId) {
      headers['x-nexcore-branch'] = payloadBranchId;
    }
    const response = await this.fetchImpl(this.endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        idempotency_key: record.idempotency_key,
        outbox_id: record.outbox_id,
        device_id: record.device_id,
        ...(payloadBranchId ? { branch_id: payloadBranchId } : {}),
        action_name: record.action_name,
        payload_json: record.payload_json,
        created_at: record.created_at,
        synced_at: syncedAt,
      }),
    });

    const bodyText = await response.text();
    if (!response.ok) {
      throw new Error(
        `SUPABASE_SYNC_HTTP_${response.status}: ${bodyText || 'unexpected transport failure'}`,
      );
    }

    let remoteRecordId = `supabase_${record.outbox_id}`;
    let outcome: CloudPushResult['outcome'] = 'applied';

    if (bodyText.trim().length > 0) {
      const parsed: unknown = JSON.parse(bodyText);
      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          outcome = 'duplicate_noop';
        } else {
          const first = parsed[0] as { id?: unknown; synced_at?: unknown } | undefined;
          if (first && typeof first.id === 'string' && first.id.length > 0) {
            remoteRecordId = first.id;
          }
        }
      }
    }

    return {
      idempotency_key: record.idempotency_key,
      outcome,
      remote_record_id: remoteRecordId,
      synced_at: syncedAt,
    };
  }
}

export interface CloudSyncEngineOptions {
  db: DatabaseSync;
  transport: CloudSyncTransport;
  batchSize?: number;
  nowIso?: () => string;
}

/**
 * Pulls pending/failed rows from local SQLite sync_outbox in chronological order, pushes them through
 * CloudSyncTransport, and marks rows 'synced' or 'failed' without ever deleting or re-uploading synced rows.
 */
export class CloudSyncEngine {
  private readonly db: DatabaseSync;
  private readonly transport: CloudSyncTransport;
  private readonly batchSize: number;
  private readonly nowIso: () => string;
  private timer: ReturnType<typeof setInterval> | null = null;
  private activeRun: Promise<SyncRunReport> | null = null;

  public constructor(options: CloudSyncEngineOptions) {
    this.db = options.db;
    this.transport = options.transport;
    this.batchSize = Math.max(1, options.batchSize ?? 100);
    this.nowIso = options.nowIso ?? (() => new Date().toISOString());
  }

  public getOutboxCounts(): OutboxStatusCounts {
    const rows = this.db
      .prepare('SELECT status, COUNT(*) AS cnt FROM sync_outbox GROUP BY status')
      .all() as unknown as Array<{ status: SyncOutboxStatus; cnt: number }>;

    let pending = 0;
    let synced = 0;
    let failed = 0;

    for (const row of rows) {
      const count = Number(row.cnt);
      if (row.status === 'pending') pending = count;
      else if (row.status === 'synced') synced = count;
      else if (row.status === 'failed') failed = count;
    }

    return {
      pending,
      synced,
      failed,
      total: pending + synced + failed,
    };
  }

  public listOutboxRows(status?: SyncOutboxStatus): SyncOutboxRow[] {
    if (status !== undefined) {
      return this.db
        .prepare(
          `SELECT id, device_id, action_name, payload_json, idempotency_key,
                  status, created_at, synced_at, error
           FROM sync_outbox
           WHERE status = ?
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(status) as unknown as SyncOutboxRow[];
    }

    return this.db
      .prepare(
        `SELECT id, device_id, action_name, payload_json, idempotency_key,
                status, created_at, synced_at, error
         FROM sync_outbox
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as unknown as SyncOutboxRow[];
  }

  public syncOnce(): Promise<SyncRunReport> {
    if (this.activeRun !== null) {
      return this.activeRun;
    }
    const run = this.executeSyncOnce().finally(() => {
      this.activeRun = null;
    });
    this.activeRun = run;
    return run;
  }

  private async executeSyncOnce(): Promise<SyncRunReport> {
    const syncedCountRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status = 'synced'")
      .get() as unknown as { cnt: number } | undefined;
    const skippedAlreadySynced = Number(syncedCountRow?.cnt ?? 0);

    const rows = this.db
      .prepare(
        `SELECT id, device_id, action_name, payload_json, idempotency_key,
                status, created_at, synced_at, error
         FROM sync_outbox
         WHERE status IN ('pending', 'failed')
         ORDER BY created_at ASC, rowid ASC
         LIMIT ?`,
      )
      .all(this.batchSize) as unknown as SyncOutboxRow[];

    const transportMeta = this.transport as { isOfflineOnly?: boolean };
    if (transportMeta.isOfflineOnly === true) {
      return {
        scanned: rows.length,
        synced: 0,
        applied: 0,
        duplicate_noops: 0,
        failed: 0,
        skipped_already_synced: skippedAlreadySynced,
        skipped_offline: true,
        mode: 'offline_only',
        errors: [],
      };
    }

    const markSyncedStmt = this.db.prepare(
      `UPDATE sync_outbox
       SET status = 'synced', synced_at = ?, error = NULL
       WHERE id = ?`,
    );
    const markFailedStmt = this.db.prepare(
      `UPDATE sync_outbox
       SET status = 'failed', error = ?
       WHERE id = ?`,
    );

    let synced = 0;
    let applied = 0;
    let duplicateNoops = 0;
    let failed = 0;
    const errors: SyncRunErrorItem[] = [];

    for (const row of rows) {
      try {
        const pushResult = await this.transport.pushRecord({
          outbox_id: row.id,
          device_id: row.device_id,
          action_name: row.action_name,
          idempotency_key: row.idempotency_key,
          payload_json: row.payload_json,
          created_at: row.created_at,
        });

        markSyncedStmt.run(pushResult.synced_at || this.nowIso(), row.id);
        synced += 1;
        if (pushResult.outcome === 'duplicate_noop') {
          duplicateNoops += 1;
        } else {
          applied += 1;
        }
      } catch (err) {
        const errorMessage =
          err instanceof Error && err.message.trim().length > 0
            ? err.message
            : 'UNKNOWN_CLOUD_SYNC_ERROR';
        markFailedStmt.run(errorMessage, row.id);
        failed += 1;
        errors.push({
          outbox_id: row.id,
          idempotency_key: row.idempotency_key,
          error: errorMessage,
        });
      }
    }

    return {
      scanned: rows.length,
      synced,
      applied,
      duplicate_noops: duplicateNoops,
      failed,
      skipped_already_synced: skippedAlreadySynced,
      errors,
    };
  }

  public start(intervalMs = 5000): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => {
      void this.syncOnce();
    }, Math.max(50, intervalMs));
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
