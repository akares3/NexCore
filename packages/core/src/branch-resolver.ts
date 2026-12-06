import type { DatabaseSync } from 'node:sqlite';

function asNonEmptyString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

/**
 * Resolves the requested branch ID when active, falling back cleanly to the
 * primary local-server or earliest active branch in `branches`.
 */
export function resolveEffectiveBranchId(db: DatabaseSync, requestedBranchId: string): string {
  const trimmed = requestedBranchId.trim();
  if (trimmed.length > 0) {
    const exists = db
      .prepare('SELECT id FROM branches WHERE id = ? AND is_active = 1')
      .get(trimmed) as { id: string } | undefined;
    if (exists) {
      return exists.id;
    }
  }

  const first = db
    .prepare(
      'SELECT id FROM branches WHERE is_active = 1 ORDER BY is_local_server DESC, created_at ASC LIMIT 1',
    )
    .get() as { id: string } | undefined;

  return first?.id ?? (trimmed.length > 0 ? trimmed : requestedBranchId);
}

/**
 * Verifies that an explicitly supplied branch ID exists in `branches` (or is `'all'` when permitted),
 * throwing `BRANCH_NOT_FOUND` instead of silently falling back or returning empty lists.
 */
export function assertBranchExists(
  db: DatabaseSync,
  branchId: string,
  options?: { allowAll?: boolean },
): string {
  const trimmed = branchId.trim();
  if (!trimmed) {
    throw new Error('BRANCH_NOT_FOUND: معرّف الفرع غير صالح أو فارغ');
  }
  if (options?.allowAll && trimmed === 'all') {
    return 'all';
  }
  const row = db.prepare('SELECT id FROM branches WHERE id = ?').get(trimmed) as
    | { id: string }
    | undefined;
  if (!row) {
    throw new Error(`BRANCH_NOT_FOUND: الفرع غير موجود ('${trimmed}')`);
  }
  return row.id;
}

/**
 * Validates an explicit branch ID with `assertBranchExists` when provided, or falls back to
 * `resolveEffectiveBranchId` when omitted/blank.
 */
export function resolveRequestedOrDefaultBranchId(
  db: DatabaseSync,
  explicitBranchId: string | null | undefined,
  fallbackBranchId: string,
  options?: { allowAll?: boolean },
): string {
  if (typeof explicitBranchId === 'string' && explicitBranchId.trim().length > 0) {
    return assertBranchExists(db, explicitBranchId, options);
  }
  return resolveEffectiveBranchId(db, fallbackBranchId);
}

/**
 * Resolves an active device ID registered for `branchId`, or returns `fallbackDeviceId`.
 */
export function resolveBranchDeviceId(
  db: DatabaseSync,
  branchId: string,
  fallbackDeviceId: string,
): string {
  const dev = db
    .prepare('SELECT id FROM devices WHERE branch_id = ? AND is_active = 1 ORDER BY created_at ASC LIMIT 1')
    .get(branchId) as { id: string } | undefined;
  return dev?.id ?? fallbackDeviceId;
}

/**
 * Looks up the owning `branch_id` for a warehouse, throwing explicitly if missing.
 */
export function resolveBranchForWarehouse(db: DatabaseSync, warehouseId: string): string {
  const wh = db
    .prepare('SELECT branch_id FROM warehouses WHERE id = ?')
    .get(warehouseId) as { branch_id: string } | undefined;
  if (!wh) {
    throw new Error(`Warehouse not found: ${warehouseId}`);
  }
  return wh.branch_id;
}

const WAREHOUSE_KEY_FIELDS = [
  'warehouse_id',
  'from_warehouse_id',
  'to_warehouse_id',
  'opening_warehouse_id',
] as const;

function resolveBranchIdFromPayloadDepth(
  db: DatabaseSync,
  rawInput: unknown,
  explicitBranchId: string | null | undefined,
  depth: number,
): string | null {
  const explicit = asNonEmptyString(explicitBranchId);
  if (explicit) {
    return explicit;
  }

  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    return null;
  }

  const obj = rawInput as Record<string, unknown>;
  const direct = asNonEmptyString(obj['branch_id']);
  if (direct) {
    return direct;
  }

  for (const field of WAREHOUSE_KEY_FIELDS) {
    const warehouseId = asNonEmptyString(obj[field]);
    if (!warehouseId) {
      continue;
    }
    const wh = db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(warehouseId) as
      | { branch_id: string }
      | undefined;
    if (wh?.branch_id) {
      return wh.branch_id;
    }
  }

  const shiftId = asNonEmptyString(obj['shift_id']);
  if (shiftId) {
    const sh = db.prepare('SELECT branch_id FROM shifts WHERE id = ?').get(shiftId) as
      | { branch_id: string }
      | undefined;
    if (sh?.branch_id) {
      return sh.branch_id;
    }
  }

  const orderId = asNonEmptyString(obj['order_id']);
  if (orderId) {
    const ord = db.prepare('SELECT branch_id FROM orders WHERE id = ?').get(orderId) as
      | { branch_id: string }
      | undefined;
    if (ord?.branch_id) {
      return ord.branch_id;
    }
  }

  const ticketId = asNonEmptyString(obj['ticket_id']);
  if (ticketId) {
    const ticket = db
      .prepare(
        'SELECT o.branch_id FROM kds_tickets k JOIN orders o ON o.id = k.order_id WHERE k.id = ?',
      )
      .get(ticketId) as { branch_id: string } | undefined;
    if (ticket?.branch_id) {
      return ticket.branch_id;
    }
  }

  const transferId = asNonEmptyString(obj['transfer_id']);
  if (transferId) {
    const row = db
      .prepare('SELECT branch_id FROM settings WHERE key = ?')
      .get(`stock_transfer:${transferId}`) as { branch_id: string } | undefined;
    if (row?.branch_id && row.branch_id !== 'GLOBAL') {
      return row.branch_id;
    }
  }

  const purchaseInvoiceId = asNonEmptyString(obj['purchase_invoice_id']);
  if (purchaseInvoiceId) {
    const inv = db
      .prepare('SELECT branch_id FROM purchase_invoices WHERE id = ?')
      .get(purchaseInvoiceId) as { branch_id: string } | undefined;
    if (inv?.branch_id) {
      return inv.branch_id;
    }
  }

  const backupId = asNonEmptyString(obj['backup_id']);
  if (backupId) {
    const bkp = db.prepare('SELECT branch_id FROM backups_log WHERE id = ?').get(backupId) as
      | { branch_id: string }
      | undefined;
    if (bkp?.branch_id) {
      return bkp.branch_id;
    }
  }

  const proposalId = asNonEmptyString(obj['proposal_id']);
  if (proposalId) {
    const prop = db
      .prepare('SELECT branch_id FROM settings WHERE key = ?')
      .get(`nexpilot_proposal:${proposalId}`) as { branch_id: string } | undefined;
    if (prop?.branch_id && prop.branch_id !== 'GLOBAL') {
      return prop.branch_id;
    }
  }

  const jobId = asNonEmptyString(obj['job_id']);
  if (jobId) {
    const pj = db
      .prepare(
        `SELECT COALESCE(o.branch_id, o2.branch_id) AS branch_id
         FROM print_jobs pj
         LEFT JOIN orders o ON o.id = pj.order_id
         LEFT JOIN kds_tickets kt ON kt.id = pj.ticket_id
         LEFT JOIN orders o2 ON o2.id = kt.order_id
         WHERE pj.id = ?`,
      )
      .get(jobId) as { branch_id: string | null } | undefined;
    if (pj?.branch_id) {
      return pj.branch_id;
    }
  }

  if (depth < 1) {
    const nested = obj['payload'];
    if (typeof nested === 'object' && nested !== null && !Array.isArray(nested)) {
      return resolveBranchIdFromPayloadDepth(db, nested, null, depth + 1);
    }
  }

  return null;
}

/**
 * Resolves the owning `branch_id` from an action input payload across direct branch keys
 * or linked warehouse, shift, order, ticket, transfer, purchase invoice, backup, and proposal IDs.
 */
export function resolveBranchIdFromPayload(
  db: DatabaseSync,
  rawInput: unknown,
  explicitBranchId?: string | null,
): string | null {
  return resolveBranchIdFromPayloadDepth(db, rawInput, explicitBranchId, 0);
}
