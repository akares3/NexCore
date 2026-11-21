import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { defineAction } from '@nexcore/core';

const PHONE_HMAC_SALT = 'nexcore-crm-phone-hmac-v1';
const VIP_SPEND_THRESHOLD_PIASTERS = 200_000; // 2,000 EGP
const VIP_ORDERS_THRESHOLD = 5;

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

export function computePhoneSearchHmac(normalizedDigits: string): string {
  return crypto.createHmac('sha256', PHONE_HMAC_SALT).update(normalizedDigits).digest('hex');
}

export function buildWhatsAppLink(phoneDisplay: string, messageAr: string): string {
  const digits = phoneDisplay.replace(/\D+/g, '');
  const intl = digits.startsWith('0') ? `2${digits}` : digits.startsWith('20') ? digits : `20${digits}`;
  return `https://wa.me/${intl}?text=${encodeURIComponent(messageAr)}`;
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
  query: string;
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

export interface CustomerProfileView {
  customer_id: string;
  name: string;
  phone_display: string;
  phone_last4: string;
  address: string | null;
  email: string | null;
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

  let completedCount = 0;
  let refundedCount = 0;
  let totalSpentPiasters = 0;

  for (const ord of orders) {
    if (ord.status === 'completed' || ord.status === 'out_with_courier') {
      completedCount += 1;
      totalSpentPiasters += ord.total_piasters;
    } else if (ord.status === 'refunded') {
      refundedCount += 1;
    }
  }

  // 1 loyalty point per 10 EGP (1,000 piasters) spent
  const loyaltyPoints = Math.floor(totalSpentPiasters / 1000);
  const isVip =
    totalSpentPiasters >= VIP_SPEND_THRESHOLD_PIASTERS || completedCount >= VIP_ORDERS_THRESHOLD;
  const lastOrderAt = orders[0]?.created_at ?? null;
  const defaultMsg =
    customMessageAr ??
    `أهلاً ${cust.name}، شكراً لتعاملك معانا! رصيد نقاطك الحالي: ${loyaltyPoints} نقطة.`;

  return {
    customer_id: cust.id,
    name: cust.name,
    phone_display: cust.phone_display,
    phone_last4: cust.phone_last4,
    address: cust.address,
    email: cust.email,
    orders_count: completedCount,
    refunded_orders_count: refundedCount,
    total_spent_piasters: totalSpentPiasters,
    loyalty_points: loyaltyPoints,
    is_vip: isVip,
    last_order_at: lastOrderAt,
    whatsapp_url: buildWhatsAppLink(cust.phone_display, defaultMsg),
    recent_orders: orders.slice(0, 10),
  };
}

export const crmCustomerUpsertAction = defineAction<CustomerUpsertInput, CustomerUpsertOutput>({
  name: 'crm.customer.upsert',
  module: 'pos',
  permissionCode: 'pos.order.create',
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
    const digits = normalizeEgyptianPhone(input.phone);
    const phoneHmac = computePhoneSearchHmac(digits);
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
  module: 'pos',
  permissionCode: 'pos.order.read',
  description:
    'NexCRM Plugin: looks up customer(s) by last 4 phone digits, full phone, ID, or name, returning purchase history, VIP tier, loyalty points, and WhatsApp link.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'customer',
  validate(raw) {
    const obj = asRecord(raw, 'crm.customer.lookup');
    return {
      query: requireString(obj, 'query', 'crm.customer.lookup'),
      whatsapp_message_ar: optionalString(obj, 'whatsapp_message_ar'),
    };
  },
  handler(ctx, input) {
    const q = input.query.trim();
    const digitsOnly = q.replace(/\D+/g, '');

    let rows: CustomerRow[] = [];

    if (q.startsWith('cust_')) {
      rows = ctx.db
        .prepare(
          'SELECT id, name, phone_display, phone_last4, address, email FROM customers WHERE id = ?',
        )
        .all(q) as unknown as CustomerRow[];
    } else if (digitsOnly.length >= 7) {
      const hmac = computePhoneSearchHmac(digitsOnly);
      rows = ctx.db
        .prepare(
          'SELECT id, name, phone_display, phone_last4, address, email FROM customers WHERE phone_search_hmac = ?',
        )
        .all(hmac) as unknown as CustomerRow[];
    } else if (digitsOnly.length === 4 && digitsOnly === q) {
      rows = ctx.db
        .prepare(
          'SELECT id, name, phone_display, phone_last4, address, email FROM customers WHERE phone_last4 = ? ORDER BY created_at DESC LIMIT 20',
        )
        .all(digitsOnly) as unknown as CustomerRow[];
    } else {
      rows = ctx.db
        .prepare(
          'SELECT id, name, phone_display, phone_last4, address, email FROM customers WHERE lower(name) LIKE ? OR phone_last4 = ? ORDER BY created_at DESC LIMIT 20',
        )
        .all(`%${q.toLowerCase()}%`, digitsOnly) as unknown as CustomerRow[];
    }

    return {
      matches: rows.map((cust) => hydrateCustomerProfile(ctx.db, cust, input.whatsapp_message_ar)),
    };
  },
});
