import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import {
  executeRegisteredAction,
  verifyPinOrPassword,
} from '@nexcore/core';
import { openDatabase } from '@nexcore/database';
import type { StockTransferRecord } from '@nexcore/inventory';
import {
  AgentAutoConnector,
  LocalAgentScanner,
  NexPilotPluginCreator,
  type PluginCreatorRequest,
} from '@nexcore/nexpilot';
import {
  LocalDeveloperPinProvider,
  NexCorePluginHarness,
  NexCorePluginManager,
  approveAndExecuteProposal,
  createDryRunProposal,
  listCustomerSummaries,
  listProposals,
  rejectProposal,
  type ExternalPluginManifest,
  type PluginEntitlementProvider,
  type VerticalPresetName,
} from '@nexcore/plugin-harness';
import {
  CloudSyncEngine,
  InMemoryCloudSyncTransport,
  captureBranchOperationsToSyncOutbox,
  captureBranchStockToSyncOutbox,
  computeCloudBranchStockMatrix,
  computeCloudOwnerBranchSummary,
  computeLocalOwnerBranchSummary,
  verifyBranchStockMatrixParity,
  verifyOwnerDashboardParity,
} from '@nexcore/sync-engine';
import { seedCairoDemoDatabase, seedFreshCompanyDatabase } from './demo-seed.js';
import {
  InMemorySessionStore,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  extractClientIp,
} from './session-store.js';

const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 MiB
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours

class HttpError extends Error {
  public readonly statusCode: number;

  public constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

export interface WebShellServerOptions {
  db: DatabaseSync;
  dbPath?: string;
  backupDir?: string;
  host?: string;
  port?: number;
  defaultBranchId?: string;
  defaultDeviceId?: string;
  publicDir?: string;
  sessionStore?: InMemorySessionStore;
  onResetDatabase?: (mode: 'empty' | 'demo', orgName?: string, branchName?: string) => DatabaseSync;
  enforceDeveloperPin?: boolean;
  developerPinProvider?: PluginEntitlementProvider;
  allowLegacyTestBypass?: boolean;
  pluginsDir?: string;
  pluginManager?: NexCorePluginManager;
  agentScanner?: LocalAgentScanner;
  autoConnector?: AgentAutoConnector;
  pluginCreator?: NexPilotPluginCreator;
}

export interface RunningWebShellServer {
  host: string;
  port: number;
  url: string;
  getDb: () => DatabaseSync;
  close: () => Promise<void>;
}

function isPluginActiveForBranch(
  pluginManager: NexCorePluginManager,
  db: DatabaseSync,
  branchId: string,
  pluginId: string,
): boolean {
  const entry = pluginManager.listCatalogWithStatus(db, branchId).find((c) => c.id === pluginId);
  if (!entry) {
    return false;
  }
  return (
    entry.is_installed &&
    !entry.is_removed &&
    entry.availability !== 'coming_soon' &&
    entry.is_enabled
  );
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function defaultPublicDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const direct = path.resolve(path.dirname(currentFile), 'public');
  if (fs.existsSync(path.join(direct, 'index.html'))) {
    return direct;
  }
  const distSibling = path.resolve(path.dirname(currentFile), '../dist/public');
  if (fs.existsSync(path.join(distSibling, 'index.html'))) {
    return distSibling;
  }
  return path.resolve(path.dirname(currentFile), '../public');
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string | string[]>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders ?? {}),
  });
  res.end(payload);
}

function sendStaticFile(res: http.ServerResponse, filePath: string): void {
  const ext = path.extname(filePath).toLowerCase();
  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': MIME_BY_EXT[ext] ?? 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
  });
  res.end(data);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE: حجم الطلب يتجاوز الحد الأقصى 1 ميجابايت');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'INVALID_JSON: صيغة البيانات غير صالحة');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request JSON body must be an object');
  }
  return parsed as Record<string, unknown>;
}

function sanitizeFilenameSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function requireRole(roleCode: string, allowedRoles: readonly string[]): void {
  if (!allowedRoles.includes(roleCode)) {
    throw new HttpError(403, 'FORBIDDEN: ليس لديك صلاحية تنفيذ هذا الإجراء');
  }
}

function mapErrorToHttpStatus(message: string): number {
  if (message.includes('UNAUTHENTICATED')) {
    return 401;
  }
  if (
    message.includes('FORBIDDEN') ||
    message.includes('RBAC_DENIED') ||
    message.includes('DEVELOPER_PIN_REQUIRED') ||
    message.includes('DEVELOPER_PIN_LOCKED_OUT') ||
    message.includes('INVALID_DEVELOPER_PIN') ||
    message.includes('APPROVER_ROLE_FORBIDDEN') ||
    message.includes('REVIEWER_ROLE_FORBIDDEN') ||
    message.includes('APPROVER_PIN_INVALID') ||
    message.includes('OWNER_PIN_INVALID') ||
    message.includes('MANAGER_PIN_INVALID') ||
    message.includes('MANAGER_PIN_REQUIRED')
  ) {
    return 403;
  }
  if (
    message.includes('NOT_FOUND') ||
    message.includes('PROPOSAL_NOT_FOUND') ||
    message.includes('PLUGIN_NOT_FOUND')
  ) {
    return 404;
  }
  if (message.includes('TOO_MANY_ATTEMPTS') || message.includes('RATE_LIMIT')) {
    return 429;
  }
  if (message.includes('PAYLOAD_TOO_LARGE')) {
    return 413;
  }
  if (
    message.includes('duplicate') ||
    message.includes('ALREADY_EXISTS') ||
    message.includes('ALREADY_OPEN') ||
    message.includes('PROPOSAL_NOT_PENDING') ||
    message.includes('PLUGIN_HAS_ACTIVE_DEPENDENTS') ||
    message.includes('PLUGIN_DEPENDENCY_DISABLED') ||
    message.includes('PERIOD_ALREADY_CLOSED') ||
    message.includes('CLOSED_PERIOD') ||
    message.includes('SQLITE_CONSTRAINT')
  ) {
    return 409;
  }
  return 400;
}

function parseDataMode(db: DatabaseSync): 'demo' | 'fresh' {
  const row = db
    .prepare("SELECT value_json FROM settings WHERE key = 'app:data_mode'")
    .get() as unknown as { value_json: string } | undefined;
  if (row) {
    try {
      const parsed = JSON.parse(row.value_json) as { mode?: unknown };
      if (parsed.mode === 'fresh') return 'fresh';
      if (parsed.mode === 'demo') return 'demo';
    } catch {
      // fall through
    }
  }
  const demoMarker = db
    .prepare("SELECT key FROM settings WHERE key = 'demo:cairo_studio_seeded_v1'")
    .get() as unknown as { key: string } | undefined;
  return demoMarker ? 'demo' : 'fresh';
}

function resolveEffectiveBranchId(db: DatabaseSync, requestedBranchId: string): string {
  const exists = db
    .prepare('SELECT id FROM branches WHERE id = ? AND is_active = 1')
    .get(requestedBranchId) as { id: string } | undefined;
  if (exists) {
    return exists.id;
  }
  const first = db
    .prepare('SELECT id FROM branches WHERE is_active = 1 ORDER BY is_local_server DESC, created_at ASC LIMIT 1')
    .get() as { id: string } | undefined;
  return first?.id ?? requestedBranchId;
}

function resolveBranchDeviceId(db: DatabaseSync, branchId: string, fallbackDeviceId: string): string {
  const dev = db
    .prepare('SELECT id FROM devices WHERE branch_id = ? AND is_active = 1 ORDER BY created_at ASC LIMIT 1')
    .get(branchId) as { id: string } | undefined;
  return dev?.id ?? fallbackDeviceId;
}

function verifyManagerPinIfProvided(
  db: DatabaseSync,
  overrideByUserId: string | undefined,
  managerPin: string | undefined,
  deviceId: string,
): { ok: true } | { ok: false; status: number; error: string } {
  if (!overrideByUserId) {
    return { ok: true };
  }
  const overrideUser = db
    .prepare(
      `SELECT u.id, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND u.is_active = 1`,
    )
    .get(overrideByUserId) as { id: string; role_code: string } | undefined;
  if (!overrideUser || (overrideUser.role_code !== 'owner' && overrideUser.role_code !== 'manager')) {
    return {
      ok: false,
      status: 403,
      error: 'OVERRIDE_ROLE_FORBIDDEN: يتطلب صلاحية مدير أو مالك للاعتماد',
    };
  }
  if (!managerPin) {
    return { ok: false, status: 403, error: 'MANAGER_PIN_REQUIRED' };
  }
  const pinRes = executeRegisteredAction(
    'core.auth.verifyPin',
    { user_id: overrideByUserId, pin_code: managerPin, device_id: deviceId },
    {
      db,
      actorType: 'system',
      deviceId,
      idempotencyKey: `web_override_pin_${crypto.randomUUID()}`,
    },
  ).data as { authenticated: boolean };
  if (!pinRes.authenticated) {
    return { ok: false, status: 403, error: 'MANAGER_PIN_INVALID: رقم موافقة المدير خطأ' };
  }
  return { ok: true };
}

function buildPublicLoginInfo(
  db: DatabaseSync,
  requestedBranchId: string,
): Record<string, unknown> {
  const branchId = resolveEffectiveBranchId(db, requestedBranchId);
  const org = db
    .prepare('SELECT name FROM organizations LIMIT 1')
    .get() as unknown as { name: string } | undefined;

  const users = db
    .prepare(
      `SELECT u.id, u.name, u.branch_id, r.code AS role_code, r.name AS role_name
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.is_active = 1 AND r.code <> 'ai_agent'
       ORDER BY CASE r.code WHEN 'cashier' THEN 1 WHEN 'manager' THEN 2 WHEN 'owner' THEN 3 ELSE 4 END, u.name ASC`,
    )
    .all() as unknown as Array<{
    id: string;
    name: string;
    branch_id: string | null;
    role_code: string;
    role_name: string;
  }>;

  return {
    organization: { name: org?.name ?? 'NexSolutions' },
    data_mode: parseDataMode(db),
    active_branch_id: branchId,
    users,
  };
}

function buildBootstrapState(
  db: DatabaseSync,
  harness: NexCorePluginHarness,
  requestedBranchId: string,
  pluginManager?: NexCorePluginManager,
): Record<string, unknown> {
  const branchId = resolveEffectiveBranchId(db, requestedBranchId);

  const org = db
    .prepare('SELECT id, name, default_currency FROM organizations LIMIT 1')
    .get() as unknown as { id: string; name: string; default_currency: string } | undefined;

  const branches = db
    .prepare(
      `SELECT b.id, b.code, b.name, b.address, b.phone, b.is_local_server,
              b.drawer_expense_max_piasters, b.cashier_max_shift_discount_piasters,
              COALESCE(
                (SELECT id FROM branch_tax_policies tp WHERE tp.branch_id = b.id ORDER BY policy_version DESC LIMIT 1),
                'tax_policy_br1_v1'
              ) AS tax_policy_id
       FROM branches b
       WHERE b.is_active = 1
       ORDER BY b.is_local_server DESC, b.name ASC`,
    )
    .all() as unknown as Array<{
    id: string;
    code: string;
    name: string;
    address: string | null;
    phone: string | null;
    is_local_server: number;
    drawer_expense_max_piasters: number;
    cashier_max_shift_discount_piasters: number;
    tax_policy_id: string;
  }>;

  const warehouses = db
    .prepare(
      `SELECT w.id, w.branch_id, w.name, b.name AS branch_name, w.is_default_prep_warehouse
       FROM warehouses w
       JOIN branches b ON b.id = w.branch_id
       WHERE w.is_active = 1
       ORDER BY w.is_default_prep_warehouse ASC, b.name ASC, w.name ASC`,
    )
    .all() as unknown as Array<{
    id: string;
    branch_id: string;
    name: string;
    branch_name: string;
    is_default_prep_warehouse: number;
  }>;

  const devices = db
    .prepare(
      `SELECT id, branch_id, code, name, device_type
       FROM devices
       WHERE is_active = 1
       ORDER BY created_at ASC`,
    )
    .all() as unknown as Array<{
    id: string;
    branch_id: string;
    code: string;
    name: string;
    device_type: string;
  }>;

  const categories = db
    .prepare('SELECT id, name, sort_order FROM categories ORDER BY sort_order ASC, name ASC')
    .all() as unknown as Array<{ id: string; name: string; sort_order: number }>;

  const matrixResult = executeRegisteredAction(
    'inventory.stock.branchMatrix',
    {},
    { db, actorType: 'system' },
  ).data as {
    warehouses: Array<{
      warehouse_id: string;
      warehouse_name: string;
      branch_id: string;
      branch_name: string;
    }>;
    items: Array<{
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
      by_warehouse: Array<{
        warehouse_id: string;
        warehouse_name: string;
        branch_id: string;
        branch_name: string;
        on_hand_base_units: number;
        in_transit_in_base_units: number;
        is_low_stock: boolean;
      }>;
    }>;
    low_stock_item_count: number;
    in_transit_transfers_count: number;
  };

  const itemMetadataRows = db
    .prepare(
      `SELECT i.id, i.item_type, i.prep_station, i.vat_applicable, i.auto_86_on_zero_stock,
              COALESCE(ia.is_available, 1) AS is_available,
              ia.reason AS availability_reason
       FROM items i
       LEFT JOIN item_availability ia ON ia.item_id = i.id AND ia.branch_id = ?
       WHERE i.is_active = 1`,
    )
    .all(branchId) as unknown as Array<{
    id: string;
    item_type: string;
    prep_station: string;
    vat_applicable: number;
    auto_86_on_zero_stock: number;
    is_available: number;
    availability_reason: string | null;
  }>;

  const metaByItemId: Record<
    string,
    {
      item_type: string;
      prep_station: string;
      vat_applicable: number;
      auto_86_on_zero_stock: number;
      is_available: boolean;
      availability_reason: string | null;
    }
  > = {};
  for (const m of itemMetadataRows) {
    metaByItemId[m.id] = {
      item_type: m.item_type,
      prep_station: m.prep_station,
      vat_applicable: m.vat_applicable,
      auto_86_on_zero_stock: m.auto_86_on_zero_stock,
      is_available: m.is_available === 1,
      availability_reason: m.availability_reason,
    };
  }

  const swatchRows = db
    .prepare("SELECT key, value_json FROM settings WHERE key LIKE 'item_swatch:%'")
    .all() as unknown as Array<{ key: string; value_json: string }>;
  const itemSwatches: Record<string, string> = {};
  for (const s of swatchRows) {
    const itemId = s.key.slice('item_swatch:'.length);
    try {
      const parsed = JSON.parse(s.value_json) as { color?: unknown };
      if (typeof parsed.color === 'string') {
        itemSwatches[itemId] = parsed.color;
      }
    } catch {
      // ignore invalid swatch json
    }
  }

  const openShift = db
    .prepare(
      `SELECT s.id, s.branch_id, s.device_id, s.cashier_user_id, u.name AS cashier_name,
              s.tax_policy_id, s.status, s.opened_at, s.opening_float_piasters
       FROM shifts s
       JOIN users u ON u.id = s.cashier_user_id
       WHERE s.branch_id = ? AND s.status = 'open'
       ORDER BY s.opened_at DESC
       LIMIT 1`,
    )
    .get(branchId) as unknown as
    | {
        id: string;
        branch_id: string;
        device_id: string;
        cashier_user_id: string;
        cashier_name: string;
        tax_policy_id: string;
        status: string;
        opened_at: string;
        opening_float_piasters: number;
      }
    | undefined;

  const tables = db
    .prepare(
      `SELECT id, branch_id, table_code, section_name, capacity, status, current_order_id
       FROM dining_tables
       WHERE branch_id = ?
       ORDER BY table_code ASC`,
    )
    .all(branchId) as unknown as Array<{
    id: string;
    branch_id: string;
    table_code: string;
    section_name: string;
    capacity: number;
    status: string;
    current_order_id: string | null;
  }>;

  // Never expose pin hashes
  const users = db
    .prepare(
      `SELECT u.id, u.name, u.branch_id, u.role_id, r.code AS role_code, r.name AS role_name, r.max_order_discount_bps
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.is_active = 1 AND r.code <> 'ai_agent'
       ORDER BY CASE r.code WHEN 'cashier' THEN 1 WHEN 'manager' THEN 2 WHEN 'owner' THEN 3 ELSE 4 END, u.name ASC`,
    )
    .all() as unknown as Array<{
    id: string;
    name: string;
    branch_id: string | null;
    role_id: string;
    role_code: string;
    role_name: string;
    max_order_discount_bps: number;
  }>;

  const roles = db
    .prepare(
      `SELECT id, code, name, max_order_discount_bps
       FROM roles
       WHERE code <> 'ai_agent'
       ORDER BY CASE code WHEN 'owner' THEN 1 WHEN 'manager' THEN 2 WHEN 'accountant' THEN 3 WHEN 'cashier' THEN 4 ELSE 5 END`,
    )
    .all() as unknown as Array<{
    id: string;
    code: string;
    name: string;
    max_order_discount_bps: number;
  }>;

  const suppliers = db
    .prepare('SELECT id, name, phone, tax_id, payment_terms FROM suppliers WHERE is_active = 1 ORDER BY name ASC')
    .all() as unknown as Array<{
    id: string;
    name: string;
    phone: string | null;
    tax_id: string | null;
    payment_terms: string | null;
  }>;

  const expenseCategories = db
    .prepare(
      `SELECT ec.id, ec.name, ec.account_id, a.code AS account_code, a.name AS account_name
       FROM expense_categories ec
       JOIN accounts a ON a.id = ec.account_id
       WHERE ec.is_active = 1
       ORDER BY ec.name ASC`,
    )
    .all() as unknown as Array<{
    id: string;
    name: string;
    account_id: string;
    account_code: string;
    account_name: string;
  }>;

  const accounts = db
    .prepare(
      `SELECT id, code, name, account_type, system_role
       FROM accounts
       WHERE is_active = 1
       ORDER BY code ASC`,
    )
    .all() as unknown as Array<{
    id: string;
    code: string;
    name: string;
    account_type: string;
    system_role: string | null;
  }>;

  const plugins = harness.listPlugins(db, branchId);
  const uiSlots = harness.getActiveUiSlots(db, branchId);
  const kitchenEnabled = harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexkitchen');
  const cashPlugin = plugins.find((p) => p.manifest.id === 'nexcore.plugin.nexcash');
  const rawMode = cashPlugin?.config['mode'];
  const activePreset: VerticalPresetName =
    rawMode === 'fnb' || rawMode === 'hybrid' || rawMode === 'retail'
      ? rawMode
      : kitchenEnabled
        ? 'fnb'
        : 'retail';

  const transferRows = db
    .prepare("SELECT value_json FROM settings WHERE key LIKE 'stock_transfer:%' ORDER BY updated_at DESC")
    .all() as unknown as Array<{ value_json: string }>;
  const transfers = transferRows.map((r) => JSON.parse(r.value_json) as StockTransferRecord);

  const proposals = listProposals(db, { branchId });

  const purchasesCnt = Number(
    (
      db.prepare("SELECT COUNT(*) AS cnt FROM purchase_invoices WHERE status <> 'reversed'").get() as
        | { cnt: number }
        | undefined
    )?.cnt ?? 0,
  );
  const ordersCnt = Number(
    (
      db.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE status = 'completed'").get() as
        | { cnt: number }
        | undefined
    )?.cnt ?? 0,
  );
  const customersCnt = Number(
    (db.prepare('SELECT COUNT(*) AS cnt FROM customers').get() as { cnt: number } | undefined)?.cnt ??
      0,
  );

  return {
    organization: org ?? { id: 'org_default', name: 'NexSolutions', default_currency: 'EGP' },
    data_mode: parseDataMode(db),
    active_branch_id: branchId,
    branches,
    warehouses,
    devices,
    categories,
    stock_matrix: matrixResult,
    item_metadata: metaByItemId,
    item_swatches: itemSwatches,
    open_shift: openShift ?? null,
    tables,
    users,
    roles,
    suppliers,
    expense_categories: expenseCategories,
    accounts,
    plugins,
    catalog: pluginManager ? pluginManager.listCatalogWithStatus(db, branchId) : [],
    ui_slots: uiSlots,
    active_preset: activePreset,
    transfers,
    proposals,
    setup_progress: {
      branches_count: branches.length,
      warehouses_count: warehouses.length,
      suppliers_count: suppliers.length,
      items_count: matrixResult.items.length,
      purchases_count: purchasesCnt,
      orders_count: ordersCnt,
      customers_count: customersCnt,
      has_open_shift: Boolean(openShift),
    },
  };
}

type DocumentContextType = 'order' | 'purchase' | 'transfer' | 'journal_entry' | 'customer';
type ContextTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

interface DocumentConnection {
  type: string;
  id: string;
  label_ar: string;
  route: string;
  badge?: string;
  tone?: ContextTone;
}

interface DocumentTimelineItem {
  id: string;
  timestamp: string;
  title_ar: string;
  detail_ar?: string;
  actor_name: string;
  override_by_name?: string;
  kind: string;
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

const ACCOUNTING_VIEW_ROLES = ['owner', 'manager', 'accountant'] as const;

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

function formatAuditTitleAr(actionName: string): string {
  return AUDIT_ACTION_LABELS_AR[actionName] ?? `إجراء نظام: ${actionName}`;
}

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
      title_ar: formatAuditTitleAr(row.action_name),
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
): {
  ok: true;
  doc_type: DocumentContextType;
  doc_id: string;
  connections: DocumentConnection[];
  timeline: DocumentTimelineItem[];
} {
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

function buildDocumentContext(
  db: DatabaseSync,
  docTypeRaw: string,
  docId: string,
  roleCode: string,
): ReturnType<typeof finalizeDocumentContext> {
  if (
    docTypeRaw !== 'order' &&
    docTypeRaw !== 'purchase' &&
    docTypeRaw !== 'transfer' &&
    docTypeRaw !== 'journal_entry' &&
    docTypeRaw !== 'customer'
  ) {
    throw new HttpError(400, 'INVALID_DOC_TYPE');
  }

  const docType: DocumentContextType = docTypeRaw;
  if (docType === 'purchase' || docType === 'journal_entry') {
    try {
      requireRole(roleCode, ACCOUNTING_VIEW_ROLES);
    } catch {
      throw new HttpError(403, 'RBAC_DENIED: FORBIDDEN — ليس لديك صلاحية عرض هذا المستند');
    }
  }
  const canViewAccounting = (ACCOUNTING_VIEW_ROLES as readonly string[]).includes(roleCode);

  if (docType === 'order') {
    const order = db
      .prepare(
        `SELECT o.id, o.shift_id, o.order_number, o.order_type, o.status,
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
      throw new HttpError(404, 'DOCUMENT_NOT_FOUND');
    }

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
        `SELECT pi.id, pi.invoice_number, pi.invoice_date, pi.status, pi.supplier_id,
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
      throw new HttpError(404, 'DOCUMENT_NOT_FOUND');
    }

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
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(`stock_transfer:${docId}`) as unknown as { value_json: string } | undefined;

    if (!settingRow) {
      throw new HttpError(404, 'DOCUMENT_NOT_FOUND');
    }

    const transfer = JSON.parse(settingRow.value_json) as StockTransferRecord;
    const whRows = db
      .prepare('SELECT id, name FROM warehouses WHERE id IN (?, ?)')
      .all(transfer.from_warehouse_id, transfer.to_warehouse_id) as unknown as Array<{
      id: string;
      name: string;
    }>;
    const whNames = new Map(whRows.map((w) => [w.id, w.name]));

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
           WHERE (reference_type = 'stock_transfer' AND reference_id = ?)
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
          label_ar: `قيد فرق تحويل ${je.entry_number}`,
          route: '/accounting',
          badge: je.entry_date,
          tone: 'info',
        });
      }
    }

    const actorNames = resolveUserNamesByIds(db, [
      transfer.dispatched_by ?? '',
      transfer.received_by ?? '',
    ]);

    const auditPairs: Array<{ entityTypes: readonly string[]; entityIds: readonly string[] }> = [
      { entityTypes: ['stock_transfer'], entityIds: [docId] },
    ];
    if (canViewAccounting && jeIds.length > 0) {
      auditPairs.push({ entityTypes: ['journal_entry'], entityIds: jeIds });
    }

    const timeline: DocumentTimelineItem[] = [
      ...buildAuditTimelineItems(queryAuditLogsForEntities(db, auditPairs), canViewAccounting),
      {
        id: `lifecycle_transfer_dispatch_${docId}`,
        timestamp: transfer.dispatched_at,
        title_ar: 'صرف شحنة التحويل المخزني',
        ...(transfer.notes ? { detail_ar: transfer.notes } : {}),
        actor_name:
          (transfer.dispatched_by ? actorNames.get(transfer.dispatched_by) : undefined) ?? 'مسؤول المخزن',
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
          (transfer.received_by ? actorNames.get(transfer.received_by) : undefined) ?? 'مسؤول المخزن',
        kind: 'lifecycle',
      });
    }

    return finalizeDocumentContext('transfer', docId, connections, timeline);
  }

  if (docType === 'journal_entry') {
    const je = db
      .prepare(
        `SELECT je.id, je.entry_number, je.entry_date, je.description, je.reference_type,
                je.reference_id, je.reversal_of_entry_id, je.created_by, je.created_at,
                u.name AS created_by_name
         FROM journal_entries je
         LEFT JOIN users u ON u.id = je.created_by
         WHERE je.id = ?`,
      )
      .get(docId) as unknown as
      | {
          id: string;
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
      throw new HttpError(404, 'DOCUMENT_NOT_FOUND');
    }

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
        label_ar: `طلب مبيعات مرتبط`,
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
        label_ar: `فاتورة شراء مرتبطة`,
        route: `/purchases/${je.reference_id}`,
        badge: je.reference_type,
        tone: 'info',
      });
    } else if (je.reference_type === 'stock_transfer') {
      connections.push({
        type: 'transfer',
        id: je.reference_id,
        label_ar: `تحويل مخزني مرتبط`,
        route: '/stock',
        badge: 'تحويل',
        tone: 'info',
      });
    }

    if (je.reversal_of_entry_id) {
      connections.push({
        type: 'journal_entry',
        id: je.reversal_of_entry_id,
        label_ar: `عكس القيد الأصلي`,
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
    throw new HttpError(404, 'DOCUMENT_NOT_FOUND');
  }

  const customerOrders = db
    .prepare(
      `SELECT o.id, o.order_number, o.status, o.total_piasters, o.amount_due_piasters,
              o.created_at, o.completed_at, u.name AS cashier_name
       FROM orders o
       LEFT JOIN users u ON u.id = o.created_by
       WHERE o.customer_id = ?
       ORDER BY o.created_at DESC, o.rowid DESC
       LIMIT 20`,
    )
    .all(customer.id) as unknown as Array<{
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
}

/**
 * Starts the local NexSolutions Web Shell HTTP server backed by SQLite, Plugin Harness, and Cloud Sync Engine.
 */
export async function startWebShellServer(
  options: WebShellServerOptions,
): Promise<RunningWebShellServer> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4170;
  const defaultBranchId = options.defaultBranchId ?? 'branch_br1';
  const defaultDeviceId = options.defaultDeviceId ?? 'device_srv_br1';
  const publicDir = path.resolve(options.publicDir ?? defaultPublicDir());
  const backupDir =
    options.backupDir ??
    (options.dbPath && options.dbPath !== ':memory:'
      ? path.resolve(path.dirname(options.dbPath), 'backups')
      : path.join(os.tmpdir(), 'nexcore-backups'));

  const dbRef: { current: DatabaseSync } = { current: options.db };
  const sessionStore = options.sessionStore ?? new InMemorySessionStore();
  const harness = new NexCorePluginHarness();
  const pluginsDir =
    options.pluginsDir ??
    (options.dbPath && options.dbPath !== ':memory:'
      ? path.resolve(path.dirname(options.dbPath), 'plugins')
      : path.join(os.tmpdir(), 'nexcore-plugins'));
  const pluginManager =
    options.pluginManager ??
    new NexCorePluginManager({
      pluginsDir,
      harness,
    });
  pluginManager.loadAllInstalledToHarness();
  const entitlementProvider: PluginEntitlementProvider =
    options.developerPinProvider ??
    new LocalDeveloperPinProvider({
      nexcoreHome:
        options.dbPath && options.dbPath !== ':memory:'
          ? path.dirname(path.resolve(options.dbPath))
          : undefined,
    });
  const enforceDeveloperPin = options.enforceDeveloperPin ?? true;
  const agentScanner = options.agentScanner ?? new LocalAgentScanner();
  const autoConnector =
    options.autoConnector ??
    new AgentAutoConnector({
      backupsDir:
        options.dbPath && options.dbPath !== ':memory:'
          ? path.resolve(path.dirname(options.dbPath), 'agent-backups')
          : path.join(os.tmpdir(), 'nexcore-agent-backups'),
    });
  const pluginCreator =
    options.pluginCreator ??
    new NexPilotPluginCreator({
      pluginManager,
      entitlementProvider,
    });
  let cloudTransport = new InMemoryCloudSyncTransport();
  let syncEngine = new CloudSyncEngine({
    db: dbRef.current,
    transport: cloudTransport,
    batchSize: 500,
  });

  const performDatabaseReset = (
    mode: 'empty' | 'demo',
    orgName?: string,
    branchName?: string,
  ): DatabaseSync => {
    let nextDb: DatabaseSync;
    if (options.onResetDatabase) {
      nextDb = options.onResetDatabase(mode, orgName, branchName);
    } else if (options.dbPath && options.dbPath !== ':memory:') {
      try {
        dbRef.current.close();
      } catch {
        // ignore already closed
      }
      for (const suffix of ['', '-wal', '-shm']) {
        const target = `${options.dbPath}${suffix}`;
        if (fs.existsSync(target)) {
          fs.rmSync(target, { force: true });
        }
      }
      nextDb = openDatabase({ dbPath: options.dbPath });
      if (mode === 'empty') {
        seedFreshCompanyDatabase(nextDb, { organizationName: orgName, branchName });
      } else {
        seedCairoDemoDatabase(nextDb);
      }
    } else {
      if (dbRef.current !== options.db) {
        try {
          dbRef.current.close();
        } catch {
          // ignore
        }
      }
      nextDb = openDatabase({ dbPath: ':memory:' });
      if (mode === 'empty') {
        seedFreshCompanyDatabase(nextDb, { organizationName: orgName, branchName });
      } else {
        seedCairoDemoDatabase(nextDb);
      }
    }

    dbRef.current = nextDb;
    cloudTransport = new InMemoryCloudSyncTransport();
    syncEngine = new CloudSyncEngine({
      db: dbRef.current,
      transport: cloudTransport,
      batchSize: 500,
    });
    return nextDb;
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const db = dbRef.current;
      const reqUrl = new URL(req.url ?? '/', `http://${host}:${port || 80}`);
      const pathname = reqUrl.pathname;
      const method = (req.method ?? 'GET').toUpperCase();

      if (method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      // 1. Static React / Vite Assets
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        if (pathname === '/' || pathname === '/index.html') {
          const htmlPath = path.join(publicDir, 'index.html');
          if (!fs.existsSync(htmlPath)) {
            sendJson(res, 404, { ok: false, error: 'UI index.html missing' });
            return;
          }
          sendStaticFile(res, htmlPath);
          return;
        }

        const relPath = pathname.replace(/^\/+/, '');
        const resolvedAsset = path.resolve(publicDir, relPath);
        if (
          resolvedAsset.startsWith(publicDir + path.sep) &&
          fs.existsSync(resolvedAsset) &&
          fs.statSync(resolvedAsset).isFile()
        ) {
          sendStaticFile(res, resolvedAsset);
          return;
        }

        if (pathname.startsWith('/assets/')) {
          sendJson(res, 404, { ok: false, error: 'Asset not found' });
          return;
        }

        // SPA client-side route fallback
        const htmlPath = path.join(publicDir, 'index.html');
        if (fs.existsSync(htmlPath)) {
          sendStaticFile(res, htmlPath);
          return;
        }
      }

      // 2. Public Health & Authentication Routes (ONLY public /api/* endpoints)
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, service: 'nexcore-web-shell' });
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/users') {
        const branchId = reqUrl.searchParams.get('branch_id') ?? defaultBranchId;
        sendJson(res, 200, {
          ok: true,
          data: buildPublicLoginInfo(db, branchId),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const pinCode = typeof body['pin_code'] === 'string' ? body['pin_code'].trim() : '';
        const requestedUserId =
          typeof body['user_id'] === 'string' && body['user_id'].trim().length > 0
            ? body['user_id'].trim()
            : undefined;
        const branchId =
          typeof body['branch_id'] === 'string' && body['branch_id'].trim().length > 0
            ? body['branch_id'].trim()
            : defaultBranchId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim().length > 0
            ? body['device_id'].trim()
            : resolveBranchDeviceId(db, branchId, defaultDeviceId);

        if (!pinCode) {
          sendJson(res, 400, { ok: false, error: 'PIN_REQUIRED' });
          return;
        }

        const clientIp = extractClientIp(req);
        let targetUserId = requestedUserId;

        if (targetUserId) {
          const explicitUser = db
            .prepare(
              `SELECT u.id, u.is_active, r.code AS role_code
               FROM users u
               JOIN roles r ON r.id = u.role_id
               WHERE u.id = ?`,
            )
            .get(targetUserId) as
            | { id: string; is_active: number; role_code: string }
            | undefined;

          if (!explicitUser || explicitUser.is_active !== 1 || explicitUser.role_code === 'ai_agent') {
            sendJson(res, 401, { ok: false, error: 'INVALID_CREDENTIALS: الحساب غير متاح' });
            return;
          }
        } else {
          if (sessionStore.isPinLoginRateLimited(clientIp)) {
            sendJson(res, 429, {
              ok: false,
              error: 'TOO_MANY_ATTEMPTS: تم تجاوز حد محاولات الدخول بالـ PIN، انتظر 5 دقائق',
            });
            return;
          }

          const activeUsers = db
            .prepare(
              `SELECT u.id, u.pin_code_hash
               FROM users u
               JOIN roles r ON r.id = u.role_id
               WHERE u.is_active = 1 AND r.code <> 'ai_agent'`,
            )
            .all() as unknown as Array<{ id: string; pin_code_hash: string }>;

          for (const candidate of activeUsers) {
            if (verifyPinOrPassword(pinCode, candidate.pin_code_hash)) {
              targetUserId = candidate.id;
              break;
            }
          }

          if (!targetUserId) {
            const count = sessionStore.recordFailedPinLoginAttempt(clientIp);
            if (count >= 5) {
              sendJson(res, 429, {
                ok: false,
                error: 'TOO_MANY_ATTEMPTS: تم تجاوز حد محاولات الدخول بالـ PIN، انتظر 5 دقائق',
              });
              return;
            }
            sendJson(res, 401, { ok: false, error: 'INVALID_PIN: رقم الـ PIN غير صحيح' });
            return;
          }
        }

        const verifyRes = executeRegisteredAction(
          'core.auth.verifyPin',
          {
            user_id: targetUserId,
            pin_code: pinCode,
            device_id: deviceId,
          },
          {
            db,
            actorType: 'system',
            deviceId,
            idempotencyKey: `web_login_${targetUserId}_${crypto.randomUUID()}`,
          },
        );
        const verifyData = verifyRes.data as {
          authenticated: boolean;
          locked: boolean;
          reason: string;
        };

        if (!verifyData.authenticated) {
          sendJson(res, 401, {
            ok: false,
            error: verifyData.locked
              ? 'ACCOUNT_LOCKED: الحساب مقفول مؤقتاً'
              : 'INVALID_PIN: رقم الـ PIN غير صحيح',
          });
          return;
        }

        sessionStore.clearPinLoginFailures(clientIp);

        const userRow = db
          .prepare(
            `SELECT u.id, u.name, u.branch_id, r.code AS role_code, r.name AS role_name, r.max_order_discount_bps
             FROM users u
             JOIN roles r ON r.id = u.role_id
             WHERE u.id = ?`,
          )
          .get(targetUserId) as unknown as {
          id: string;
          name: string;
          branch_id: string | null;
          role_code: string;
          role_name: string;
          max_order_discount_bps: number;
        };

        const session = sessionStore.createSession({
          userId: userRow.id,
          roleCode: userRow.role_code,
          branchId: userRow.branch_id,
          name: userRow.name,
        });

        sendJson(
          res,
          200,
          { ok: true, user: userRow },
          { 'Set-Cookie': buildSessionCookieHeader(session.sid, SESSION_TTL_SECONDS) },
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        sessionStore.deleteSessionFromRequest(req);
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': buildClearSessionCookieHeader() },
        );
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const activeSession = sessionStore.getSessionFromRequest(req);
        if (!activeSession) {
          sendJson(res, 401, { ok: false, error: 'UNAUTHENTICATED: يجب تسجيل الدخول أولاً' });
          return;
        }
        const userRow = db
          .prepare(
            `SELECT u.id, u.name, u.branch_id, u.is_active, r.code AS role_code, r.name AS role_name, r.max_order_discount_bps
             FROM users u
             JOIN roles r ON r.id = u.role_id
             WHERE u.id = ?`,
          )
          .get(activeSession.userId) as unknown as
          | {
              id: string;
              name: string;
              branch_id: string | null;
              is_active: number;
              role_code: string;
              role_name: string;
              max_order_discount_bps: number;
            }
          | undefined;

        if (!userRow || userRow.is_active !== 1 || userRow.role_code === 'ai_agent') {
          sessionStore.deleteSession(activeSession.sid);
          sendJson(
            res,
            401,
            { ok: false, error: 'UNAUTHENTICATED: الجلسة منتهية' },
            { 'Set-Cookie': buildClearSessionCookieHeader() },
          );
          return;
        }

        sendJson(res, 200, {
          ok: true,
          user: {
            id: userRow.id,
            name: userRow.name,
            branch_id: userRow.branch_id,
            role_code: userRow.role_code,
            role_name: userRow.role_name,
            max_order_discount_bps: userRow.max_order_discount_bps,
          },
        });
        return;
      }

      // 3. Authenticated Session Gate (ALL remaining /api/* routes require valid HttpOnly session)
      const rawSession = sessionStore.getSessionFromRequest(req);
      if (!rawSession) {
        sendJson(res, 401, { ok: false, error: 'UNAUTHENTICATED: يجب تسجيل الدخول أولاً' });
        return;
      }
      const sessionUserRow = db
        .prepare(
          `SELECT u.id, u.is_active, r.code AS role_code
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ?`,
        )
        .get(rawSession.userId) as unknown as
        | { id: string; is_active: number; role_code: string }
        | undefined;

      if (!sessionUserRow || sessionUserRow.is_active !== 1 || sessionUserRow.role_code === 'ai_agent') {
        sessionStore.deleteSession(rawSession.sid);
        sendJson(
          res,
          401,
          { ok: false, error: 'UNAUTHENTICATED: يجب تسجيل الدخول أولاً' },
          { 'Set-Cookie': buildClearSessionCookieHeader() },
        );
        return;
      }

      const session = {
        ...rawSession,
        roleCode: sessionUserRow.role_code,
      };

      if (method === 'GET' && pathname === '/api/bootstrap') {
        const branchId = reqUrl.searchParams.get('branch_id') ?? defaultBranchId;
        sendJson(res, 200, {
          ok: true,
          data: buildBootstrapState(db, harness, branchId, pluginManager),
        });
        return;
      }

      // 4. Unified Kernel Action Endpoint (actorId strictly bound to authenticated session)
      if (method === 'POST' && pathname === '/api/action') {
        const body = await readJsonBody(req);
        const actionName = typeof body['action'] === 'string' ? body['action'].trim() : '';
        if (!actionName) {
          sendJson(res, 400, { ok: false, error: 'action name is required' });
          return;
        }
        if (actionName === 'core.auth.verifyPin') {
          sendJson(res, 403, { ok: false, error: 'FORBIDDEN: استخدم مسار تسجيل الدخول المعتمد' });
          return;
        }
        if (actionName === 'core.plugin.toggle' || actionName === 'core.module.toggle') {
          sendJson(res, 403, {
            ok: false,
            error: 'DEVELOPER_PIN_REQUIRED',
            message_ar: 'تفعيل أو تعطيل الإضافات يتطلب رقم PIN المطور عبر متجر الإضافات المعتمد',
          });
          return;
        }

        const rawPayload =
          typeof body['payload'] === 'object' && body['payload'] !== null
            ? (body['payload'] as Record<string, unknown>)
            : {};
        const actorId = session.userId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim().length > 0
            ? body['device_id'].trim()
            : defaultDeviceId;
        const idempotencyKey =
          typeof body['idempotency_key'] === 'string' && body['idempotency_key'].trim().length > 0
            ? body['idempotency_key'].trim()
            : undefined;
        const overrideByUserId =
          typeof body['override_by_user_id'] === 'string' &&
          body['override_by_user_id'].trim().length > 0
            ? body['override_by_user_id'].trim()
            : undefined;
        const managerPin =
          typeof body['manager_pin'] === 'string' && body['manager_pin'].trim().length > 0
            ? body['manager_pin'].trim()
            : undefined;
        const reason =
          typeof body['reason'] === 'string' && body['reason'].trim().length > 0
            ? body['reason'].trim()
            : undefined;

        const pinCheck = verifyManagerPinIfProvided(db, overrideByUserId, managerPin, deviceId);
        if (!pinCheck.ok) {
          sendJson(res, pinCheck.status, { ok: false, error: pinCheck.error });
          return;
        }

        // Prevent forging payload approver fields without verified Manager/Owner PIN matching that approver
        const payloadApproverValues = (
          ['approved_by_user_id', 'approved_by', 'approver_user_id'] as const
        )
          .map((key) =>
            typeof rawPayload[key] === 'string' && rawPayload[key].trim().length > 0
              ? rawPayload[key].trim()
              : undefined,
          )
          .filter((v): v is string => v !== undefined);
        const uniquePayloadApprovers = Array.from(new Set(payloadApproverValues));
        if (uniquePayloadApprovers.length > 1) {
          sendJson(res, 403, {
            ok: false,
            error: 'APPROVER_MISMATCH: تعارض في هوية المستخدم المعتمد',
          });
          return;
        }
        const payloadApproverId = uniquePayloadApprovers[0];
        if (payloadApproverId) {
          if (overrideByUserId) {
            if (overrideByUserId !== payloadApproverId) {
              sendJson(res, 403, {
                ok: false,
                error: 'APPROVER_MISMATCH: المستخدم المعتمد غير مطابق لمستخدم رقم الموافقة',
              });
              return;
            }
          } else {
            const sessionIsSelfManagerOrOwner =
              (session.roleCode === 'owner' || session.roleCode === 'manager') &&
              payloadApproverId === session.userId;
            const actionVerifiesInlineApproverPin =
              (actionName === 'pos.order.overrideItemPrice' ||
                actionName === 'pos.order.applyDiscount') &&
              typeof rawPayload['approver_pin'] === 'string' &&
              rawPayload['approver_pin'].trim().length > 0;
            if (!sessionIsSelfManagerOrOwner && !actionVerifiesInlineApproverPin) {
              sendJson(res, 403, {
                ok: false,
                error:
                  'MANAGER_PIN_REQUIRED: يتطلب التحقق من رقم موافقة المدير أو المالك لتعيين المعتمد',
              });
              return;
            }
          }
        }

        if (actionName === 'accounting.journal.postFromPlugin') {
          const targetPluginId =
            typeof rawPayload['plugin_id'] === 'string' ? rawPayload['plugin_id'].trim() : '';
          const targetBranchId = resolveEffectiveBranchId(
            db,
            typeof rawPayload['branch_id'] === 'string' && rawPayload['branch_id'].trim()
              ? rawPayload['branch_id'].trim()
              : defaultBranchId,
          );
          if (!targetPluginId || !isPluginActiveForBranch(pluginManager, db, targetBranchId, targetPluginId)) {
            sendJson(res, 403, {
              ok: false,
              error: `PLUGIN_NOT_ENABLED: plugin '${targetPluginId}' is not installed or enabled for branch '${targetBranchId}'`,
            });
            return;
          }
        }

        const result = executeRegisteredAction(actionName, rawPayload, {
          db,
          actorType: 'user',
          actorId,
          deviceId,
          idempotencyKey,
          overrideByUserId,
          reason,
        });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      // 5. Branches, Warehouses, Categories & Items Lifecycle (via atomic defineAction only)
      if (method === 'POST' && pathname === '/api/branches/setup') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
        if (!name) {
          sendJson(res, 400, { ok: false, error: 'اسم الفرع مطلوب' });
          return;
        }
        const actorId = session.userId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : defaultDeviceId;
        const orgRow = db.prepare('SELECT id FROM organizations LIMIT 1').get() as
          | { id: string }
          | undefined;
        const organizationId = orgRow?.id ?? 'org_default';

        const rawCode = typeof body['code'] === 'string' ? body['code'].trim().toUpperCase() : '';
        const branchCode = rawCode || `BR-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
        const address = typeof body['address'] === 'string' ? body['address'].trim() : '';
        const phone = typeof body['phone'] === 'string' ? body['phone'].trim() : '';
        const warehouseName =
          typeof body['warehouse_name'] === 'string' && body['warehouse_name'].trim()
            ? body['warehouse_name'].trim()
            : `مخزن ${name}`;
        const presetRaw = typeof body['preset'] === 'string' ? body['preset'].trim() : 'retail';
        const preset: VerticalPresetName =
          presetRaw === 'fnb' || presetRaw === 'hybrid' ? presetRaw : 'retail';

        if (
          enforceDeveloperPin &&
          !options.allowLegacyTestBypass &&
          (preset === 'fnb' || preset === 'hybrid') &&
          !harness.isPluginEnabled(db, defaultBranchId, 'nexcore.plugin.nexkitchen')
        ) {
          const developerPin =
            typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
          const entitlement = await entitlementProvider.verifyEntitlement({
            branchId: defaultBranchId,
            pluginId: `preset:${preset}`,
            developerPin,
            actorId,
            allowTestBypass: options.allowLegacyTestBypass,
          });
          if (!entitlement.allowed) {
            sendJson(res, 403, {
              ok: false,
              error: entitlement.reason || 'DEVELOPER_PIN_REQUIRED',
              message_ar:
                'تفعيل باقة المطاعم/الهجين للفرع الجديد يتطلب رقم PIN المطور الخاص بـ NexSolutions',
              lockout_remaining_ms: entitlement.lockoutRemainingMs,
            });
            return;
          }
        }

        const setupRes = executeRegisteredAction(
          'inventory.branch.setup',
          {
            organization_id: organizationId,
            code: branchCode,
            name,
            address: address || undefined,
            phone: phone || undefined,
            warehouse_name: warehouseName,
            vat_bps: 1400,
            service_charge_bps: preset === 'retail' ? 0 : 1200,
            price_includes_tax: 1,
            service_charge_scope: preset === 'retail' ? 'none' : 'dine_in',
          },
          { db, actorType: 'user', actorId, deviceId },
        ).data as {
          branch_id: string;
          code: string;
          name: string;
          tax_policy_id: string;
          device_id: string;
          warehouse_id: string;
        };

        harness.applyVerticalPreset(db, setupRes.branch_id, preset, {
          actorId,
          deviceId: setupRes.device_id,
          idempotencyKeyPrefix: `branch_setup_${setupRes.branch_id}`,
        });

        sendJson(res, 200, {
          ok: true,
          branch: { id: setupRes.branch_id, code: setupRes.code, name: setupRes.name },
          tax_policy_id: setupRes.tax_policy_id,
          device_id: setupRes.device_id,
          warehouse_id: setupRes.warehouse_id,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/warehouses') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const body = await readJsonBody(req);
        const branchId = typeof body['branch_id'] === 'string' ? body['branch_id'].trim() : '';
        const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
        if (!branchId || !name) {
          sendJson(res, 400, { ok: false, error: 'الفرع واسم المخزن مطلوبان' });
          return;
        }
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : resolveBranchDeviceId(db, branchId, defaultDeviceId);

        const whRes = executeRegisteredAction(
          'inventory.warehouse.create',
          {
            branch_id: branchId,
            name,
            ...(body['is_default_prep_warehouse'] === 1 || body['is_default_prep_warehouse'] === true
              ? { is_default_prep_warehouse: 1 }
              : {}),
          },
          { db, actorType: 'user', actorId: session.userId, deviceId },
        ).data as {
          warehouse_id: string;
          branch_id: string;
          name: string;
          is_default_prep_warehouse?: number;
          created_at?: string;
        };

        sendJson(res, 200, {
          ok: true,
          warehouse: {
            id: whRes.warehouse_id,
            branch_id: whRes.branch_id,
            name: whRes.name,
            is_default_prep_warehouse: whRes.is_default_prep_warehouse ?? 0,
            created_at: whRes.created_at ?? new Date().toISOString(),
          },
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/categories') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const body = await readJsonBody(req);
        const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
        if (!name) {
          sendJson(res, 400, { ok: false, error: 'اسم التصنيف مطلوب' });
          return;
        }
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : defaultDeviceId;

        const catRes = executeRegisteredAction(
          'inventory.category.create',
          {
            name,
            ...(typeof body['sort_order'] === 'number' ? { sort_order: body['sort_order'] } : {}),
          },
          { db, actorType: 'user', actorId: session.userId, deviceId },
        ).data as { category_id: string; name: string; sort_order: number };

        sendJson(res, 200, {
          ok: true,
          category: { id: catRes.category_id, name: catRes.name, sort_order: catRes.sort_order },
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/items/create') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const body = await readJsonBody(req);
        const actorId = session.userId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : defaultDeviceId;
        const barcodeRaw = typeof body['barcode'] === 'string' ? body['barcode'].trim() : '';
        const skuRaw = typeof body['sku'] === 'string' ? body['sku'].trim() : '';
        const sku = skuRaw || `SKU-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

        const costMilli =
          typeof body['avg_cost_milli_piasters'] === 'number'
            ? Math.max(0, Math.round(body['avg_cost_milli_piasters']))
            : 0;
        const salePrice =
          typeof body['sale_price_piasters'] === 'number'
            ? Math.max(0, Math.round(body['sale_price_piasters']))
            : 0;

        const created = executeRegisteredAction(
          'inventory.item.create',
          {
            sku,
            barcode: barcodeRaw || undefined,
            name: body['name'],
            category_id: body['category_id'] ?? 'cat_default',
            item_type: body['item_type'] ?? 'ready_item',
            base_unit: body['base_unit'] ?? 'piece',
            purchase_unit_name: body['purchase_unit_name'] ?? body['base_unit'] ?? 'piece',
            conversion_to_base: body['conversion_to_base'] ?? 1,
            avg_cost_milli_piasters: costMilli,
            sale_price_piasters: salePrice,
            reorder_level_base_units: body['reorder_level_base_units'] ?? 5,
            prep_station: body['prep_station'] ?? 'none',
            vat_applicable: body['vat_applicable'] ?? 1,
            auto_86_on_zero_stock: body['auto_86_on_zero_stock'] ?? 0,
          },
          { db, actorType: 'user', actorId, deviceId },
        ).data as { id: string; sku: string; name: string };

        const color = typeof body['color'] === 'string' ? body['color'].trim() : '';
        if (color) {
          executeRegisteredAction(
            'inventory.item.update',
            { item_id: created.id, color },
            { db, actorType: 'user', actorId, deviceId },
          );
        }

        const openingQty =
          typeof body['opening_qty_base_units'] === 'number'
            ? Math.trunc(body['opening_qty_base_units'])
            : 0;
        const openingWh =
          typeof body['opening_warehouse_id'] === 'string'
            ? body['opening_warehouse_id'].trim()
            : '';

        if (openingQty > 0 && openingWh) {
          executeRegisteredAction(
            'inventory.stock.opening',
            {
              warehouse_id: openingWh,
              item_id: created.id,
              qty_base_units: openingQty,
              unit_cost_milli_piasters: costMilli,
            },
            { db, actorType: 'user', actorId, deviceId },
          );
        }

        sendJson(res, 200, { ok: true, item: created });
        return;
      }

      if (method === 'PUT' && pathname.startsWith('/api/items/')) {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const itemId = decodeURIComponent(pathname.slice('/api/items/'.length)).trim();
        if (!itemId) {
          sendJson(res, 400, { ok: false, error: 'معرّف المنتج مطلوب' });
          return;
        }
        const existing = db.prepare('SELECT id FROM items WHERE id = ?').get(itemId) as
          | { id: string }
          | undefined;
        if (!existing) {
          sendJson(res, 404, { ok: false, error: 'المنتج غير موجود' });
          return;
        }

        const body = await readJsonBody(req);
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : defaultDeviceId;

        const updatePayload: Record<string, unknown> = { item_id: itemId };
        if ('name' in body) {
          const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
          if (!name) {
            sendJson(res, 400, { ok: false, error: 'اسم المنتج مطلوب' });
            return;
          }
          updatePayload['name'] = name;
        }
        if ('barcode' in body && typeof body['barcode'] === 'string' && body['barcode'].trim()) {
          updatePayload['barcode'] = body['barcode'].trim();
        }
        if (
          'category_id' in body &&
          typeof body['category_id'] === 'string' &&
          body['category_id'].trim()
        ) {
          updatePayload['category_id'] = body['category_id'].trim();
        }
        if (typeof body['sale_price_piasters'] === 'number') {
          updatePayload['sale_price_piasters'] = Math.max(0, Math.round(body['sale_price_piasters']));
        }
        if (typeof body['reorder_level_base_units'] === 'number') {
          updatePayload['reorder_level_base_units'] = Math.max(
            0,
            Math.round(body['reorder_level_base_units']),
          );
        }
        if (typeof body['prep_station'] === 'string') {
          const prepStationRaw = body['prep_station'].trim();
          updatePayload['prep_station'] =
            prepStationRaw === 'bar' || prepStationRaw === 'kitchen' ? prepStationRaw : 'none';
        }
        if ('vat_applicable' in body) {
          updatePayload['vat_applicable'] =
            body['vat_applicable'] === 0 || body['vat_applicable'] === false ? 0 : 1;
        }
        if (typeof body['color'] === 'string' && body['color'].trim()) {
          updatePayload['color'] = body['color'].trim();
        }

        const updRes = executeRegisteredAction('inventory.item.update', updatePayload, {
          db,
          actorType: 'user',
          actorId: session.userId,
          deviceId,
        }).data as { item_id: string; updated_at: string; item: unknown };

        sendJson(res, 200, {
          ok: true,
          item_id: updRes.item_id,
          updated_at: updRes.updated_at,
          item: updRes.item,
        });
        return;
      }

      // 6. Orders & Shifts History
      if (method === 'GET' && pathname === '/api/orders') {
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? defaultBranchId,
        );
        const statusFilter = reqUrl.searchParams.get('status')?.trim() ?? '';
        const limitRaw = Number.parseInt(reqUrl.searchParams.get('limit') ?? '100', 10);
        const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 250) : 100;

        const orderRows = (
          statusFilter
            ? db
                .prepare(
                  `SELECT o.id, o.branch_id, o.shift_id, o.order_number, o.order_type, o.status,
                          o.customer_id, o.customer_name, o.customer_phone,
                          o.subtotal_piasters, o.discount_piasters, o.service_charge_piasters,
                          o.tax_piasters, o.total_piasters, o.rounding_piasters,
                          o.paid_piasters, o.amount_due_piasters, o.created_at, o.completed_at,
                          u.name AS cashier_name
                   FROM orders o
                   LEFT JOIN users u ON u.id = o.created_by
                   WHERE o.branch_id = ? AND o.status = ?
                   ORDER BY o.created_at DESC, o.rowid DESC
                   LIMIT ?`,
                )
                .all(branchId, statusFilter, limit)
            : db
                .prepare(
                  `SELECT o.id, o.branch_id, o.shift_id, o.order_number, o.order_type, o.status,
                          o.customer_id, o.customer_name, o.customer_phone,
                          o.subtotal_piasters, o.discount_piasters, o.service_charge_piasters,
                          o.tax_piasters, o.total_piasters, o.rounding_piasters,
                          o.paid_piasters, o.amount_due_piasters, o.created_at, o.completed_at,
                          u.name AS cashier_name
                   FROM orders o
                   LEFT JOIN users u ON u.id = o.created_by
                   WHERE o.branch_id = ?
                   ORDER BY o.created_at DESC, o.rowid DESC
                   LIMIT ?`,
                )
                .all(branchId, limit)
        ) as unknown as Array<Record<string, unknown>>;

        const itemStmt = db.prepare(
          `SELECT oi.id, oi.item_id, i.name AS item_name, i.sku, oi.quantity,
                  oi.unit_price_piasters, oi.line_total_piasters, oi.voided_at
           FROM order_items oi
           JOIN items i ON i.id = oi.item_id
           WHERE oi.order_id = ?
           ORDER BY oi.rowid ASC`,
        );
        const payStmt = db.prepare(
          `SELECT id, payment_method, payment_kind, amount_piasters, cash_tendered_piasters,
                  change_piasters, reference_number, created_at
           FROM order_payments
           WHERE order_id = ?
           ORDER BY rowid ASC`,
        );
        const voidStmt = db.prepare(
          `SELECT id, void_type, restock, amount_piasters, reason, journal_entry_id, created_at
           FROM order_voids
           WHERE order_id = ?
           ORDER BY rowid ASC`,
        );

        const orders = orderRows.map((row) => {
          const orderId = String(row['id']);
          return {
            ...row,
            items: itemStmt.all(orderId),
            payments: payStmt.all(orderId),
            voids: voidStmt.all(orderId),
          };
        });

        sendJson(res, 200, { ok: true, orders });
        return;
      }

      if (method === 'GET' && pathname === '/api/shifts') {
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? defaultBranchId,
        );
        const rawShifts = db
          .prepare(
            `SELECT s.id, s.branch_id, s.device_id, s.cashier_user_id, u.name AS cashier_name,
                    s.status, s.opened_at, s.closed_at, s.opening_float_piasters,
                    s.counted_cash_piasters, s.counted_card_piasters,
                    s.counted_wallet_piasters, s.counted_instapay_piasters,
                    s.expected_cash_piasters, s.expected_card_piasters,
                    s.expected_wallet_piasters, s.expected_instapay_piasters,
                    s.variance_cash_piasters, s.variance_card_piasters,
                    s.variance_wallet_piasters, s.variance_instapay_piasters,
                    s.discrepancy_resolution,
                    (SELECT COUNT(*) FROM orders o WHERE o.shift_id = s.id AND o.status = 'completed') AS orders_count,
                    (SELECT COALESCE(SUM(o.total_piasters), 0) FROM orders o WHERE o.shift_id = s.id AND o.status = 'completed') AS sales_total_piasters
             FROM shifts s
             JOIN users u ON u.id = s.cashier_user_id
             WHERE s.branch_id = ?
             ORDER BY s.opened_at DESC
             LIMIT 30`,
          )
          .all(branchId) as unknown as Array<Record<string, unknown>>;

        // Enforce Blind Shift Close privacy invariant:
        // - Always mask expected_* & sales_total while shift is open
        // - Always mask expected_* & variance_* & sales_total for cashiers even after close
        const shifts = rawShifts.map((s) => {
          if (s['status'] === 'open' || session.roleCode === 'cashier') {
            return {
              ...s,
              expected_cash_piasters: null,
              expected_card_piasters: null,
              expected_wallet_piasters: null,
              expected_instapay_piasters: null,
              variance_cash_piasters: null,
              variance_card_piasters: null,
              variance_wallet_piasters: null,
              variance_instapay_piasters: null,
              sales_total_piasters: null,
            };
          }
          return s;
        });

        sendJson(res, 200, { ok: true, shifts });
        return;
      }

      // 7. Suppliers & Purchase Invoices (Atomic Stock + GL via defineAction)
      if (method === 'GET' && pathname === '/api/purchases') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const suppliers = db
          .prepare(
            `SELECT s.id, s.name, s.phone, s.tax_id, s.payment_terms, s.created_at,
                    COALESCE(SUM(CASE WHEN pi.status <> 'reversed' THEN pi.total_piasters ELSE 0 END), 0) AS total_invoiced_piasters,
                    COALESCE(SUM(CASE WHEN pi.status <> 'reversed' THEN pi.paid_amount_piasters ELSE 0 END), 0) AS total_paid_piasters
             FROM suppliers s
             LEFT JOIN purchase_invoices pi ON pi.supplier_id = s.id
             WHERE s.is_active = 1
             GROUP BY s.id, s.name, s.phone, s.tax_id, s.payment_terms, s.created_at
             ORDER BY s.name ASC`,
          )
          .all() as unknown as Array<Record<string, unknown>>;

        const invoiceRows = db
          .prepare(
            `SELECT pi.id, pi.branch_id, pi.warehouse_id, w.name AS warehouse_name,
                    pi.supplier_id, s.name AS supplier_name,
                    pi.invoice_number, pi.invoice_date,
                    pi.subtotal_piasters, pi.vat_piasters, pi.total_piasters,
                    pi.paid_amount_piasters, pi.status, pi.journal_entry_id, pi.created_at
             FROM purchase_invoices pi
             JOIN suppliers s ON s.id = pi.supplier_id
             JOIN warehouses w ON w.id = pi.warehouse_id
             ORDER BY pi.created_at DESC, pi.rowid DESC
             LIMIT 100`,
          )
          .all() as unknown as Array<Record<string, unknown>>;

        const lineStmt = db.prepare(
          `SELECT pil.id, pil.item_id, i.name AS item_name, i.sku,
                  pil.purchase_qty, pil.quantity_base_units,
                  pil.unit_cost_milli_piasters, pil.line_net_piasters,
                  pil.line_vat_piasters, pil.line_total_piasters
           FROM purchase_invoice_lines pil
           JOIN items i ON i.id = pil.item_id
           WHERE pil.purchase_invoice_id = ?
           ORDER BY pil.rowid ASC`,
        );

        const invoices = invoiceRows.map((inv) => ({
          ...inv,
          lines: lineStmt.all(String(inv['id'])),
        }));

        sendJson(res, 200, { ok: true, suppliers, invoices });
        return;
      }

      if (method === 'POST' && pathname === '/api/purchases/record') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const body = await readJsonBody(req);
        const actorId = session.userId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : defaultDeviceId;

        const whId = typeof body['warehouse_id'] === 'string' ? body['warehouse_id'].trim() : '';
        const whRow = whId
          ? (db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(whId) as
              | { branch_id: string }
              | undefined)
          : undefined;
        const postBranchId =
          (typeof body['branch_id'] === 'string' && body['branch_id'].trim()) ||
          whRow?.branch_id ||
          defaultBranchId;
        const invoiceDate =
          typeof body['invoice_date'] === 'string' && body['invoice_date'].trim()
            ? body['invoice_date'].trim()
            : new Date().toISOString().slice(0, 10);

        const purchaseRes = executeRegisteredAction(
          'inventory.purchase.recordWithGl',
          {
            branch_id: postBranchId,
            warehouse_id: body['warehouse_id'],
            supplier_id: body['supplier_id'],
            invoice_number: body['invoice_number'],
            invoice_date: invoiceDate,
            created_by: actorId,
            lines: body['lines'],
          },
          { db, actorType: 'user', actorId, deviceId },
        ).data as {
          purchase_invoice_id: string;
          supplier_id: string;
          invoice_number: string;
          subtotal_piasters: number;
          vat_input_receivable_piasters: number;
          total_piasters: number;
          status: string;
          journal_entry_id: string | null;
        };

        sendJson(res, 200, {
          ok: true,
          purchase: purchaseRes,
          journal_entry_id: purchaseRes.journal_entry_id,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/purchases/settle') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const body = await readJsonBody(req);
        const actorId = session.userId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : defaultDeviceId;

        const settleRes = executeRegisteredAction(
          'inventory.purchase.settleWithGl',
          {
            purchase_invoice_id: body['purchase_invoice_id'],
            amount_piasters: body['amount_piasters'],
            paid_from_account_role: body['paid_from_account_role'],
          },
          { db, actorType: 'user', actorId, deviceId },
        ).data as {
          purchase_invoice_id: string;
          supplier_id: string;
          paid_amount_piasters: number;
          remaining_payable_piasters: number;
          status: string;
          journal_entry_id: string | null;
        };

        sendJson(res, 200, {
          ok: true,
          settlement: settleRes,
          journal_entry_id: settleRes.journal_entry_id,
        });
        return;
      }

      // 8. Customers CRM & Loyalty Directory (Single Source of Truth via NexCRM — zero N+1)
      if (method === 'GET' && pathname === '/api/customers') {
        const q = (reqUrl.searchParams.get('q') ?? '').trim();
        const outstandingRows = db
          .prepare(
            `SELECT customer_id, COALESCE(SUM(amount_due_piasters), 0) AS outstanding_balance_piasters
             FROM orders
             WHERE customer_id IS NOT NULL
               AND amount_due_piasters > 0
               AND status NOT IN ('voided_before_prep', 'voided_after_prep', 'refunded')
             GROUP BY customer_id`,
          )
          .all() as unknown as Array<{
          customer_id: string;
          outstanding_balance_piasters: number;
        }>;
        const outstandingByCustomer = new Map<string, number>();
        for (const row of outstandingRows) {
          outstandingByCustomer.set(
            row.customer_id,
            Math.max(0, Math.trunc(Number(row.outstanding_balance_piasters ?? 0))),
          );
        }

        const customers = listCustomerSummaries(db, { query: q || undefined }).map((c) => ({
          id: c.id,
          name: c.name,
          phone_display: c.phone_display,
          phone_last4: c.phone_last4,
          address: c.address,
          email: c.email,
          tax_id: c.tax_id,
          created_at: c.created_at,
          orders_count: c.orders_count,
          refunded_orders_count: c.refunded_orders_count,
          total_spent_piasters: c.total_spent_piasters,
          outstanding_balance_piasters: outstandingByCustomer.get(c.id) ?? 0,
          last_order_at: c.last_order_at,
          loyalty_points: c.loyalty_points,
          is_vip: c.is_vip,
          whatsapp_url: c.whatsapp_url,
        }));

        sendJson(res, 200, { ok: true, customers });
        return;
      }

      if (method === 'GET' && pathname.startsWith('/api/customers/') && pathname.endsWith('/orders')) {
        const customerId = decodeURIComponent(
          pathname.slice('/api/customers/'.length, -'/orders'.length),
        ).trim();
        const orders = db
          .prepare(
            `SELECT id, order_number, order_type, status, total_piasters, discount_piasters,
                    tax_piasters, created_at, completed_at
             FROM orders
             WHERE customer_id = ?
             ORDER BY created_at DESC
             LIMIT 50`,
          )
          .all(customerId);
        sendJson(res, 200, { ok: true, orders });
        return;
      }

      // 8b. Read-Only Document Connections & Activity Timeline Context API
      if (method === 'GET' && pathname.startsWith('/api/documents/') && pathname.endsWith('/context')) {
        const docMatch = /^\/api\/documents\/([^/]+)\/([^/]+)\/context$/.exec(pathname);
        if (!docMatch || !docMatch[1] || !docMatch[2]) {
          throw new HttpError(400, 'INVALID_DOC_TYPE');
        }
        let docType = '';
        let docId = '';
        try {
          docType = decodeURIComponent(docMatch[1]).trim();
          docId = decodeURIComponent(docMatch[2]).trim();
        } catch {
          throw new HttpError(400, 'INVALID_DOC_TYPE');
        }
        if (!docId) {
          throw new HttpError(404, 'DOCUMENT_NOT_FOUND');
        }
        const contextPayload = buildDocumentContext(db, docType, docId, session.roleCode);
        sendJson(res, 200, contextPayload);
        return;
      }

      // 9. Accounting Overview & Offline XLSX/CSV Download
      if (method === 'GET' && pathname === '/api/accounting/overview') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? defaultBranchId,
        );
        const deviceId = resolveBranchDeviceId(db, branchId, defaultDeviceId);
        const now = new Date();
        const todayStr = now.toISOString().slice(0, 10);
        const monthStartStr = `${todayStr.slice(0, 7)}-01`;
        const fromDate = reqUrl.searchParams.get('from_date') ?? monthStartStr;
        const toDate = reqUrl.searchParams.get('to_date') ?? todayStr;
        const yearParam = Number.parseInt(reqUrl.searchParams.get('year') ?? todayStr.slice(0, 4), 10);
        const monthParam = Number.parseInt(reqUrl.searchParams.get('month') ?? todayStr.slice(5, 7), 10);
        const year = Number.isInteger(yearParam) && yearParam >= 2020 ? yearParam : now.getUTCFullYear();
        const month = Number.isInteger(monthParam) && monthParam >= 1 && monthParam <= 12 ? monthParam : now.getUTCMonth() + 1;

        const balances = executeRegisteredAction(
          'accounting.reports.balances',
          { branch_id: branchId },
          { db, actorType: 'user', actorId: session.userId, deviceId },
        ).data;

        const pnl = executeRegisteredAction(
          'accounting.reports.dailyProfitLoss',
          { branch_id: branchId, from_date: fromDate, to_date: toDate },
          { db, actorType: 'user', actorId: session.userId, deviceId },
        ).data;

        const vat = executeRegisteredAction(
          'accounting.reports.vat',
          { branch_id: branchId, year, month },
          { db, actorType: 'user', actorId: session.userId, deviceId },
        ).data;

        const expenses = db
          .prepare(
            `SELECT e.id, e.category_id, ec.name AS category_name, e.amount_piasters,
                    e.paid_from_account_role, e.notes, e.journal_entry_id, e.created_at,
                    u.name AS created_by_name, app.name AS approved_by_name
             FROM expenses e
             JOIN expense_categories ec ON ec.id = e.category_id
             LEFT JOIN users u ON u.id = e.created_by
             LEFT JOIN users app ON app.id = e.approved_by_user_id
             WHERE e.branch_id = ?
             ORDER BY e.created_at DESC
             LIMIT 100`,
          )
          .all(branchId);

        const periods = db
          .prepare(
            `SELECT id, year, month, status, closed_at
             FROM accounting_periods
             WHERE branch_id = ?
             ORDER BY year DESC, month DESC`,
          )
          .all(branchId);

        const journalHeaders = db
          .prepare(
            `SELECT id, entry_number, entry_date, description, reference_type, reference_id, created_at
             FROM journal_entries
             WHERE branch_id = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT 30`,
          )
          .all(branchId) as unknown as Array<Record<string, unknown>>;

        const jlStmt = db.prepare(
          `SELECT jl.id, jl.account_id, a.code AS account_code, a.name AS account_name,
                  jl.debit_piasters, jl.credit_piasters, jl.memo
           FROM journal_lines jl
           JOIN accounts a ON a.id = jl.account_id
           WHERE jl.journal_entry_id = ?
           ORDER BY jl.rowid ASC`,
        );

        const journalEntries = journalHeaders.map((je) => ({
          ...je,
          lines: jlStmt.all(String(je['id'])),
        }));

        const paymentBreakdown = db
          .prepare(
            `SELECT op.payment_method, COALESCE(SUM(op.amount_piasters), 0) AS total_piasters
             FROM order_payments op
             JOIN orders o ON o.id = op.order_id
             WHERE o.branch_id = ? AND op.payment_kind = 'sale' AND o.status IN ('completed', 'out_with_courier')
             GROUP BY op.payment_method`,
          )
          .all(branchId) as unknown as Array<{ payment_method: string; total_piasters: number }>;

        sendJson(res, 200, {
          ok: true,
          branch_id: branchId,
          from_date: fromDate,
          to_date: toDate,
          year,
          month,
          balances,
          pnl,
          vat,
          expenses,
          periods,
          journal_entries: journalEntries,
          payment_breakdown: paymentBreakdown,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/accounting/export') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? defaultBranchId,
        );
        const deviceId = resolveBranchDeviceId(db, branchId, defaultDeviceId);
        const todayStr = new Date().toISOString().slice(0, 10);
        const fromDate = reqUrl.searchParams.get('from_date') ?? `${todayStr.slice(0, 7)}-01`;
        const toDate = reqUrl.searchParams.get('to_date') ?? todayStr;
        const formatRaw = reqUrl.searchParams.get('format') ?? 'xlsx';
        const format = formatRaw === 'csv' ? 'csv' : 'xlsx';
        const tmpFile = path.join(os.tmpdir(), `nexcore-export-${crypto.randomUUID()}.${format}`);

        try {
          const exportRes = executeRegisteredAction(
            'accounting.reports.dailyExport',
            {
              branch_id: branchId,
              from_date: fromDate,
              to_date: toDate,
              format,
              output_path: tmpFile,
            },
            { db, actorType: 'user', actorId: session.userId, deviceId },
          ).data as { file_path: string };

          const bytes = fs.readFileSync(exportRes.file_path);
          const safeBranch = sanitizeFilenameSegment(branchId);
          const safeFrom = sanitizeFilenameSegment(fromDate);
          const safeTo = sanitizeFilenameSegment(toDate);
          res.writeHead(200, {
            'Content-Type':
              format === 'xlsx'
                ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="nexcore-ledger-${safeBranch}-${safeFrom}_${safeTo}.${format}"`,
            'Cache-Control': 'no-store',
          });
          res.end(bytes);
        } finally {
          if (fs.existsSync(tmpFile)) {
            fs.rmSync(tmpFile, { force: true });
          }
        }
        return;
      }

      // 10. Encrypted Backups & System Data Reset
      if (method === 'GET' && pathname === '/api/backups') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? defaultBranchId,
        );
        const rows = db
          .prepare(
            `SELECT id, branch_id, backup_type, file_path, key_fingerprint,
                    sha256_checksum, encryption_verified, verified_restore, created_at
             FROM backups_log
             WHERE branch_id = ?
             ORDER BY created_at DESC
             LIMIT 30`,
          )
          .all(branchId);
        sendJson(res, 200, { ok: true, backups: rows });
        return;
      }

      if (method === 'POST' && pathname === '/api/backups/run') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        const actorId = session.userId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : resolveBranchDeviceId(db, branchId, defaultDeviceId);
        const backupType =
          typeof body['backup_type'] === 'string' && body['backup_type'].trim()
            ? body['backup_type'].trim()
            : 'daily_encrypted';

        fs.mkdirSync(backupDir, { recursive: true });
        const result = executeRegisteredAction(
          'core.backup.run',
          {
            branch_id: branchId,
            backup_type: backupType,
            output_dir: backupDir,
          },
          { db, actorType: 'user', actorId, deviceId },
        ).data;

        sendJson(res, 200, { ok: true, backup: result });
        return;
      }

      if (method === 'POST' && pathname === '/api/system/reset') {
        requireRole(session.roleCode, ['owner']);
        const body = await readJsonBody(req);
        const modeRaw = typeof body['mode'] === 'string' ? body['mode'].trim() : '';
        if (modeRaw !== 'empty' && modeRaw !== 'demo') {
          sendJson(res, 400, { ok: false, error: 'mode must be empty or demo' });
          return;
        }
        const ownerPin = typeof body['owner_pin'] === 'string' ? body['owner_pin'].trim() : '';
        if (!ownerPin) {
          sendJson(res, 400, {
            ok: false,
            error: 'OWNER_PIN_REQUIRED: يلزم إدخال رقم PIN المالك لتأكيد إعادة ضبط النظام',
          });
          return;
        }

        const effectiveBranchId = resolveEffectiveBranchId(db, defaultBranchId);
        const deviceId = resolveBranchDeviceId(db, effectiveBranchId, defaultDeviceId);
        const pinVerify = executeRegisteredAction(
          'core.auth.verifyPin',
          {
            user_id: session.userId,
            pin_code: ownerPin,
            device_id: deviceId,
          },
          {
            db,
            actorType: 'system',
            deviceId,
            idempotencyKey: `web_reset_pin_${session.userId}_${crypto.randomUUID()}`,
          },
        ).data as { authenticated: boolean; locked: boolean };

        if (!pinVerify.authenticated) {
          sendJson(res, 403, {
            ok: false,
            error: pinVerify.locked
              ? 'ACCOUNT_LOCKED: الحساب مقفول مؤقتاً'
              : 'OWNER_PIN_INVALID: رقم PIN المالك غير صحيح',
          });
          return;
        }

        const orgName =
          typeof body['organization_name'] === 'string' && body['organization_name'].trim()
            ? body['organization_name'].trim()
            : undefined;
        const branchName =
          typeof body['branch_name'] === 'string' && body['branch_name'].trim()
            ? body['branch_name'].trim()
            : undefined;

        const nextDb = performDatabaseReset(modeRaw, orgName, branchName);
        sessionStore.clearAll();
        const nextOrg = nextDb
          .prepare('SELECT name FROM organizations LIMIT 1')
          .get() as unknown as { name: string } | undefined;

        sendJson(
          res,
          200,
          {
            ok: true,
            mode: modeRaw,
            data_mode: modeRaw === 'empty' ? 'fresh' : 'demo',
            organization_name: nextOrg?.name ?? orgName ?? 'NexSolutions',
          },
          { 'Set-Cookie': buildClearSessionCookieHeader() },
        );
        return;
      }

      // 11. Plugin Harness Preset & Individual Toggle
      if (method === 'POST' && pathname === '/api/plugins/preset') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim().length > 0
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        if (enforceDeveloperPin) {
          const developerPin =
            typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
          const entitlement = await entitlementProvider.verifyEntitlement({
            branchId,
            developerPin,
            actorId: session.userId,
            allowTestBypass: options.allowLegacyTestBypass,
          });
          if (!entitlement.allowed) {
            sendJson(res, 403, {
              ok: false,
              error: entitlement.reason || 'DEVELOPER_PIN_REQUIRED',
              message_ar: 'تفعيل أو تعديل الإضافات يتطلب رقم PIN المطور الخاص بـ NexSolutions',
              lockout_remaining_ms: entitlement.lockoutRemainingMs,
            });
            return;
          }
        }
        const presetRaw = typeof body['preset'] === 'string' ? body['preset'].trim() : '';
        if (presetRaw !== 'retail' && presetRaw !== 'fnb' && presetRaw !== 'hybrid') {
          sendJson(res, 400, { ok: false, error: 'preset must be retail, fnb, or hybrid' });
          return;
        }
        const actorId = session.userId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim().length > 0
            ? body['device_id'].trim()
            : resolveBranchDeviceId(db, branchId, defaultDeviceId);

        const plugins = harness.applyVerticalPreset(db, branchId, presetRaw, {
          actorId,
          deviceId,
          idempotencyKeyPrefix: `web_preset_${crypto.randomUUID().slice(0, 8)}`,
        });
        const uiSlots = harness.getActiveUiSlots(db, branchId);
        sendJson(res, 200, {
          ok: true,
          active_preset: presetRaw,
          plugins,
          ui_slots: uiSlots,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/plugins/toggle') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        const pluginId = typeof body['plugin_id'] === 'string' ? body['plugin_id'].trim() : '';
        const enabled = body['enabled'] === true || body['enabled'] === 1;
        if (!pluginId) {
          sendJson(res, 400, { ok: false, error: 'plugin_id is required' });
          return;
        }
        if (enforceDeveloperPin) {
          const developerPin =
            typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
          const entitlement = await entitlementProvider.verifyEntitlement({
            branchId,
            pluginId,
            developerPin,
            actorId: session.userId,
            allowTestBypass: options.allowLegacyTestBypass,
          });
          if (!entitlement.allowed) {
            sendJson(res, 403, {
              ok: false,
              error: entitlement.reason || 'DEVELOPER_PIN_REQUIRED',
              message_ar: 'تفعيل أو تعديل الإضافات يتطلب رقم PIN المطور الخاص بـ NexSolutions',
              lockout_remaining_ms: entitlement.lockoutRemainingMs,
            });
            return;
          }
        }
        const actorId = session.userId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : resolveBranchDeviceId(db, branchId, defaultDeviceId);

        harness.setPluginEnabled(db, branchId, pluginId, enabled, { actorId, deviceId });
        sendJson(res, 200, {
          ok: true,
          plugins: harness.listPlugins(db, branchId),
          ui_slots: harness.getActiveUiSlots(db, branchId),
        });
        return;
      }

      // 11b. Unified Plugin Catalog & External Plugin Lifecycle
      if (method === 'GET' && pathname === '/api/plugins/catalog') {
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? defaultBranchId,
        );
        const catalog = pluginManager.listCatalogWithStatus(db, branchId);
        sendJson(res, 200, { ok: true, catalog });
        return;
      }

      if (method === 'POST' && pathname === '/api/plugins/external/install') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        if (enforceDeveloperPin) {
          const developerPin =
            typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
          const entitlement = await entitlementProvider.verifyEntitlement({
            branchId,
            developerPin,
            actorId: session.userId,
            allowTestBypass: options.allowLegacyTestBypass,
          });
          if (!entitlement.allowed) {
            sendJson(res, 403, {
              ok: false,
              error: entitlement.reason || 'DEVELOPER_PIN_REQUIRED',
              message_ar: 'تثبيت الإضافات الخارجية يتطلب رقم PIN المطور الخاص بـ NexSolutions',
              lockout_remaining_ms: entitlement.lockoutRemainingMs,
            });
            return;
          }
        }

        const rawManifest = body['manifest'];
        if (typeof rawManifest !== 'object' || rawManifest === null || Array.isArray(rawManifest)) {
          sendJson(res, 400, { ok: false, error: 'manifest is required' });
          return;
        }
        const rawFiles = body['files'];
        let files: Record<string, string> | undefined;
        if (rawFiles !== undefined) {
          if (typeof rawFiles !== 'object' || rawFiles === null || Array.isArray(rawFiles)) {
            sendJson(res, 400, { ok: false, error: 'INVALID_PLUGIN_FILES: files must be a JSON object' });
            return;
          }
          files = {};
          for (const [relPath, fileVal] of Object.entries(rawFiles as Record<string, unknown>)) {
            if (typeof fileVal !== 'string') {
              sendJson(res, 400, {
                ok: false,
                error: `INVALID_PLUGIN_FILE_CONTENT: '${relPath}' must be a string`,
              });
              return;
            }
            files[relPath] = fileVal;
          }
        }

        try {
          const installed = pluginManager.installExternalPlugin(
            rawManifest as ExternalPluginManifest,
            { files, overwrite: body['overwrite'] === true, db, branchId },
          );
          const catalog = pluginManager.listCatalogWithStatus(db, branchId);
          sendJson(res, 200, {
            ok: true,
            installed: installed.manifest,
            catalog,
            ui_slots: harness.getActiveUiSlots(db, branchId),
          });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          const isSecurityBlock =
            msg.startsWith('BOUNDARY_VIOLATION_DETECTED') ||
            msg.startsWith('BUILTIN_PLUGIN_ID_RESERVED') ||
            msg.startsWith('MANIFEST_OVERWRITE_FORBIDDEN') ||
            msg.startsWith('PATH_TRAVERSAL_DETECTED');
          sendJson(res, isSecurityBlock ? 403 : 400, { ok: false, error: msg });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/plugins/external/uninstall') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        const pluginId = typeof body['plugin_id'] === 'string' ? body['plugin_id'].trim() : '';
        if (!pluginId) {
          sendJson(res, 400, { ok: false, error: 'plugin_id is required' });
          return;
        }

        if (enforceDeveloperPin) {
          const developerPin =
            typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
          const entitlement = await entitlementProvider.verifyEntitlement({
            branchId,
            pluginId,
            developerPin,
            actorId: session.userId,
            allowTestBypass: options.allowLegacyTestBypass,
          });
          if (!entitlement.allowed) {
            sendJson(res, 403, {
              ok: false,
              error: entitlement.reason || 'DEVELOPER_PIN_REQUIRED',
              message_ar: 'إلغاء تثبيت الإضافات يتطلب رقم PIN المطور الخاص بـ NexSolutions',
              lockout_remaining_ms: entitlement.lockoutRemainingMs,
            });
            return;
          }
        }

        const uninstalled = pluginManager.uninstallExternalPlugin(pluginId, { db, branchId });
        const catalog = pluginManager.listCatalogWithStatus(db, branchId);
        sendJson(res, 200, {
          ok: true,
          uninstalled_path: uninstalled.removedPath,
          plugin_id: pluginId,
          catalog,
          ui_slots: harness.getActiveUiSlots(db, branchId),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/plugins/external/restore') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        const pluginId = typeof body['plugin_id'] === 'string' ? body['plugin_id'].trim() : '';
        if (!pluginId) {
          sendJson(res, 400, { ok: false, error: 'plugin_id is required' });
          return;
        }

        if (enforceDeveloperPin) {
          const developerPin =
            typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
          const entitlement = await entitlementProvider.verifyEntitlement({
            branchId,
            pluginId,
            developerPin,
            actorId: session.userId,
            allowTestBypass: options.allowLegacyTestBypass,
          });
          if (!entitlement.allowed) {
            sendJson(res, 403, {
              ok: false,
              error: entitlement.reason || 'DEVELOPER_PIN_REQUIRED',
              message_ar: 'استعادة الإضافات تتطلب رقم PIN المطور الخاص بـ NexSolutions',
              lockout_remaining_ms: entitlement.lockoutRemainingMs,
            });
            return;
          }
        }

        const restored = pluginManager.restoreExternalPlugin(pluginId, { db, branchId });
        const catalog = pluginManager.listCatalogWithStatus(db, branchId);
        sendJson(res, 200, {
          ok: true,
          restored: restored.manifest,
          plugin_id: pluginId,
          catalog,
          ui_slots: harness.getActiveUiSlots(db, branchId),
        });
        return;
      }

      const externalStoreMatch = /^\/api\/plugins\/external\/([^/]+)\/store$/.exec(pathname);
      if (externalStoreMatch && method === 'GET') {
        const pluginId = decodeURIComponent(externalStoreMatch[1] ?? '').trim();
        if (!pluginId) {
          sendJson(res, 400, { ok: false, error: 'plugin_id is required' });
          return;
        }
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? defaultBranchId,
        );
        if (!isPluginActiveForBranch(pluginManager, db, branchId, pluginId)) {
          sendJson(res, 403, {
            ok: false,
            error: `PLUGIN_NOT_ENABLED: plugin '${pluginId}' is not installed or enabled`,
          });
          return;
        }
        const storeKey = reqUrl.searchParams.get('key') ?? 'store';
        const data = pluginManager.readPluginStore(pluginId, storeKey);
        sendJson(res, 200, { ok: true, plugin_id: pluginId, store: data });
        return;
      }

      if (externalStoreMatch && method === 'POST') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const pluginId = decodeURIComponent(externalStoreMatch[1] ?? '').trim();
        if (!pluginId) {
          sendJson(res, 400, { ok: false, error: 'plugin_id is required' });
          return;
        }
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        if (!isPluginActiveForBranch(pluginManager, db, branchId, pluginId)) {
          sendJson(res, 403, {
            ok: false,
            error: `PLUGIN_NOT_ENABLED: plugin '${pluginId}' is not installed or enabled`,
          });
          return;
        }
        const storeKey =
          reqUrl.searchParams.get('key') ?? (typeof body['key'] === 'string' ? body['key'] : 'store');
        const data = (
          typeof body['data'] === 'object' && body['data'] !== null ? body['data'] : body
        ) as Record<string, unknown>;
        pluginManager.writePluginStore(pluginId, data, storeKey);
        sendJson(res, 200, { ok: true, plugin_id: pluginId, store: data });
        return;
      }

      if (method === 'POST' && pathname === '/api/plugins/external/journal') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        const pluginId = typeof body['plugin_id'] === 'string' ? body['plugin_id'].trim() : '';
        if (!pluginId || !isPluginActiveForBranch(pluginManager, db, branchId, pluginId)) {
          sendJson(res, 403, {
            ok: false,
            error: `PLUGIN_NOT_ENABLED: plugin '${pluginId}' is not installed or enabled for branch '${branchId}'`,
          });
          return;
        }
        const actorId = session.userId;
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : resolveBranchDeviceId(db, branchId, defaultDeviceId);
        const idempotencyKey =
          typeof body['idempotency_key'] === 'string' && body['idempotency_key'].trim()
            ? body['idempotency_key'].trim()
            : `ext_je_${crypto.randomUUID()}`;

        const postRes = executeRegisteredAction(
          'accounting.journal.postFromPlugin',
          {
            branch_id: branchId,
            plugin_id: pluginId,
            description: body['description'],
            lines: body['lines'],
            entry_date: body['entry_date'],
            period_id: body['period_id'],
            reference_type: body['reference_type'],
            reference_id: body['reference_id'],
          },
          {
            db,
            actorId,
            actorType: 'user',
            deviceId,
            idempotencyKey,
          },
        );
        sendJson(res, 200, { ok: true, data: postRes.data });
        return;
      }

      // 11c. NexPilot Local CLI Agents Auto-Connector & Developer Plugin Creator
      const filterVisibleConnections = (
        conns: ReturnType<typeof autoConnector.listConnections>,
      ): ReturnType<typeof autoConnector.listConnections> =>
        session.roleCode === 'owner'
          ? conns
          : conns.filter(
              (c) => !c.all_branches && (!session.branchId || c.branch_id === session.branchId),
            );

      if (method === 'GET' && pathname === '/api/nexpilot/agents') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const probe = reqUrl.searchParams.get('probe') === '1';
        const agents = agentScanner.scanAll({ probeVersion: probe });
        const connections = filterVisibleConnections(autoConnector.listConnections(db));
        sendJson(res, 200, { ok: true, agents, connections });
        return;
      }

      if (method === 'POST' && pathname === '/api/nexpilot/agents/connect') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const agentIdRaw = typeof body['agent_id'] === 'string' ? body['agent_id'].trim() : '';
        if (
          agentIdRaw !== 'claude' &&
          agentIdRaw !== 'codex' &&
          agentIdRaw !== 'gemini' &&
          agentIdRaw !== 'opencode' &&
          agentIdRaw !== 'agy'
        ) {
          sendJson(res, 400, { ok: false, error: 'Unsupported agent_id for auto-connect' });
          return;
        }
        const allBranches = body['all_branches'] === true;
        if (allBranches && session.roleCode !== 'owner') {
          sendJson(res, 403, {
            ok: false,
            error: 'OWNER_ROLE_REQUIRED_FOR_ALL_BRANCHES',
          });
          return;
        }
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        if (session.roleCode !== 'owner' && session.branchId && branchId !== session.branchId) {
          sendJson(res, 403, {
            ok: false,
            error: 'CROSS_BRANCH_CONNECT_DENIED',
          });
          return;
        }
        const existingConn = autoConnector.getConnection(db, agentIdRaw);
        if (
          session.roleCode !== 'owner' &&
          existingConn &&
          (existingConn.all_branches || (session.branchId && existingConn.branch_id !== session.branchId))
        ) {
          sendJson(res, 403, {
            ok: false,
            error: 'CROSS_BRANCH_CONNECT_DENIED',
          });
          return;
        }
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim()
            ? body['device_id'].trim()
            : resolveBranchDeviceId(db, branchId, defaultDeviceId);

        const connection = autoConnector.connectAgent(db, {
          agentId: agentIdRaw,
          branchId,
          allBranches,
          issuerUserId: session.userId,
          deviceId,
        });
        sendJson(res, 200, {
          ok: true,
          connection,
          connections: filterVisibleConnections(autoConnector.listConnections(db)),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/nexpilot/agents/disconnect') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const agentIdRaw = typeof body['agent_id'] === 'string' ? body['agent_id'].trim() : '';
        if (
          agentIdRaw !== 'claude' &&
          agentIdRaw !== 'codex' &&
          agentIdRaw !== 'gemini' &&
          agentIdRaw !== 'opencode' &&
          agentIdRaw !== 'agy'
        ) {
          sendJson(res, 400, { ok: false, error: 'Unsupported agent_id' });
          return;
        }
        const existingConn = autoConnector.getConnection(db, agentIdRaw);
        if (
          session.roleCode !== 'owner' &&
          existingConn &&
          (existingConn.all_branches || (session.branchId && existingConn.branch_id !== session.branchId))
        ) {
          sendJson(res, 403, {
            ok: false,
            error: 'CROSS_BRANCH_DISCONNECT_DENIED',
          });
          return;
        }
        const deviceId = resolveBranchDeviceId(db, defaultBranchId, defaultDeviceId);
        const result = autoConnector.disconnectAgent(db, {
          agentId: agentIdRaw,
          actorUserId: session.userId,
          deviceId,
          reason:
            typeof body['reason'] === 'string' && body['reason'].trim()
              ? body['reason'].trim()
              : 'nexpilot_ui_disconnect',
        });
        sendJson(res, 200, {
          ok: true,
          result,
          connections: filterVisibleConnections(autoConnector.listConnections(db)),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/nexpilot/creator/preview') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        const requestObj =
          typeof body['request'] === 'object' && body['request'] !== null
            ? (body['request'] as PluginCreatorRequest)
            : (body as unknown as PluginCreatorRequest);
        const recommendation = pluginCreator.checkDuplicatesAndRecommend(db, branchId, requestObj);
        const card = pluginCreator.buildCreationCard(requestObj);
        sendJson(res, 200, { ok: true, recommendation, card });
        return;
      }

      if (method === 'POST' && pathname === '/api/nexpilot/creator/build') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        const developerPin =
          typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
        const requestObj =
          typeof body['request'] === 'object' && body['request'] !== null
            ? (body['request'] as PluginCreatorRequest)
            : (body as unknown as PluginCreatorRequest);
        try {
          const built = await pluginCreator.createAndInstallPlugin(db, {
            branchId,
            developerPin,
            request: requestObj,
            actorId: session.userId,
            overwrite: body['overwrite'] === true,
            allowTestBypass: options.allowLegacyTestBypass || !enforceDeveloperPin,
          });
          sendJson(res, 200, {
            ok: true,
            created: built.card,
            installed_path: built.installedPath,
            boundary_scan: built.boundaryScan,
            self_checks: built.selfChecks,
            catalog: built.catalog,
            plugins: harness.listPlugins(db, branchId),
            ui_slots: harness.getActiveUiSlots(db, branchId),
          });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          const isForbiddenErr =
            msg.includes('DEVELOPER_PIN') ||
            msg.includes('LOCKED_OUT') ||
            msg.includes('BOUNDARY_VIOLATION_DETECTED') ||
            msg.includes('BUILTIN_PLUGIN_ID_RESERVED') ||
            msg.includes('MANIFEST_OVERWRITE_FORBIDDEN');
          sendJson(res, isForbiddenErr ? 403 : 400, {
            ok: false,
            error: msg,
          });
        }
        return;
      }

      // 12. Transfers, AI Proposals & Owner Parity Sync
      if (method === 'GET' && pathname === '/api/transfers') {
        const rows = db
          .prepare("SELECT value_json FROM settings WHERE key LIKE 'stock_transfer:%' ORDER BY updated_at DESC")
          .all() as unknown as Array<{ value_json: string }>;
        sendJson(res, 200, {
          ok: true,
          transfers: rows.map((r) => JSON.parse(r.value_json) as StockTransferRecord),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/proposals') {
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? defaultBranchId,
        );
        sendJson(res, 200, { ok: true, proposals: listProposals(db, { branchId }) });
        return;
      }

      if (method === 'POST' && pathname === '/api/proposals/create') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim().length > 0
            ? body['branch_id'].trim()
            : defaultBranchId,
        );
        const actionName =
          typeof body['action_name'] === 'string' ? body['action_name'].trim() : '';
        const summaryAr =
          typeof body['summary_ar'] === 'string' ? body['summary_ar'].trim() : '';
        if (!actionName || !summaryAr) {
          sendJson(res, 400, { ok: false, error: 'action_name and summary_ar are required' });
          return;
        }
        const payload =
          typeof body['payload'] === 'object' && body['payload'] !== null
            ? (body['payload'] as Record<string, unknown>)
            : {};
        const proposedByAgentId =
          typeof body['proposed_by_agent_id'] === 'string' && body['proposed_by_agent_id'].trim()
            ? body['proposed_by_agent_id'].trim()
            : 'nexpilot_ui_agent';

        const proposalInput = {
          branchId,
          actionName,
          payload,
          proposedByAgentId,
          summaryAr,
          actorType: 'user' as const,
          actorId: session.userId,
        };
        const proposal = createDryRunProposal(db, proposalInput);
        sendJson(res, 200, { ok: true, proposal });
        return;
      }

      if (method === 'POST' && pathname === '/api/proposals/approve') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const proposalId =
          typeof body['proposal_id'] === 'string' ? body['proposal_id'].trim() : '';
        const requestedApproverId =
          typeof body['approver_user_id'] === 'string' && body['approver_user_id'].trim().length > 0
            ? body['approver_user_id'].trim()
            : session.userId;
        const approverPin =
          typeof body['approver_pin'] === 'string' ? body['approver_pin'].trim() : '';
        if (!proposalId || !approverPin) {
          sendJson(res, 400, { ok: false, error: 'APPROVER_PIN_REQUIRED' });
          return;
        }
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim().length > 0
            ? body['device_id'].trim()
            : defaultDeviceId;
        const reason =
          typeof body['reason'] === 'string' && body['reason'].trim().length > 0
            ? body['reason'].trim()
            : undefined;

        const updated = approveAndExecuteProposal(db, {
          proposalId,
          approverUserId: requestedApproverId,
          approverPin,
          deviceId,
          reason,
        });
        sendJson(res, 200, { ok: true, proposal: updated });
        return;
      }

      if (method === 'POST' && pathname === '/api/proposals/reject') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const proposalId =
          typeof body['proposal_id'] === 'string' ? body['proposal_id'].trim() : '';
        const reason =
          typeof body['reason'] === 'string' && body['reason'].trim().length > 0
            ? body['reason'].trim()
            : 'تم الرفض من المالك';

        const updated = rejectProposal(db, {
          proposalId,
          reviewerUserId: session.userId,
          reason,
        });
        sendJson(res, 200, { ok: true, proposal: updated });
        return;
      }

      if (method === 'GET' && pathname === '/api/owner/summary') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? defaultBranchId,
        );
        const branchDevices = db
          .prepare(
            `SELECT b.id AS branch_id,
                    COALESCE((SELECT d.id FROM devices d WHERE d.branch_id = b.id AND d.is_active = 1 LIMIT 1), ?) AS device_id
             FROM branches b WHERE b.is_active = 1`,
          )
          .all(defaultDeviceId) as unknown as Array<{ branch_id: string; device_id: string }>;

        for (const bd of branchDevices) {
          captureBranchOperationsToSyncOutbox(db, {
            branchId: bd.branch_id,
            deviceId: bd.device_id,
          });
          captureBranchStockToSyncOutbox(db, {
            branchId: bd.branch_id,
            deviceId: bd.device_id,
          });
        }

        const syncReport = await syncEngine.syncOnce();
        const records = cloudTransport.getRecords();
        const localSummary = computeLocalOwnerBranchSummary(db, branchId);
        const cloudSummary = computeCloudOwnerBranchSummary(records, branchId);
        const parity = verifyOwnerDashboardParity(localSummary, cloudSummary);
        const cloudStockMatrix = computeCloudBranchStockMatrix(records);
        const stockParity = verifyBranchStockMatrixParity(db, cloudStockMatrix);

        sendJson(res, 200, {
          ok: true,
          branch_id: branchId,
          sync_report: syncReport,
          outbox_counts: syncEngine.getOutboxCounts(),
          summary: cloudSummary,
          parity,
          stock_matrix: cloudStockMatrix,
          stock_parity: stockParity,
          proposals: listProposals(db, { branchId }),
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${method} ${pathname}` });
    })().catch((err: unknown) => {
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, { ok: false, error: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : 'INTERNAL_ERROR';
      const status = mapErrorToHttpStatus(msg);
      sendJson(res, status, { ok: false, error: msg });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr !== null ? addr.port : port;
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;

  return {
    host,
    port: actualPort,
    url: `http://${displayHost}:${actualPort}`,
    getDb: () => dbRef.current,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((err) => {
          if (dbRef.current !== options.db) {
            try {
              dbRef.current.close();
            } catch {
              // ignore already closed
            }
          }
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
