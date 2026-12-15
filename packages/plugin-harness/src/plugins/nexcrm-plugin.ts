import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { defineAction } from '@nexcore/core';

export const CRM_VIP_MIN_SPENT_PIASTERS = 200_000; // 2,000 EGP
export const CRM_VIP_MIN_ORDERS = 5;

const PHONE_HMAC_SETTING_KEY = 'security:phone_hmac_key';
const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32).toString('hex');

function asRecord(raw: unknown, actionName: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function requireString(obj: Record<string, unknown>, field: string, actionName: string): string {
  const val = obj[field];
  if (typeof val !== 'string' || val.trim() === '') {
    throw new Error(`${actionName}.${field} must be a non-empty string`);
  }
  return val.trim();
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new Error(`${field} must be a string`);
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeEgyptianPhone(rawPhone: string): string {
  const digits = rawPhone.replace(/\D+/g, '');
  if (digits.length < 7) {
    throw new Error(`INVALID_PHONE_NUMBER: '${rawPhone}'`);
  }
  return digits;
}

export function resolvePhoneHmacKey(db?: DatabaseSync): string {
  const envKey = process.env['NEXCORE_PHONE_HMAC_KEY']?.trim();
  if (envKey && envKey.length > 0) {
    return envKey;
  }

  if (!db) {
    return EPHEMERAL_FALLBACK_KEY;
  }

  const existing = db
    .prepare("SELECT value_json FROM settings WHERE key = ? AND branch_id = 'GLOBAL'")
    .get(PHONE_HMAC_SETTING_KEY) as unknown as { value_json: string } | undefined;

  if (existing) {
    const parsed = JSON.parse(existing.value_json) as { key?: unknown };
    if (typeof parsed.key === 'string' && parsed.key.length > 0) {
      return parsed.key;
    }
  }

  const generated = crypto.randomBytes(32).toString('hex');
  db.prepare(
    `INSERT OR IGNORE INTO settings (key, branch_id, value_json, updated_at)
     VALUES (?, 'GLOBAL', ?, ?)`,
  ).run(PHONE_HMAC_SETTING_KEY, JSON.stringify({ key: generated }), new Date().toISOString());

  const persisted = db
    .prepare("SELECT value_json FROM settings WHERE key = ? AND branch_id = 'GLOBAL'")
    .get(PHONE_HMAC_SETTING_KEY) as unknown as { value_json: string } | undefined;
  if (persisted) {
    const parsed = JSON.parse(persisted.value_json) as { key?: unknown };
    if (typeof parsed.key === 'string' && parsed.key.length > 0) {
      return parsed.key;
    }
  }

  return generated;
}

export function computePhoneSearchHmac(normalizedDigits: string, db?: DatabaseSync): string {
  const key = resolvePhoneHmacKey(db);
  return crypto.createHmac('sha256', key).update(normalizedDigits).digest('hex');
}

export function buildWhatsAppLink(phoneDisplay: string, messageAr: string): string {
  const digits = phoneDisplay.replace(/\D+/g, '');
  const intl = digits.startsWith('0')
    ? `2${digits}`
    : digits.startsWith('20')
      ? digits
      : `20${digits}`;
  return `https://wa.me/${intl}?text=${encodeURIComponent(messageAr)}`;
}

export function buildLoyaltyMetrics(ordersCount: number, totalSpentPiasters: number): {
  loyalty_points: number;
  is_vip: boolean;
} {
  // 1 loyalty point per 10 EGP (1,000 piasters) spent
  const loyaltyPoints = Math.floor(totalSpentPiasters / 1000);
  const isVip =
    totalSpentPiasters >= CRM_VIP_MIN_SPENT_PIASTERS || ordersCount >= CRM_VIP_MIN_ORDERS;
  return {
    loyalty_points: loyaltyPoints,
    is_vip: isVip,
  };
}

export interface CustomerUpsertInput {
  name: string;
  phone: string;
  address?: string;
  email?: string;
  tax_id?: string;
}

export interface CustomerUpsertOutput {
  customer_id: string;
  name: string;
  phone_display: string;
  phone_last4: string;
  created: boolean;
}

export interface CustomerLookupInput {
  query?: string;
  whatsapp_message_ar?: string;
}

export interface CustomerOrderSummary {
  order_id: string;
  order_number: string;
  branch_id: string;
  status: string;
  total_piasters: number;
  created_at: string;
}

export interface CustomerLoyaltySummary {
  customer_id: string;
  orders_count: number;
  refunded_orders_count: number;
  total_spent_piasters: number;
  loyalty_points: number;
  is_vip: boolean;
  last_order_at: string | null;
}

export interface CustomerDirectorySummary extends CustomerLoyaltySummary {
  id: string;
  name: string;
  phone_display: string;
  phone_last4: string;
  address: string | null;
  email: string | null;
  tax_id: string | null;
  created_at: string;
  whatsapp_url: string;
}

export interface CustomerProfileView {
  customer_id: string;
  name: string;
  phone_display: string;
  phone_last4: string;
  address: string | null;
  email: string | null;
  tax_id: string | null;
  orders_count: number;
  refunded_orders_count: number;
  total_spent_piasters: number;
  loyalty_points: number;
  is_vip: boolean;
  last_order_at: string | null;
  whatsapp_url: string;
  recent_orders: CustomerOrderSummary[];
}

export interface CustomerLookupOutput {
  matches: CustomerProfileView[];
}

interface CustomerRow {
  id: string;
  name: string;
  phone_display: string;
  phone_last4: string;
  address: string | null;
  email: string | null;
  tax_id: string | null;
}

/**
 * Computes loyalty points, VIP classification, and spend totals for a single customer.
 */
export function computeCustomerLoyaltySummary(
  db: DatabaseSync,
  customerId: string,
): CustomerLoyaltySummary {
  const row = db
    .prepare(
      `SELECT
         COUNT(CASE WHEN status IN ('completed', 'out_with_courier') THEN 1 END) AS orders_count,
         COUNT(CASE WHEN status = 'refunded' THEN 1 END) AS refunded_orders_count,
         COALESCE(SUM(CASE WHEN status IN ('completed', 'out_with_courier') THEN total_piasters ELSE 0 END), 0) AS total_spent_piasters,
         MAX(CASE WHEN status IN ('completed', 'out_with_courier') THEN COALESCE(completed_at, created_at) END) AS last_order_at
       FROM orders
       WHERE customer_id = ?`,
    )
    .get(customerId) as unknown as
    | {
        orders_count: number;
        refunded_orders_count: number;
        total_spent_piasters: number;
        last_order_at: string | null;
      }
    | undefined;

  const ordersCount = Number(row?.orders_count ?? 0);
  const refundedCount = Number(row?.refunded_orders_count ?? 0);
  const totalSpentPiasters = Number(row?.total_spent_piasters ?? 0);
  const metrics = buildLoyaltyMetrics(ordersCount, totalSpentPiasters);

  return {
    customer_id: customerId,
    orders_count: ordersCount,
    refunded_orders_count: refundedCount,
    total_spent_piasters: totalSpentPiasters,
    loyalty_points: metrics.loyalty_points,
    is_vip: metrics.is_vip,
    last_order_at: row?.last_order_at ?? null,
  };
}

function queryCustomerDirectorySql(
  db: DatabaseSync,
  options?: {
    query?: string;
    segment?: 'all' | 'vip' | 'dormant' | 'credit';
    branchId?: string;
    limit?: number;
    offset?: number;
  },
): { total_count: number; rows: CustomerListRecord[] } {
  const limit =
    options?.limit !== undefined && Number.isInteger(options.limit) && options.limit > 0
      ? options.limit
      : 500;
  const offset =
    options?.offset !== undefined && Number.isInteger(options.offset) && options.offset >= 0
      ? options.offset
      : 0;
  const branchId = options?.branchId?.trim() || null;
  const q = options?.query?.trim() ?? '';
  const segment = options?.segment ?? 'all';
  const dormantCutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const whereClauses: string[] = [];
  const whereParams: Array<string | number> = [];

  if (q) {
    const likePattern = `%${q.toLowerCase()}%`;
    whereClauses.push(
      '(lower(c.name) LIKE ? OR lower(c.phone_display) LIKE ? OR lower(c.phone_last4) LIKE ? OR lower(COALESCE(c.tax_id, \'\')) LIKE ?)',
    );
    whereParams.push(likePattern, likePattern, likePattern, likePattern);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const havingClauses: string[] = [];
  const havingParams: Array<string | number> = [];

  if (segment === 'vip') {
    havingClauses.push('(orders_count >= ? OR total_spent_piasters >= ?)');
    havingParams.push(CRM_VIP_MIN_ORDERS, CRM_VIP_MIN_SPENT_PIASTERS);
  } else if (segment === 'dormant') {
    havingClauses.push('(last_order_at IS NULL OR last_order_at < ?)');
    havingParams.push(dormantCutoffIso);
  } else if (segment === 'credit') {
    havingClauses.push('outstanding_balance_piasters > 0');
  }

  const havingSql = havingClauses.length > 0 ? `HAVING ${havingClauses.join(' AND ')}` : '';

  const sql = `
    SELECT COUNT(*) OVER() AS total_count,
           c.id, c.name, c.phone_display, c.phone_last4, c.address, c.email, c.tax_id, c.created_at,
           COUNT(CASE WHEN o.status IN ('completed', 'out_with_courier') THEN 1 END) AS orders_count,
           COUNT(CASE WHEN o.status = 'refunded' THEN 1 END) AS refunded_orders_count,
           COALESCE(SUM(CASE WHEN o.status IN ('completed', 'out_with_courier') THEN o.total_piasters ELSE 0 END), 0) AS total_spent_piasters,
           COALESCE(SUM(CASE WHEN o.amount_due_piasters > 0 AND o.status NOT IN ('voided_before_prep', 'voided_after_prep', 'refunded') THEN o.amount_due_piasters ELSE 0 END), 0) AS outstanding_balance_piasters,
           MAX(CASE WHEN o.status IN ('completed', 'out_with_courier') THEN COALESCE(o.completed_at, o.created_at) END) AS last_order_at
    FROM customers c
    LEFT JOIN orders o ON o.customer_id = c.id AND (? IS NULL OR o.branch_id = ?)
    ${whereSql}
    GROUP BY c.id, c.name, c.phone_display, c.phone_last4, c.address, c.email, c.tax_id, c.created_at
    ${havingSql}
    ORDER BY total_spent_piasters DESC, c.created_at DESC, c.rowid DESC
    LIMIT ? OFFSET ?`;

  const rawRows = db
    .prepare(sql)
    .all(branchId, branchId, ...whereParams, ...havingParams, limit, offset) as unknown as Array<{
    total_count: number;
    id: string;
    name: string;
    phone_display: string;
    phone_last4: string;
    address: string | null;
    email: string | null;
    tax_id: string | null;
    created_at: string;
    orders_count: number;
    refunded_orders_count: number;
    total_spent_piasters: number;
    outstanding_balance_piasters: number;
    last_order_at: string | null;
  }>;

  const nowMs = Date.now();
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  let totalCount = rawRows[0] ? Number(rawRows[0].total_count) : 0;

  if (rawRows.length === 0 && offset > 0) {
    const countSql = `
      SELECT COUNT(*) AS cnt FROM (
        SELECT c.id,
               COUNT(CASE WHEN o.status IN ('completed', 'out_with_courier') THEN 1 END) AS orders_count,
               COALESCE(SUM(CASE WHEN o.status IN ('completed', 'out_with_courier') THEN o.total_piasters ELSE 0 END), 0) AS total_spent_piasters,
               COALESCE(SUM(CASE WHEN o.amount_due_piasters > 0 AND o.status NOT IN ('voided_before_prep', 'voided_after_prep', 'refunded') THEN o.amount_due_piasters ELSE 0 END), 0) AS outstanding_balance_piasters,
               MAX(CASE WHEN o.status IN ('completed', 'out_with_courier') THEN COALESCE(o.completed_at, o.created_at) END) AS last_order_at
        FROM customers c
        LEFT JOIN orders o ON o.customer_id = c.id AND (? IS NULL OR o.branch_id = ?)
        ${whereSql}
        GROUP BY c.id
        ${havingSql}
      )`;
    const cntRow = db
      .prepare(countSql)
      .get(branchId, branchId, ...whereParams, ...havingParams) as { cnt: number } | undefined;
    totalCount = Number(cntRow?.cnt ?? 0);
  }

  const rows: CustomerListRecord[] = rawRows.map((c) => {
    const ordersCount = Number(c.orders_count);
    const refundedCount = Number(c.refunded_orders_count);
    const totalSpentPiasters = Number(c.total_spent_piasters);
    const outstanding = Math.max(0, Math.trunc(Number(c.outstanding_balance_piasters ?? 0)));
    const metrics = buildLoyaltyMetrics(ordersCount, totalSpentPiasters);
    const msg = `أهلاً ${c.name}، شكراً لتعاملك معانا! رصيد نقاطك الحالي: ${metrics.loyalty_points} نقطة.`;
    const lastMs = c.last_order_at ? Date.parse(c.last_order_at) : Number.NaN;
    const isDormant = !c.last_order_at || Number.isNaN(lastMs) || nowMs - lastMs > thirtyDaysMs;

    return {
      id: c.id,
      customer_id: c.id,
      name: c.name,
      phone_display: c.phone_display,
      phone_last4: c.phone_last4,
      address: c.address,
      email: c.email,
      tax_id: c.tax_id,
      created_at: c.created_at,
      orders_count: ordersCount,
      refunded_orders_count: refundedCount,
      total_spent_piasters: totalSpentPiasters,
      loyalty_points: metrics.loyalty_points,
      is_vip: metrics.is_vip,
      last_order_at: c.last_order_at,
      whatsapp_url: buildWhatsAppLink(c.phone_display, msg),
      outstanding_balance_piasters: outstanding,
      is_dormant: isDormant,
    };
  });

  return { total_count: totalCount, rows };
}

/**
 * Efficient single-query batch CRM customer summary listing (SQL-level filtering before LIMIT/OFFSET).
 */
export function listCustomerSummaries(
  db: DatabaseSync,
  options?: { query?: string; limit?: number; offset?: number; branchId?: string },
): CustomerDirectorySummary[] {
  return queryCustomerDirectorySql(db, options).rows;
}

function hydrateCustomerProfile(
  db: DatabaseSync,
  cust: CustomerRow,
  customMessageAr?: string,
): CustomerProfileView {
  const orders = db
    .prepare(
      `SELECT id AS order_id, order_number, branch_id, status, total_piasters, created_at
       FROM orders
       WHERE customer_id = ?
         AND status NOT IN ('open', 'on_hold', 'split_parent', 'merged')
       ORDER BY created_at DESC`,
    )
    .all(cust.id) as unknown as CustomerOrderSummary[];

  const summary = computeCustomerLoyaltySummary(db, cust.id);
  const defaultMsg =
    customMessageAr ??
    `أهلاً ${cust.name}، شكراً لتعاملك معانا! رصيد نقاطك الحالي: ${summary.loyalty_points} نقطة.`;

  return {
    customer_id: cust.id,
    name: cust.name,
    phone_display: cust.phone_display,
    phone_last4: cust.phone_last4,
    address: cust.address,
    email: cust.email,
    tax_id: cust.tax_id ?? null,
    orders_count: summary.orders_count,
    refunded_orders_count: summary.refunded_orders_count,
    total_spent_piasters: summary.total_spent_piasters,
    loyalty_points: summary.loyalty_points,
    is_vip: summary.is_vip,
    last_order_at: summary.last_order_at ?? orders[0]?.created_at ?? null,
    whatsapp_url: buildWhatsAppLink(cust.phone_display, defaultMsg),
    recent_orders: orders.slice(0, 10),
  };
}

const CRM_ALLOWED_USER_ROLES = new Set(['owner', 'manager', 'accountant', 'cashier']);

function assertCrmRoleAllowed(
  db: DatabaseSync,
  actorType: 'user' | 'ai_agent' | 'system',
  actorId: string | null,
): void {
  if (actorType !== 'user' || !actorId) {
    return;
  }
  const row = db
    .prepare(
      `SELECT r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(actorId) as { role_code: string } | undefined;
  const roleCode = row?.role_code ?? '';
  if (!CRM_ALLOWED_USER_ROLES.has(roleCode)) {
    throw new Error(`RBAC_DENIED: role '${roleCode}' cannot access NexCRM`);
  }
}

export const crmCustomerUpsertAction = defineAction<CustomerUpsertInput, CustomerUpsertOutput>({
  name: 'crm.customer.upsert',
  module: 'crm',
  permissionCode: 'pos.order.create',
  additionalPermissionCodes: ['accounting.reports.read'],
  description:
    'NexCRM Plugin: creates or updates a retail customer profile keyed by HMAC-hashed phone number.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'customer',
  validate(raw) {
    const obj = asRecord(raw, 'crm.customer.upsert');
    return {
      name: requireString(obj, 'name', 'crm.customer.upsert'),
      phone: requireString(obj, 'phone', 'crm.customer.upsert'),
      address: optionalString(obj, 'address'),
      email: optionalString(obj, 'email'),
      tax_id: optionalString(obj, 'tax_id'),
    };
  },
  getEntityId(_input, output) {
    return output.customer_id;
  },
  handler(ctx, input) {
    assertCrmRoleAllowed(ctx.db, ctx.actorType, ctx.actorId);
    const digits = normalizeEgyptianPhone(input.phone);
    const phoneHmac = computePhoneSearchHmac(digits, ctx.db);
    const phoneLast4 = digits.slice(-4);
    const nowIso = new Date().toISOString();

    const existing = ctx.db
      .prepare('SELECT id FROM customers WHERE phone_search_hmac = ?')
      .get(phoneHmac) as unknown as { id: string } | undefined;

    if (existing) {
      ctx.db
        .prepare(
          `UPDATE customers
           SET name = ?,
               phone_display = ?,
               phone_last4 = ?,
               address = COALESCE(?, address),
               email = COALESCE(?, email),
               tax_id = COALESCE(?, tax_id)
           WHERE id = ?`,
        )
        .run(
          input.name,
          digits,
          phoneLast4,
          input.address ?? null,
          input.email ?? null,
          input.tax_id ?? null,
          existing.id,
        );

      return {
        customer_id: existing.id,
        name: input.name,
        phone_display: digits,
        phone_last4: phoneLast4,
        created: false,
      };
    }

    const customerId = `cust_${crypto.randomUUID()}`;
    ctx.db
      .prepare(
        `INSERT INTO customers (
          id, name, phone_search_hmac, phone_display, phone_last4,
          address, tax_id, email, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        customerId,
        input.name,
        phoneHmac,
        digits,
        phoneLast4,
        input.address ?? null,
        input.tax_id ?? null,
        input.email ?? null,
        nowIso,
      );

    return {
      customer_id: customerId,
      name: input.name,
      phone_display: digits,
      phone_last4: phoneLast4,
      created: true,
    };
  },
});

export const crmCustomerLookupAction = defineAction<CustomerLookupInput, CustomerLookupOutput>({
  name: 'crm.customer.lookup',
  module: 'crm',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['accounting.reports.read'],
  description:
    'NexCRM Plugin: looks up customer(s) by last 4 phone digits, full phone, ID, or name, returning purchase history, VIP tier, loyalty points, and WhatsApp link.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'customer',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'crm.customer.lookup');
    const rawQuery = obj['query'];
    if (rawQuery !== undefined && rawQuery !== null && typeof rawQuery !== 'string') {
      throw new Error('crm.customer.lookup.query must be a string');
    }
    return {
      query: typeof rawQuery === 'string' ? rawQuery.trim() : '',
      whatsapp_message_ar: optionalString(obj, 'whatsapp_message_ar'),
    };
  },
  handler(ctx, input) {
    assertCrmRoleAllowed(ctx.db, ctx.actorType, ctx.actorId);
    const q = (input.query ?? '').trim();
    const digitsOnly = q.replace(/\D+/g, '');

    let rows: CustomerRow[] = [];

    if (!q) {
      rows = ctx.db
        .prepare(
          'SELECT id, name, phone_display, phone_last4, address, email, tax_id FROM customers ORDER BY created_at DESC LIMIT 100',
        )
        .all() as unknown as CustomerRow[];
    } else if (q.startsWith('cust_')) {
      rows = ctx.db
        .prepare(
          'SELECT id, name, phone_display, phone_last4, address, email, tax_id FROM customers WHERE id = ?',
        )
        .all(q) as unknown as CustomerRow[];
    } else if (digitsOnly.length >= 7) {
      const hmac = computePhoneSearchHmac(digitsOnly, ctx.db);
      rows = ctx.db
        .prepare(
          'SELECT id, name, phone_display, phone_last4, address, email, tax_id FROM customers WHERE phone_search_hmac = ?',
        )
        .all(hmac) as unknown as CustomerRow[];
      if (rows.length === 0) {
        rows = ctx.db
          .prepare(
            'SELECT id, name, phone_display, phone_last4, address, email, tax_id FROM customers WHERE phone_display LIKE ? ORDER BY created_at DESC LIMIT 20',
          )
          .all(`%${digitsOnly}%`) as unknown as CustomerRow[];
      }
    } else if (digitsOnly.length === 4 && digitsOnly === q) {
      rows = ctx.db
        .prepare(
          'SELECT id, name, phone_display, phone_last4, address, email, tax_id FROM customers WHERE phone_last4 = ? OR phone_display LIKE ? ORDER BY created_at DESC LIMIT 20',
        )
        .all(digitsOnly, `%${digitsOnly}%`) as unknown as CustomerRow[];
    } else {
      rows = ctx.db
        .prepare(
          'SELECT id, name, phone_display, phone_last4, address, email, tax_id FROM customers WHERE lower(name) LIKE ? OR phone_last4 = ? OR (? <> \'\' AND phone_display LIKE ?) ORDER BY created_at DESC LIMIT 20',
        )
        .all(
          `%${q.toLowerCase()}%`,
          digitsOnly,
          digitsOnly.length >= 3 ? digitsOnly : '',
          `%${digitsOnly}%`,
        ) as unknown as CustomerRow[];
    }

    return {
      matches: rows.map((cust) => hydrateCustomerProfile(ctx.db, cust, input.whatsapp_message_ar)),
    };
  },
});

export interface CustomerListInput {
  query?: string;
  segment?: 'all' | 'vip' | 'dormant' | 'credit';
  branch_id?: string;
  limit: number;
  offset: number;
}

export interface CustomerListRecord extends CustomerDirectorySummary {
  outstanding_balance_piasters: number;
  is_dormant: boolean;
}

export interface CustomerListOutput {
  total_count: number;
  limit: number;
  offset: number;
  customers: CustomerListRecord[];
}

export const crmCustomerListAction = defineAction<CustomerListInput, CustomerListOutput>({
  name: 'crm.customer.list',
  module: 'crm',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['accounting.reports.read'],
  description:
    'NexCRM Plugin: lists customers with VIP status, loyalty points, dormant flag (>30d), and outstanding credit balance using SQL-level filtering (no 500-row truncation).',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'customer',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Optional search string (name, phone, last4, tax_id).' },
      segment: { type: 'string', enum: ['all', 'vip', 'dormant', 'credit'] },
      filter: { type: 'string', enum: ['all', 'vip', 'dormant', 'credit'], description: 'Alias for segment.' },
      branch_id: { type: 'string', description: 'Optional branch filter.' },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
      offset: { type: 'integer', minimum: 0 },
    },
    additionalProperties: false,
  },
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'crm.customer.list');
    const rawSeg = optionalString(obj, 'segment') ?? optionalString(obj, 'filter') ?? 'all';
    if (rawSeg !== 'all' && rawSeg !== 'vip' && rawSeg !== 'dormant' && rawSeg !== 'credit') {
      throw new Error('crm.customer.list.segment must be all, vip, dormant, or credit');
    }
    const rawLimit = typeof obj['limit'] === 'number' ? Math.trunc(obj['limit']) : 100;
    const rawOffset = typeof obj['offset'] === 'number' ? Math.trunc(obj['offset']) : 0;
    return {
      query: optionalString(obj, 'query'),
      segment: rawSeg,
      branch_id: optionalString(obj, 'branch_id'),
      limit: Math.max(1, Math.min(500, Number.isFinite(rawLimit) ? rawLimit : 100)),
      offset: Math.max(0, Number.isFinite(rawOffset) ? rawOffset : 0),
    };
  },
  getEntityId: () => 'customers_list',
  handler(ctx, input) {
    assertCrmRoleAllowed(ctx.db, ctx.actorType, ctx.actorId);
    const result = queryCustomerDirectorySql(ctx.db, {
      query: input.query,
      segment: input.segment,
      branchId: input.branch_id,
      limit: input.limit,
      offset: input.offset,
    });
    return {
      total_count: result.total_count,
      limit: input.limit,
      offset: input.offset,
      customers: result.rows,
    };
  },
});

export interface CustomerUpdateInput {
  customer_id: string;
  name?: string;
  phone?: string;
  address?: string;
  email?: string;
  tax_id?: string;
}

export interface CustomerUpdateOutput {
  customer_id: string;
  name: string;
  phone_display: string;
  phone_last4: string;
  address: string | null;
  email: string | null;
  tax_id: string | null;
}

export const crmCustomerUpdateAction = defineAction<CustomerUpdateInput, CustomerUpdateOutput>({
  name: 'crm.customer.update',
  module: 'crm',
  permissionCode: 'pos.order.create',
  additionalPermissionCodes: ['accounting.reports.read'],
  description:
    'NexCRM Plugin: updates an existing customer profile (name, phone, address, email, tax_id) with HMAC re-indexing.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'customer',
  inputSchema: {
    type: 'object',
    properties: {
      customer_id: { type: 'string', description: 'Target customer ID (cust_...).' },
      name: { type: 'string' },
      phone: { type: 'string' },
      address: { type: 'string' },
      email: { type: 'string' },
      tax_id: { type: 'string' },
    },
    required: ['customer_id'],
    additionalProperties: false,
  },
  validate(raw) {
    const obj = asRecord(raw, 'crm.customer.update');
    return {
      customer_id: requireString(obj, 'customer_id', 'crm.customer.update'),
      name: optionalString(obj, 'name'),
      phone: optionalString(obj, 'phone'),
      address: optionalString(obj, 'address'),
      email: optionalString(obj, 'email'),
      tax_id: optionalString(obj, 'tax_id'),
    };
  },
  getEntityId: (input) => input.customer_id,
  handler(ctx, input) {
    assertCrmRoleAllowed(ctx.db, ctx.actorType, ctx.actorId);
    const current = ctx.db
      .prepare(
        'SELECT id, name, phone_display, phone_last4, phone_search_hmac, address, email, tax_id FROM customers WHERE id = ?',
      )
      .get(input.customer_id) as
      | {
          id: string;
          name: string;
          phone_display: string;
          phone_last4: string;
          phone_search_hmac: string;
          address: string | null;
          email: string | null;
          tax_id: string | null;
        }
      | undefined;
    if (!current) {
      throw new Error(`CUSTOMER_NOT_FOUND: '${input.customer_id}'`);
    }

    const nextName = input.name ?? current.name;
    let nextPhoneDisplay = current.phone_display;
    let nextPhoneLast4 = current.phone_last4;
    let nextHmac = current.phone_search_hmac;

    if (input.phone !== undefined) {
      const digits = normalizeEgyptianPhone(input.phone);
      const hmac = computePhoneSearchHmac(digits, ctx.db);
      const dup = ctx.db
        .prepare('SELECT id FROM customers WHERE phone_search_hmac = ? AND id != ?')
        .get(hmac, current.id) as { id: string } | undefined;
      if (dup) {
        throw new Error(`PHONE_ALREADY_EXISTS: phone already linked to customer '${dup.id}'`);
      }
      nextPhoneDisplay = digits;
      nextPhoneLast4 = digits.slice(-4);
      nextHmac = hmac;
    }

    const nextAddress = input.address !== undefined ? input.address : current.address;
    const nextEmail = input.email !== undefined ? input.email : current.email;
    const nextTaxId = input.tax_id !== undefined ? input.tax_id : current.tax_id;

    if (!ctx.dryRun) {
      ctx.db
        .prepare(
          `UPDATE customers
           SET name = ?, phone_search_hmac = ?, phone_display = ?, phone_last4 = ?,
               address = ?, email = ?, tax_id = ?
           WHERE id = ?`,
        )
        .run(
          nextName,
          nextHmac,
          nextPhoneDisplay,
          nextPhoneLast4,
          nextAddress,
          nextEmail,
          nextTaxId,
          current.id,
        );
    }

    return {
      customer_id: current.id,
      name: nextName,
      phone_display: nextPhoneDisplay,
      phone_last4: nextPhoneLast4,
      address: nextAddress,
      email: nextEmail,
      tax_id: nextTaxId,
    };
  },
});

export interface CustomerOrdersInput {
  customer_id: string;
  branch_id?: string;
  limit: number;
}

export interface CustomerOrdersOutput {
  customer_id: string;
  orders: Array<{
    id: string;
    branch_id: string;
    order_number: string;
    order_type: string;
    status: string;
    total_piasters: number;
    discount_piasters: number;
    tax_piasters: number;
    created_at: string;
    completed_at: string | null;
  }>;
}

export const crmCustomerOrdersAction = defineAction<CustomerOrdersInput, CustomerOrdersOutput>({
  name: 'crm.customer.orders',
  module: 'crm',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['accounting.reports.read'],
  description: 'NexCRM Plugin: lists customer purchase orders scoped optionally by branch.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'customer',
  validate(raw) {
    const obj = asRecord(raw, 'crm.customer.orders');
    const rawLimit = typeof obj['limit'] === 'number' ? Math.trunc(obj['limit']) : 50;
    return {
      customer_id: requireString(obj, 'customer_id', 'crm.customer.orders'),
      branch_id: optionalString(obj, 'branch_id'),
      limit: Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? rawLimit : 50)),
    };
  },
  getEntityId: (input) => input.customer_id,
  handler(ctx, input) {
    assertCrmRoleAllowed(ctx.db, ctx.actorType, ctx.actorId);
    const exists = ctx.db
      .prepare('SELECT id FROM customers WHERE id = ?')
      .get(input.customer_id) as { id: string } | undefined;
    if (!exists) {
      throw new Error(`CUSTOMER_NOT_FOUND: '${input.customer_id}'`);
    }

    const orders = (
      input.branch_id
        ? ctx.db
            .prepare(
              `SELECT id, branch_id, order_number, order_type, status, total_piasters,
                      discount_piasters, tax_piasters, created_at, completed_at
               FROM orders
               WHERE customer_id = ? AND branch_id = ?
               ORDER BY created_at DESC, rowid DESC
               LIMIT ?`,
            )
            .all(input.customer_id, input.branch_id, input.limit)
        : ctx.db
            .prepare(
              `SELECT id, branch_id, order_number, order_type, status, total_piasters,
                      discount_piasters, tax_piasters, created_at, completed_at
               FROM orders
               WHERE customer_id = ?
               ORDER BY created_at DESC, rowid DESC
               LIMIT ?`,
            )
            .all(input.customer_id, input.limit)
    ) as unknown as CustomerOrdersOutput['orders'];

    return {
      customer_id: input.customer_id,
      orders,
    };
  },
});
