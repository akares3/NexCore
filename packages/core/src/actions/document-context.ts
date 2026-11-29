import type { DatabaseSync } from 'node:sqlite';
import { assertActionPluginEntitlement, defineAction } from '../define-action.js';

export type DocumentContextType = 'order' | 'purchase' | 'transfer' | 'journal_entry' | 'customer';
export type DocumentContextTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface DocumentConnection {
  type: string;
  id: string;
  label_ar: string;
  route: string;
  badge?: string;
  tone?: DocumentContextTone;
}

export interface DocumentTimelineItem {
  id: string;
  timestamp: string;
  title_ar: string;
  detail_ar?: string;
  actor_name: string;
  override_by_name?: string;
  kind: string;
}

export interface DocumentContextInput {
  doc_type: string;
  doc_id: string;
  branch_id?: string;
}

export interface DocumentContextOutput {
  ok: true;
  doc_type: DocumentContextType;
  doc_id: string;
  connections: DocumentConnection[];
  timeline: DocumentTimelineItem[];
}

interface RawAuditLogRow {
  id: string;
  timestamp: string;
  actor_type: string;
  action_name: string;
  entity_type: string;
  entity_id: string;
  reason: string | null;
  actor_name: string;
  override_by_name: string | null;
}

interface StoredTransferMeta {
  from_warehouse_id: string;
  to_warehouse_id: string;
  from_branch_id?: string;
  to_branch_id?: string;
  status: string;
  notes?: string | null;
  receive_notes?: string | null;
  dispatched_by?: string | null;
  received_by?: string | null;
  dispatched_at: string;
  received_at?: string | null;
  shortage_journal_entry_id?: string | null;
}

const ACCOUNTING_VIEW_ROLES: ReadonlySet<string> = new Set(['owner', 'manager', 'accountant']);

const AUDIT_ACTION_LABELS_AR: Record<string, string> = {
  'pos.order.create': 'إنشاء طلب جديد',
  'pos.order.addItems': 'إضافة أصناف للطلب',
  'pos.order.payAndComplete': 'تحصيل وسداد الطلب',
  'pos.order.applyDiscount': 'تطبيق خصم على الطلب',
  'pos.order.overrideItemPrice': 'تعديل سعر صنف',
  'pos.order.voidItem': 'إلغاء صنف من الطلب',
  'pos.order.voidOrder': 'إلغاء الطلب بالكامل',
  'pos.order.refund': 'مرتجع فاتورة مبيعات',
  'inventory.purchase.recordWithGl': 'تسجيل فاتورة شراء وترحيل القيد',
  'inventory.purchase.settleWithGl': 'سداد دفعة لمورد',
  'inventory.transfer.dispatch': 'صرف تحويل مخزني',
  'inventory.transfer.confirmReceive': 'استلام تحويل مخزني',
  'accounting.journal.postManual': 'ترحيل قيد يومية يدوي',
  'crm.customer.upsert': 'تحديث / إضافة بيانات العميل',
};

function sanitizeAuditReason(reason: string | null): string | undefined {
  if (!reason) return undefined;
  const trimmed = reason.trim();
  if (!trimmed) return undefined;
  if (/phone_search_hmac|pin_code_hash|national_id_encrypted/i.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function buildAuditTimelineItems(
  rows: readonly RawAuditLogRow[],
  canViewAccounting: boolean,
): DocumentTimelineItem[] {
  const items: DocumentTimelineItem[] = [];
  for (const row of rows) {
    if (
      !canViewAccounting &&
      (row.entity_type === 'journal_entry' || row.action_name.startsWith('accounting.'))
    ) {
      continue;
    }
    const detail = sanitizeAuditReason(row.reason);
    items.push({
      id: `audit_${row.id}`,
      timestamp: row.timestamp,
      title_ar: AUDIT_ACTION_LABELS_AR[row.action_name] ?? `إجراء نظام: ${row.action_name}`,
      ...(detail ? { detail_ar: detail } : {}),
      actor_name: row.actor_name,
      ...(row.override_by_name ? { override_by_name: row.override_by_name } : {}),
      kind: 'audit',
    });
  }
  return items;
}

function queryAuditLogsForEntities(
  db: DatabaseSync,
  pairs: ReadonlyArray<{ entityTypes: readonly string[]; entityIds: readonly string[] }>,
  limit = 50,
): RawAuditLogRow[] {
  const clauses: string[] = [];
  const params: string[] = [];
  for (const pair of pairs) {
    if (pair.entityTypes.length === 0 || pair.entityIds.length === 0) continue;
    const typePlaceholders = pair.entityTypes.map(() => '?').join(', ');
    const idPlaceholders = pair.entityIds.map(() => '?').join(', ');
    clauses.push(`(a.entity_type IN (${typePlaceholders}) AND a.entity_id IN (${idPlaceholders}))`);
    params.push(...pair.entityTypes, ...pair.entityIds);
  }
  if (clauses.length === 0) {
    return [];
  }
  return db
    .prepare(
      `SELECT a.id, a.timestamp, a.actor_type, a.action_name, a.entity_type, a.entity_id,
              a.reason,
              COALESCE(u.name, CASE a.actor_type WHEN 'ai_agent' THEN 'NexPilot AI' ELSE 'النظام' END) AS actor_name,
              ov.name AS override_by_name
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       LEFT JOIN users ov ON ov.id = a.override_by_user_id
       WHERE ${clauses.join(' OR ')}
       ORDER BY a.timestamp DESC, a.rowid DESC
       LIMIT ?`,
    )
    .all(...params, limit) as unknown as RawAuditLogRow[];
}

function resolveUserNamesByIds(db: DatabaseSync, ids: readonly string[]): Map<string, string> {
  const uniqueIds = Array.from(new Set(ids.filter((id) => id.trim().length > 0)));
  const result = new Map<string, string>();
  if (uniqueIds.length === 0) return result;
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT id, name FROM users WHERE id IN (${placeholders})`)
    .all(...uniqueIds) as unknown as Array<{ id: string; name: string }>;
  for (const row of rows) {
    result.set(row.id, row.name);
  }
  return result;
}

function finalizeDocumentContext(
  docType: DocumentContextType,
  docId: string,
  connections: DocumentConnection[],
  timeline: DocumentTimelineItem[],
): DocumentContextOutput {
  const seenConn = new Set<string>();
  const dedupedConnections: DocumentConnection[] = [];
  for (const conn of connections) {
    const key = `${conn.type}:${conn.id}`;
    if (!seenConn.has(key)) {
      seenConn.add(key);
      dedupedConnections.push(conn);
    }
  }

  const sortedTimeline = [...timeline]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 50);

  return {
    ok: true,
    doc_type: docType,
    doc_id: docId,
    connections: dedupedConnections,
    timeline: sortedTimeline,
  };
}

function resolveActorRoleAndBranch(
  db: DatabaseSync,
  actorType: 'user' | 'ai_agent' | 'system',
  actorId: string | null,
): { roleCode: string; branchId: string | null } {
  if (actorType !== 'user' || !actorId) {
    return { roleCode: actorType === 'system' ? 'owner' : 'ai_agent', branchId: null };
  }
  const row = db
    .prepare(
      `SELECT u.branch_id, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(actorId) as { branch_id: string | null; role_code: string } | undefined;
  return {
    roleCode: row?.role_code ?? 'cashier',
    branchId: row?.branch_id ?? null,
  };
}

function assertDocBranchAccess(
  actorRole: string,
  actorBranchId: string | null,
  allowedBranches: readonly string[],
): void {
  if (actorRole === 'owner' || !actorBranchId) {
    return;
  }
  if (!allowedBranches.includes(actorBranchId)) {
    throw new Error(`CROSS_BRANCH: access denied for branch '${actorBranchId}'`);
  }
}

function enforceDocPlugin(
  db: DatabaseSync,
  actionName: string,
  module: string,
  branchId: string,
): void {
  assertActionPluginEntitlement({
    db,
    actionName,
    module,
    rawInput: { branch_id: branchId },
    branchId,
    mode: 'strict',
  });
}

export const coreDocumentContextAction = defineAction<DocumentContextInput, DocumentContextOutput>({
  name: 'core.document.context',
  module: 'core',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['accounting.reports.read', 'inventory.stock.read'],
  description:
    'Returns linked document graph connections and audit/lifecycle timeline with strict RBAC, branch, and plugin checks.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'document_context',
  validate(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('core.document.context input must be an object');
    }
    const obj = raw as Record<string, unknown>;
    const docType = typeof obj['doc_type'] === 'string' ? obj['doc_type'].trim() : '';
    const docId = typeof obj['doc_id'] === 'string' ? obj['doc_id'].trim() : '';
    const branchId =
      typeof obj['branch_id'] === 'string' && obj['branch_id'].trim().length > 0
        ? obj['branch_id'].trim()
        : undefined;
    if (
      docType !== 'order' &&
      docType !== 'purchase' &&
      docType !== 'transfer' &&
      docType !== 'journal_entry' &&
      docType !== 'customer'
    ) {
      throw new Error('INVALID_DOC_TYPE');
    }
    if (!docId) {
      throw new Error('DOCUMENT_NOT_FOUND');
    }
    return {
      doc_type: docType,
      doc_id: docId,
      branch_id: branchId,
    };
  },
  getEntityId: (input) => `${input.doc_type}:${input.doc_id}`,
  handler(ctx, input) {
    const db = ctx.db;
    const docType = input.doc_type as DocumentContextType;
    const docId = input.doc_id;
    const { roleCode, branchId: actorBranchId } = resolveActorRoleAndBranch(
      db,
      ctx.actorType,
      ctx.actorId,
    );

    if (
      (docType === 'purchase' || docType === 'journal_entry') &&
      ctx.actorType === 'user' &&
      !ACCOUNTING_VIEW_ROLES.has(roleCode)
    ) {
      throw new Error('RBAC_DENIED: FORBIDDEN — ليس لديك صلاحية عرض هذا المستند');
    }

    const canViewAccounting = ctx.actorType !== 'user' || ACCOUNTING_VIEW_ROLES.has(roleCode);

    if (docType === 'order') {
      const order = db
        .prepare(
          `SELECT o.id, o.branch_id, o.shift_id, o.order_number, o.order_type, o.status,
                  o.customer_id, o.customer_name, o.total_piasters, o.paid_piasters,
                  o.amount_due_piasters, o.created_at, o.completed_at, o.voided_at,
                  u.name AS created_by_name, c.name AS linked_customer_name
           FROM orders o
           LEFT JOIN users u ON u.id = o.created_by
           LEFT JOIN customers c ON c.id = o.customer_id
           WHERE o.id = ?`,
        )
        .get(docId) as unknown as
        | {
            id: string;
            branch_id: string;
            shift_id: string;
            order_number: string;
            order_type: string;
            status: string;
            customer_id: string | null;
            customer_name: string | null;
            total_piasters: number;
            paid_piasters: number;
            amount_due_piasters: number;
            created_at: string;
            completed_at: string | null;
            voided_at: string | null;
            created_by_name: string | null;
            linked_customer_name: string | null;
          }
        | undefined;

      if (!order) {
        throw new Error('DOCUMENT_NOT_FOUND');
      }
      assertDocBranchAccess(roleCode, actorBranchId, [order.branch_id]);
      if (input.branch_id && input.branch_id !== order.branch_id) {
        throw new Error(`CROSS_BRANCH: order '${docId}' belongs to '${order.branch_id}'`);
      }
      enforceDocPlugin(db, 'pos.order.list', 'pos', order.branch_id);

      const connections: DocumentConnection[] = [
        {
          type: 'shift',
          id: order.shift_id,
          label_ar: `الوردية ${order.shift_id.slice(-6)}`,
          route: '/shifts',
          badge: 'وردية',
          tone: 'neutral',
        },
      ];

      if (order.customer_id) {
        connections.push({
          type: 'customer',
          id: order.customer_id,
          label_ar: order.linked_customer_name ?? order.customer_name ?? 'عميل مرتبط',
          route: `/customers/${order.customer_id}`,
          badge: 'عميل',
          tone: 'info',
        });
      }

      const payments = db
        .prepare(
          `SELECT id, payment_method, payment_kind, amount_piasters, created_at
           FROM order_payments
           WHERE order_id = ?
           ORDER BY created_at DESC, rowid DESC`,
        )
        .all(order.id) as unknown as Array<{
        id: string;
        payment_method: string;
        payment_kind: string;
        amount_piasters: number;
        created_at: string;
      }>;

      const voids = db
        .prepare(
          `SELECT ov.id, ov.void_type, ov.void_stage, ov.amount_piasters, ov.reason,
                  ov.journal_entry_id, ov.created_at,
                  u.name AS performed_by_name, app.name AS approved_by_name
           FROM order_voids ov
           LEFT JOIN users u ON u.id = ov.performed_by_user_id
           LEFT JOIN users app ON app.id = ov.approved_by_user_id
           WHERE ov.order_id = ?
           ORDER BY ov.created_at DESC, ov.rowid DESC`,
        )
        .all(order.id) as unknown as Array<{
        id: string;
        void_type: string;
        void_stage: string;
        amount_piasters: number;
        reason: string;
        journal_entry_id: string | null;
        created_at: string;
        performed_by_name: string | null;
        approved_by_name: string | null;
      }>;

      const voidIds = voids.map((v) => v.id);
      const refIds = [order.id, ...voidIds];
      const refPlaceholders = refIds.map(() => '?').join(', ');

      const movements = db
        .prepare(
          `SELECT sm.id, sm.movement_type, w.name AS warehouse_name, i.name AS item_name
           FROM stock_movements sm
           JOIN warehouses w ON w.id = sm.warehouse_id
           JOIN items i ON i.id = sm.item_id
           WHERE sm.reference_type IN ('order', 'pos_order', 'order_void', 'order_refund')
             AND sm.reference_id IN (${refPlaceholders})
           ORDER BY sm.created_at DESC, sm.rowid DESC
           LIMIT 20`,
        )
        .all(...refIds) as unknown as Array<{
        id: string;
        movement_type: string;
        warehouse_name: string;
        item_name: string;
      }>;

      for (const mov of movements) {
        connections.push({
          type: 'stock_movement',
          id: mov.id,
          label_ar: `مخزون: ${mov.item_name} (${mov.warehouse_name})`,
          route: '/stock',
          badge: mov.movement_type === 'sale_reversal' ? 'رد مخزون' : 'خصم بيع',
          tone: mov.movement_type === 'sale_reversal' ? 'warning' : 'neutral',
        });
      }

      for (const pay of payments) {
        connections.push({
          type: 'payment',
          id: pay.id,
          label_ar: `دفعة ${pay.payment_method} (${(pay.amount_piasters / 100).toFixed(2)} ج.م)`,
          route: `/orders/${order.id}`,
          badge: pay.payment_kind === 'refund' ? 'مرتجع' : 'تحصيل',
          tone: pay.payment_kind === 'refund' ? 'danger' : 'success',
        });
      }

      for (const v of voids) {
        connections.push({
          type: 'order_void',
          id: v.id,
          label_ar: v.void_type === 'refund' ? 'مرتجع مالي' : 'إلغاء / خصم',
          route: `/orders/${order.id}`,
          badge: v.void_stage,
          tone: 'danger',
        });
      }

      const journalEntryIds: string[] = [];
      if (canViewAccounting) {
        const voidJeIds = voids
          .map((v) => v.journal_entry_id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        const jeRows = db
          .prepare(
            `SELECT id, entry_number, entry_date, reference_type
             FROM journal_entries
             WHERE (reference_type IN ('order', 'pos_order', 'pos_sale', 'pos_cogs', 'pos_refund', 'pos_refund_cogs', 'order_refund', 'order_void')
                    AND reference_id IN (${refPlaceholders}))
             ${voidJeIds.length > 0 ? `OR id IN (${voidJeIds.map(() => '?').join(', ')})` : ''}
             ORDER BY created_at DESC, rowid DESC`,
          )
          .all(...refIds, ...voidJeIds) as unknown as Array<{
          id: string;
          entry_number: string;
          entry_date: string;
          reference_type: string;
        }>;

        for (const je of jeRows) {
          journalEntryIds.push(je.id);
          connections.push({
            type: 'journal_entry',
            id: je.id,
            label_ar: `قيد يومية ${je.entry_number}`,
            route: '/accounting',
            badge: je.entry_date,
            tone: 'info',
          });
        }
      }

      const auditPairs: Array<{ entityTypes: readonly string[]; entityIds: readonly string[] }> = [
        { entityTypes: ['order'], entityIds: [order.id] },
      ];
      if (voidIds.length > 0) {
        auditPairs.push({ entityTypes: ['order_void'], entityIds: voidIds });
      }
      if (canViewAccounting && journalEntryIds.length > 0) {
        auditPairs.push({ entityTypes: ['journal_entry'], entityIds: journalEntryIds });
      }

      const timeline: DocumentTimelineItem[] = [
        ...buildAuditTimelineItems(queryAuditLogsForEntities(db, auditPairs), canViewAccounting),
        {
          id: `lifecycle_order_created_${order.id}`,
          timestamp: order.created_at,
          title_ar: `فتح الطلب ${order.order_number}`,
          actor_name: order.created_by_name ?? 'الكاشير',
          kind: 'lifecycle',
        },
      ];

      if (order.completed_at) {
        timeline.push({
          id: `lifecycle_order_completed_${order.id}`,
          timestamp: order.completed_at,
          title_ar: `إتمام الطلب ${order.order_number}`,
          actor_name: order.created_by_name ?? 'الكاشير',
          kind: 'lifecycle',
        });
      }

      for (const pay of payments) {
        timeline.push({
          id: `lifecycle_pay_${pay.id}`,
          timestamp: pay.created_at,
          title_ar:
            pay.payment_kind === 'refund'
              ? `رد مبلغ ${(pay.amount_piasters / 100).toFixed(2)} ج.م (${pay.payment_method})`
              : `سداد ${(pay.amount_piasters / 100).toFixed(2)} ج.م (${pay.payment_method})`,
          actor_name: order.created_by_name ?? 'الكاشير',
          kind: 'payment',
        });
      }

      for (const v of voids) {
        timeline.push({
          id: `lifecycle_void_${v.id}`,
          timestamp: v.created_at,
          title_ar: v.void_type === 'refund' ? 'تنفيذ مرتجع' : 'تسجيل إلغاء',
          detail_ar: v.reason,
          actor_name: v.performed_by_name ?? 'الكاشير',
          ...(v.approved_by_name ? { override_by_name: v.approved_by_name } : {}),
          kind: 'void',
        });
      }

      return finalizeDocumentContext('order', docId, connections, timeline);
    }

    if (docType === 'purchase') {
      const inv = db
        .prepare(
          `SELECT pi.id, pi.branch_id, pi.invoice_number, pi.invoice_date, pi.status, pi.supplier_id,
                  s.name AS supplier_name, pi.warehouse_id, w.name AS warehouse_name,
                  pi.total_piasters, pi.paid_amount_piasters, pi.journal_entry_id,
                  pi.created_at, u.name AS created_by_name
           FROM purchase_invoices pi
           JOIN suppliers s ON s.id = pi.supplier_id
           JOIN warehouses w ON w.id = pi.warehouse_id
           LEFT JOIN users u ON u.id = pi.created_by
           WHERE pi.id = ?`,
        )
        .get(docId) as unknown as
        | {
            id: string;
            branch_id: string;
            invoice_number: string;
            invoice_date: string;
            status: string;
            supplier_id: string;
            supplier_name: string;
            warehouse_id: string;
            warehouse_name: string;
            total_piasters: number;
            paid_amount_piasters: number;
            journal_entry_id: string | null;
            created_at: string;
            created_by_name: string | null;
          }
        | undefined;

      if (!inv) {
        throw new Error('DOCUMENT_NOT_FOUND');
      }
      assertDocBranchAccess(roleCode, actorBranchId, [inv.branch_id]);
      if (input.branch_id && input.branch_id !== inv.branch_id) {
        throw new Error(`CROSS_BRANCH: purchase '${docId}' belongs to '${inv.branch_id}'`);
      }
      enforceDocPlugin(db, 'inventory.purchase.list', 'inventory', inv.branch_id);

      const connections: DocumentConnection[] = [
        {
          type: 'supplier',
          id: inv.supplier_id,
          label_ar: `المورد: ${inv.supplier_name}`,
          route: '/purchases',
          badge: 'مورد',
          tone: 'info',
        },
        {
          type: 'warehouse',
          id: inv.warehouse_id,
          label_ar: `المخزن: ${inv.warehouse_name}`,
          route: '/stock',
          badge: 'مخزن',
          tone: 'neutral',
        },
      ];

      const movements = db
        .prepare(
          `SELECT sm.id, sm.movement_type, i.name AS item_name
           FROM stock_movements sm
           JOIN items i ON i.id = sm.item_id
           WHERE sm.reference_type IN ('purchase', 'purchase_invoice') AND sm.reference_id = ?
           ORDER BY sm.created_at DESC, sm.rowid DESC
           LIMIT 20`,
        )
        .all(inv.id) as unknown as Array<{ id: string; movement_type: string; item_name: string }>;

      for (const mov of movements) {
        connections.push({
          type: 'stock_movement',
          id: mov.id,
          label_ar: `توريد مخزون: ${mov.item_name}`,
          route: '/stock',
          badge: mov.movement_type,
          tone: 'success',
        });
      }

      const jeRows = db
        .prepare(
          `SELECT id, entry_number, entry_date
           FROM journal_entries
           WHERE (reference_type IN ('purchase', 'purchase_invoice', 'supplier_invoice', 'purchase_settlement', 'supplier_settlement')
                  AND reference_id = ?)
              ${inv.journal_entry_id ? 'OR id = ?' : ''}
           ORDER BY created_at DESC, rowid DESC`,
        )
        .all(...(inv.journal_entry_id ? [inv.id, inv.journal_entry_id] : [inv.id])) as unknown as Array<{
        id: string;
        entry_number: string;
        entry_date: string;
      }>;

      const jeIds: string[] = [];
      for (const je of jeRows) {
        jeIds.push(je.id);
        connections.push({
          type: 'journal_entry',
          id: je.id,
          label_ar: `قيد يومية ${je.entry_number}`,
          route: '/accounting',
          badge: je.entry_date,
          tone: 'info',
        });
      }

      const auditPairs: Array<{ entityTypes: readonly string[]; entityIds: readonly string[] }> = [
        { entityTypes: ['purchase_invoices', 'purchase_invoice', 'purchase'], entityIds: [inv.id] },
      ];
      if (jeIds.length > 0) {
        auditPairs.push({ entityTypes: ['journal_entry'], entityIds: jeIds });
      }

      const timeline: DocumentTimelineItem[] = [
        ...buildAuditTimelineItems(queryAuditLogsForEntities(db, auditPairs), true),
        {
          id: `lifecycle_purchase_${inv.id}`,
          timestamp: inv.created_at,
          title_ar: `ترحيل فاتورة شراء ${inv.invoice_number}`,
          detail_ar: `المورد: ${inv.supplier_name}`,
          actor_name: inv.created_by_name ?? 'المحاسب',
          kind: 'lifecycle',
        },
      ];

      return finalizeDocumentContext('purchase', docId, connections, timeline);
    }

    if (docType === 'transfer') {
      const settingRow = db
        .prepare('SELECT branch_id, value_json FROM settings WHERE key = ?')
        .get(`stock_transfer:${docId}`) as unknown as
        | { branch_id: string; value_json: string }
        | undefined;

      if (!settingRow) {
        throw new Error('DOCUMENT_NOT_FOUND');
      }

      const transfer = JSON.parse(settingRow.value_json) as StoredTransferMeta;
      const whRows = db
        .prepare('SELECT id, branch_id, name FROM warehouses WHERE id IN (?, ?)')
        .all(transfer.from_warehouse_id, transfer.to_warehouse_id) as unknown as Array<{
        id: string;
        branch_id: string;
        name: string;
      }>;
      const whNames = new Map(whRows.map((w) => [w.id, w.name]));
      const fromBranch =
        transfer.from_branch_id ??
        whRows.find((w) => w.id === transfer.from_warehouse_id)?.branch_id ??
        settingRow.branch_id;
      const toBranch =
        transfer.to_branch_id ??
        whRows.find((w) => w.id === transfer.to_warehouse_id)?.branch_id ??
        settingRow.branch_id;
      const allowedBranches = Array.from(new Set([fromBranch, toBranch, settingRow.branch_id]));
      assertDocBranchAccess(roleCode, actorBranchId, allowedBranches);

      const pluginCheckBranch =
        actorBranchId && allowedBranches.includes(actorBranchId) ? actorBranchId : fromBranch;
      enforceDocPlugin(db, 'inventory.transfer.list', 'inventory', pluginCheckBranch);

      const connections: DocumentConnection[] = [
        {
          type: 'warehouse',
          id: transfer.from_warehouse_id,
          label_ar: `من: ${whNames.get(transfer.from_warehouse_id) ?? transfer.from_warehouse_id}`,
          route: '/stock',
          badge: 'صرف',
          tone: 'warning',
        },
        {
          type: 'warehouse',
          id: transfer.to_warehouse_id,
          label_ar: `إلى: ${whNames.get(transfer.to_warehouse_id) ?? transfer.to_warehouse_id}`,
          route: '/stock',
          badge: 'استلام',
          tone: transfer.status === 'received' ? 'success' : 'info',
        },
      ];

      const movements = db
        .prepare(
          `SELECT sm.id, sm.movement_type, i.name AS item_name
           FROM stock_movements sm
           JOIN items i ON i.id = sm.item_id
           WHERE sm.reference_type = 'stock_transfer' AND sm.reference_id = ?
           ORDER BY sm.created_at DESC, sm.rowid DESC
           LIMIT 20`,
        )
        .all(docId) as unknown as Array<{ id: string; movement_type: string; item_name: string }>;

      for (const mov of movements) {
        connections.push({
          type: 'stock_movement',
          id: mov.id,
          label_ar: `حركة تحويل: ${mov.item_name}`,
          route: '/stock',
          badge: mov.movement_type,
          tone: mov.movement_type === 'transfer_in' ? 'success' : 'warning',
        });
      }

      const jeIds: string[] = [];
      if (canViewAccounting) {
        const shortageJeId = transfer.shortage_journal_entry_id ?? null;
        const jeRows = db
          .prepare(
            `SELECT id, entry_number, entry_date
             FROM journal_entries
             WHERE (reference_type IN ('stock_transfer', 'stock_transfer_dispatch', 'stock_transfer_receive')
                    AND reference_id = ?)
                ${shortageJeId ? 'OR id = ?' : ''}
             ORDER BY created_at DESC, rowid DESC`,
          )
          .all(...(shortageJeId ? [docId, shortageJeId] : [docId])) as unknown as Array<{
          id: string;
          entry_number: string;
          entry_date: string;
        }>;

        for (const je of jeRows) {
          jeIds.push(je.id);
          connections.push({
            type: 'journal_entry',
            id: je.id,
            label_ar: `قيد تحويل ${je.entry_number}`,
            route: '/accounting',
            badge: je.entry_date,
            tone: 'info',
          });
        }
      }

      const auditPairs: Array<{ entityTypes: readonly string[]; entityIds: readonly string[] }> = [
        { entityTypes: ['stock_transfer', 'transfer'], entityIds: [docId] },
      ];
      if (canViewAccounting && jeIds.length > 0) {
        auditPairs.push({ entityTypes: ['journal_entry'], entityIds: jeIds });
      }

      const actorNames = resolveUserNamesByIds(db, [
        transfer.dispatched_by ?? '',
        transfer.received_by ?? '',
      ]);

      const timeline: DocumentTimelineItem[] = [
        ...buildAuditTimelineItems(queryAuditLogsForEntities(db, auditPairs), canViewAccounting),
        {
          id: `lifecycle_transfer_dispatch_${docId}`,
          timestamp: transfer.dispatched_at,
          title_ar: `صرف تحويل مخزني من ${whNames.get(transfer.from_warehouse_id) ?? transfer.from_warehouse_id}`,
          ...(transfer.notes ? { detail_ar: transfer.notes } : {}),
          actor_name:
            (transfer.dispatched_by ? actorNames.get(transfer.dispatched_by) : undefined) ??
            'مسؤول المخزن',
          kind: 'lifecycle',
        },
      ];

      if (transfer.received_at) {
        timeline.push({
          id: `lifecycle_transfer_receive_${docId}`,
          timestamp: transfer.received_at,
          title_ar:
            transfer.status === 'received_with_variance'
              ? 'استلام التحويل مع عجز/فرق'
              : 'تأكيد استلام التحويل المخزني',
          ...(transfer.receive_notes ? { detail_ar: transfer.receive_notes } : {}),
          actor_name:
            (transfer.received_by ? actorNames.get(transfer.received_by) : undefined) ??
            'مسؤول المخزن',
          kind: 'lifecycle',
        });
      }

      return finalizeDocumentContext('transfer', docId, connections, timeline);
    }

    if (docType === 'journal_entry') {
      const je = db
        .prepare(
          `SELECT je.id, je.branch_id, je.entry_number, je.entry_date, je.description, je.reference_type,
                  je.reference_id, je.reversal_of_entry_id, je.created_by, je.created_at,
                  u.name AS created_by_name
           FROM journal_entries je
           LEFT JOIN users u ON u.id = je.created_by
           WHERE je.id = ?`,
        )
        .get(docId) as unknown as
        | {
            id: string;
            branch_id: string;
            entry_number: string;
            entry_date: string;
            description: string;
            reference_type: string;
            reference_id: string;
            reversal_of_entry_id: string | null;
            created_by: string;
            created_at: string;
            created_by_name: string | null;
          }
        | undefined;

      if (!je) {
        throw new Error('DOCUMENT_NOT_FOUND');
      }
      assertDocBranchAccess(roleCode, actorBranchId, [je.branch_id]);
      if (input.branch_id && input.branch_id !== je.branch_id) {
        throw new Error(`CROSS_BRANCH: journal entry '${docId}' belongs to '${je.branch_id}'`);
      }
      enforceDocPlugin(db, 'accounting.reports.balances', 'accounting', je.branch_id);

      const connections: DocumentConnection[] = [];
      if (
        je.reference_type === 'order' ||
        je.reference_type === 'pos_order' ||
        je.reference_type === 'pos_sale' ||
        je.reference_type === 'pos_cogs' ||
        je.reference_type === 'pos_refund' ||
        je.reference_type === 'pos_refund_cogs' ||
        je.reference_type === 'order_refund' ||
        je.reference_type === 'order_void'
      ) {
        connections.push({
          type: 'order',
          id: je.reference_id,
          label_ar: 'طلب مبيعات مرتبط',
          route: `/orders/${je.reference_id}`,
          badge: je.reference_type,
          tone: 'info',
        });
      } else if (
        je.reference_type === 'purchase' ||
        je.reference_type === 'purchase_invoice' ||
        je.reference_type === 'supplier_invoice' ||
        je.reference_type === 'purchase_settlement' ||
        je.reference_type === 'supplier_settlement'
      ) {
        connections.push({
          type: 'purchase',
          id: je.reference_id,
          label_ar: 'فاتورة شراء مرتبطة',
          route: `/purchases/${je.reference_id}`,
          badge: je.reference_type,
          tone: 'info',
        });
      } else if (
        je.reference_type === 'stock_transfer' ||
        je.reference_type === 'stock_transfer_dispatch' ||
        je.reference_type === 'stock_transfer_receive'
      ) {
        connections.push({
          type: 'transfer',
          id: je.reference_id,
          label_ar: 'تحويل مخزني مرتبط',
          route: '/stock',
          badge: 'تحويل',
          tone: 'info',
        });
      }

      if (je.reversal_of_entry_id) {
        connections.push({
          type: 'journal_entry',
          id: je.reversal_of_entry_id,
          label_ar: 'عكس القيد الأصلي',
          route: '/accounting',
          badge: 'قيد عكسي',
          tone: 'warning',
        });
      }

      const subledgers = db
        .prepare(
          `SELECT DISTINCT subledger_entity_type, subledger_entity_id
           FROM journal_lines
           WHERE journal_entry_id = ?
             AND subledger_entity_type IS NOT NULL
             AND subledger_entity_id IS NOT NULL`,
        )
        .all(je.id) as unknown as Array<{
        subledger_entity_type: string;
        subledger_entity_id: string;
      }>;

      for (const sub of subledgers) {
        const route =
          sub.subledger_entity_type === 'customer'
            ? `/customers/${sub.subledger_entity_id}`
            : sub.subledger_entity_type === 'supplier'
              ? '/purchases'
              : '/accounting';
        connections.push({
          type: sub.subledger_entity_type,
          id: sub.subledger_entity_id,
          label_ar: `حساب فرعي (${sub.subledger_entity_type})`,
          route,
          tone: 'neutral',
        });
      }

      const timeline: DocumentTimelineItem[] = [
        ...buildAuditTimelineItems(
          queryAuditLogsForEntities(db, [{ entityTypes: ['journal_entry'], entityIds: [je.id] }]),
          true,
        ),
        {
          id: `lifecycle_je_${je.id}`,
          timestamp: je.created_at,
          title_ar: `ترحيل قيد ${je.entry_number}`,
          detail_ar: je.description,
          actor_name: je.created_by_name ?? 'النظام المحاسبي',
          kind: 'lifecycle',
        },
      ];

      return finalizeDocumentContext('journal_entry', docId, connections, timeline);
    }

    // docType === 'customer'
    const customer = db
      .prepare(
        `SELECT id, name, phone_display, phone_last4, address, email, tax_id, created_at
         FROM customers
         WHERE id = ?`,
      )
      .get(docId) as unknown as
      | {
          id: string;
          name: string;
          phone_display: string;
          phone_last4: string;
          address: string | null;
          email: string | null;
          tax_id: string | null;
          created_at: string;
        }
      | undefined;

    if (!customer) {
      throw new Error('DOCUMENT_NOT_FOUND');
    }

    const effectiveCustomerBranch =
      input.branch_id ??
      (roleCode !== 'owner' && actorBranchId ? actorBranchId : undefined);
    if (roleCode !== 'owner' && actorBranchId && effectiveCustomerBranch && effectiveCustomerBranch !== actorBranchId) {
      throw new Error(`CROSS_BRANCH: access denied for branch '${effectiveCustomerBranch}'`);
    }
    const checkBranch =
      effectiveCustomerBranch ??
      (db.prepare('SELECT id FROM branches WHERE is_active = 1 ORDER BY rowid ASC LIMIT 1').get() as
        | { id: string }
        | undefined)?.id;
    if (checkBranch) {
      enforceDocPlugin(db, 'crm.customer.lookup', 'crm', checkBranch);
    }

    const customerOrders = (
      effectiveCustomerBranch
        ? db
            .prepare(
              `SELECT o.id, o.order_number, o.status, o.total_piasters, o.amount_due_piasters,
                      o.created_at, o.completed_at, u.name AS cashier_name
               FROM orders o
               LEFT JOIN users u ON u.id = o.created_by
               WHERE o.customer_id = ? AND o.branch_id = ?
               ORDER BY o.created_at DESC, o.rowid DESC
               LIMIT 20`,
            )
            .all(customer.id, effectiveCustomerBranch)
        : db
            .prepare(
              `SELECT o.id, o.order_number, o.status, o.total_piasters, o.amount_due_piasters,
                      o.created_at, o.completed_at, u.name AS cashier_name
               FROM orders o
               LEFT JOIN users u ON u.id = o.created_by
               WHERE o.customer_id = ?
               ORDER BY o.created_at DESC, o.rowid DESC
               LIMIT 20`,
            )
            .all(customer.id)
    ) as unknown as Array<{
      id: string;
      order_number: string;
      status: string;
      total_piasters: number;
      amount_due_piasters: number;
      created_at: string;
      completed_at: string | null;
      cashier_name: string | null;
    }>;

    const connections: DocumentConnection[] = customerOrders.slice(0, 10).map((ord) => ({
      type: 'order',
      id: ord.id,
      label_ar: `طلب ${ord.order_number} (${(ord.total_piasters / 100).toFixed(2)} ج.م)`,
      route: `/orders/${ord.id}`,
      badge: ord.amount_due_piasters > 0 ? 'آجل' : ord.status,
      tone:
        ord.status === 'refunded'
          ? 'danger'
          : ord.amount_due_piasters > 0
            ? 'warning'
            : ord.status === 'completed'
              ? 'success'
              : 'neutral',
    }));

    const timeline: DocumentTimelineItem[] = [
      ...buildAuditTimelineItems(
        queryAuditLogsForEntities(db, [{ entityTypes: ['customer'], entityIds: [customer.id] }]),
        canViewAccounting,
      ),
      {
        id: `lifecycle_customer_${customer.id}`,
        timestamp: customer.created_at,
        title_ar: `تسجيل العميل ${customer.name}`,
        actor_name: 'النظام',
        kind: 'lifecycle',
      },
    ];

    for (const ord of customerOrders) {
      const pts = ord.status === 'completed' ? Math.floor(ord.total_piasters / 1000) : 0;
      timeline.push({
        id: `lifecycle_cust_order_${ord.id}`,
        timestamp: ord.completed_at ?? ord.created_at,
        title_ar:
          ord.status === 'refunded'
            ? `مرتجع طلب ${ord.order_number}`
            : `طلب ${ord.order_number} — ${(ord.total_piasters / 100).toFixed(2)} ج.م`,
        ...(pts > 0 ? { detail_ar: `+${pts} نقطة ولاء` } : {}),
        actor_name: ord.cashier_name ?? 'الكاشير',
        kind: ord.status === 'refunded' ? 'refund' : 'order',
      });
    }

    return finalizeDocumentContext('customer', docId, connections, timeline);
  },
});
