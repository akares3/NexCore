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
  restoreEncryptedBackup,
  verifyPinOrPassword,
} from '@nexcore/core';
import { openDatabase } from '@nexcore/database';
import type { StockTransferRecord } from '@nexcore/inventory';
import {
  AgentAutoConnector,
  LocalAgentScanner,
  LocalTrainedModelAdapter,
  NexPilotPluginCreator,
  NexPilotProviderRegistry,
  NexPilotReportCreator,
} from '@nexcore/nexpilot';
import {
  CustomReportStore,
  LocalDeveloperPinProvider,
  NexCorePluginHarness,
  NexCorePluginManager,
  VERTICAL_PRESET_DEFINITIONS,
  getBranchActivePreset,
  isVerticalPresetName,
  listProposals,
  type ExternalPluginManifest,
  type NexCorePluginRuntime,
  type PluginEntitlementProvider,
  type VerticalPresetName,
} from '@nexcore/plugin-harness';
import {
  CloudSyncEngine,
  InMemoryCloudSyncTransport,
} from '@nexcore/sync-engine';
import { seedCairoDemoDatabase, seedFreshCompanyDatabase } from './demo-seed.js';
import {
  LocalPrintTransportProvider,
  PluginDisabledHttpError,
  createWebShellPluginRuntime,
  type PrintTransportProvider,
  type WebShellHookLogEntry,
} from './plugins/index.js';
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
  reportsDir?: string;
  ownerPwaPublicDir?: string;
}

export interface RunningWebShellServer {
  host: string;
  port: number;
  url: string;
  getDb: () => DatabaseSync;
  runtime: NexCorePluginRuntime;
  hookLog: readonly WebShellHookLogEntry[];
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

function defaultOwnerPwaDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const sibling = path.resolve(path.dirname(currentFile), '../../owner-pwa/public');
  if (fs.existsSync(path.join(sibling, 'index.html'))) {
    return sibling;
  }
  return path.resolve(process.cwd(), 'apps', 'owner-pwa', 'public');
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

const parsedJsonBodyCache = new WeakMap<http.IncomingMessage, Promise<Record<string, unknown>>>();

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const cached = parsedJsonBodyCache.get(req);
  if (cached) {
    return cached;
  }
  const promise = (async () => {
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
  })();
  parsedJsonBodyCache.set(req, promise);
  return promise;
}

function sanitizeFilenameSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function requireRole(roleCode: string, allowedRoles: readonly string[]): void {
  if (!allowedRoles.includes(roleCode)) {
    throw new HttpError(403, 'FORBIDDEN: ليس لديك صلاحية تنفيذ هذا الإجراء');
  }
}

function assertBranchAccess(
  session: { roleCode: string; branchId: string | null },
  targetBranchId: string | null | undefined,
): void {
  if (session.roleCode === 'owner' || !session.branchId || !targetBranchId) {
    return;
  }
  if (targetBranchId !== session.branchId) {
    throw new HttpError(
      403,
      `CROSS_BRANCH: branch '${targetBranchId}' is outside user branch '${session.branchId}'`,
    );
  }
}

function collectTargetBranchesFromPayload(
  db: DatabaseSync,
  rawPayload: Record<string, unknown>,
  depth = 0,
): { branchId: string | null; allowedBranches?: string[]; allBranches: string[] } {
  const readStr = (key: string): string | null => {
    const val = rawPayload[key];
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
  };
  const allBranches = new Set<string>();
  let primaryBranchId: string | null = null;
  let allowedBranches: string[] | undefined;

  const recordBranch = (b: string | null | undefined): void => {
    if (b && b.trim().length > 0) {
      const clean = b.trim();
      allBranches.add(clean);
      if (!primaryBranchId) primaryBranchId = clean;
    }
  };

  recordBranch(readStr('branch_id'));

  for (const whKey of ['warehouse_id', 'from_warehouse_id', 'to_warehouse_id'] as const) {
    const whId = readStr(whKey);
    if (whId) {
      const wh = db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(whId) as
        | { branch_id: string }
        | undefined;
      recordBranch(wh?.branch_id);
    }
  }

  const shiftId = readStr('shift_id');
  if (shiftId) {
    const sh = db.prepare('SELECT branch_id FROM shifts WHERE id = ?').get(shiftId) as
      | { branch_id: string }
      | undefined;
    recordBranch(sh?.branch_id);
  }

  const orderId = readStr('order_id');
  if (orderId) {
    const ord = db.prepare('SELECT branch_id FROM orders WHERE id = ?').get(orderId) as
      | { branch_id: string }
      | undefined;
    recordBranch(ord?.branch_id);
  }

  const ticketId = readStr('ticket_id');
  if (ticketId) {
    const kt = db
      .prepare('SELECT o.branch_id FROM kds_tickets k JOIN orders o ON o.id = k.order_id WHERE k.id = ?')
      .get(ticketId) as { branch_id: string } | undefined;
    recordBranch(kt?.branch_id);
  }

  const purchaseInvoiceId = readStr('purchase_invoice_id');
  if (purchaseInvoiceId) {
    const inv = db
      .prepare('SELECT branch_id FROM purchase_invoices WHERE id = ?')
      .get(purchaseInvoiceId) as { branch_id: string } | undefined;
    recordBranch(inv?.branch_id);
  }

  const backupId = readStr('backup_id');
  if (backupId) {
    const bkp = db.prepare('SELECT branch_id FROM backups_log WHERE id = ?').get(backupId) as
      | { branch_id: string }
      | undefined;
    recordBranch(bkp?.branch_id);
  }

  const transferId = readStr('transfer_id');
  if (transferId) {
    const row = db
      .prepare('SELECT branch_id, value_json FROM settings WHERE key = ?')
      .get(`stock_transfer:${transferId}`) as
      | { branch_id: string; value_json: string }
      | undefined;
    if (row) {
      let destBranchId: string | null = null;
      try {
        const parsed = JSON.parse(row.value_json) as { to_branch_id?: string };
        if (typeof parsed.to_branch_id === 'string') destBranchId = parsed.to_branch_id;
      } catch {
        // ignore invalid json
      }
      allowedBranches = [row.branch_id, ...(destBranchId ? [destBranchId] : [])];
      if (!primaryBranchId) primaryBranchId = row.branch_id;
    }
  }

  if (
    depth < 2 &&
    typeof rawPayload['payload'] === 'object' &&
    rawPayload['payload'] !== null &&
    !Array.isArray(rawPayload['payload'])
  ) {
    const nested = collectTargetBranchesFromPayload(
      db,
      rawPayload['payload'] as Record<string, unknown>,
      depth + 1,
    );
    for (const nb of nested.allBranches) {
      recordBranch(nb);
    }
    if (!allowedBranches && nested.allowedBranches) {
      allowedBranches = nested.allowedBranches;
    }
    if (!primaryBranchId && nested.branchId) {
      primaryBranchId = nested.branchId;
    }
  }

  return {
    branchId: primaryBranchId,
    ...(allowedBranches ? { allowedBranches } : {}),
    allBranches: Array.from(allBranches),
  };
}

function mapErrorToHttpStatus(message: string): number {
  if (message.includes('UNAUTHENTICATED')) {
    return 401;
  }
  if (
    message.includes('FORBIDDEN') ||
    message.includes('PLUGIN_DISABLED') ||
    message.includes('RBAC_DENIED') ||
    message.includes('DEVELOPER_PIN_REQUIRED') ||
    message.includes('DEVELOPER_PIN_LOCKED_OUT') ||
    message.includes('DEVELOPER_GATE_CORRUPTED') ||
    message.includes('INVALID_DEVELOPER_PIN') ||
    message.includes('APPROVER_ROLE_FORBIDDEN') ||
    message.includes('REVIEWER_ROLE_FORBIDDEN') ||
    message.includes('APPROVER_PIN_INVALID') ||
    message.includes('OWNER_PIN_REQUIRED') ||
    message.includes('OWNER_PIN_INVALID') ||
    message.includes('MANAGER_PIN_INVALID') ||
    message.includes('MANAGER_PIN_REQUIRED') ||
    message.includes('MANAGER_APPROVAL_REQUIRED') ||
    message.includes('CROSS_BRANCH') ||
    message.includes('BRANCH_ACCESS_DENIED') ||
    message.includes('PATH_FORBIDDEN') ||
    message.includes('PIN_LOCKED') ||
    message.includes('INVALID_PIN')
  ) {
    return 403;
  }
  if (
    message.includes('BACKUP_CORRUPT') ||
    message.includes('BACKUP_CHECKSUM_MISMATCH') ||
    message.includes('BACKUP_DECRYPTION_FAILED') ||
    message.includes('BACKUP_ENCRYPTION_INVALID')
  ) {
    return 422;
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
    message.includes('OPEN_SHIFT_BLOCKS_RESTORE') ||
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
  runtime?: NexCorePluginRuntime,
  session?: { roleCode: string; branchId: string | null },
): Record<string, unknown> {
  const branchId = resolveEffectiveBranchId(db, requestedBranchId);

  const org = db
    .prepare('SELECT id, name, default_currency FROM organizations LIMIT 1')
    .get() as unknown as { id: string; name: string; default_currency: string } | undefined;

  const allBranches = db
    .prepare(
      `SELECT b.id, b.code, b.name, b.address, b.phone, b.is_local_server, b.is_active,
              b.drawer_expense_max_piasters, b.cashier_max_shift_discount_piasters,
              b.shift_shortage_tolerance_piasters,
              COALESCE(
                (SELECT id FROM branch_tax_policies tp WHERE tp.branch_id = b.id ORDER BY policy_version DESC LIMIT 1),
                'tax_policy_br1_v1'
              ) AS tax_policy_id
       FROM branches b
       ORDER BY b.is_active DESC, b.is_local_server DESC, b.name ASC`,
    )
    .all() as unknown as Array<{
    id: string;
    code: string;
    name: string;
    address: string | null;
    phone: string | null;
    is_local_server: number;
    is_active: number;
    drawer_expense_max_piasters: number;
    cashier_max_shift_discount_piasters: number;
    shift_shortage_tolerance_piasters: number;
    tax_policy_id: string;
  }>;
  const branches = allBranches.filter((b) => b.is_active === 1);

  const allWarehouses = db
    .prepare(
      `SELECT w.id, w.branch_id, w.name, b.name AS branch_name, w.is_default_prep_warehouse, w.is_active
       FROM warehouses w
       JOIN branches b ON b.id = w.branch_id
       ORDER BY w.is_active DESC, w.is_default_prep_warehouse ASC, b.name ASC, w.name ASC`,
    )
    .all() as unknown as Array<{
    id: string;
    branch_id: string;
    name: string;
    branch_name: string;
    is_default_prep_warehouse: number;
    is_active: number;
  }>;
  const warehouses = allWarehouses.filter((w) => w.is_active === 1);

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
              s.tax_policy_id, s.status, s.opened_at, s.opening_float_piasters,
              COALESCE(
                (SELECT SUM(o.discount_piasters)
                 FROM orders o
                 WHERE o.shift_id = s.id
                   AND o.status NOT IN ('split_parent', 'merged', 'voided_before_prep', 'voided_after_prep')),
                0
              ) AS used_discount_piasters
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
        used_discount_piasters: number;
      }
    | undefined;

  const activeTaxPolicyId =
    openShift?.tax_policy_id ??
    allBranches.find((b) => b.id === branchId)?.tax_policy_id ??
    'tax_policy_br1_v1';
  const activeTaxPolicy = db
    .prepare(
      `SELECT id, tax_rate_bps, service_charge_bps, price_includes_tax
       FROM branch_tax_policies
       WHERE id = ?`,
    )
    .get(activeTaxPolicyId) as unknown as
    | {
        id: string;
        tax_rate_bps: number;
        service_charge_bps: number;
        price_includes_tax: number;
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
  const activePreset: VerticalPresetName = getBranchActivePreset(db, branchId);

  const roleCode = session?.roleCode ?? 'owner';
  const canBackOffice =
    roleCode === 'owner' || roleCode === 'manager' || roleCode === 'accountant';
  const isCashEnabled = harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexcash');
  const isKitchenEnabled = harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexkitchen');
  const isStockEnabled = harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexstock');
  const isBooksEnabled = harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexbooks');
  const isPilotEnabled = harness.isPluginEnabled(db, branchId, 'nexcore.plugin.nexpilot');

  const transferRows =
    canBackOffice && isStockEnabled
      ? (db
          .prepare("SELECT value_json FROM settings WHERE key LIKE 'stock_transfer:%' ORDER BY updated_at DESC")
          .all() as unknown as Array<{ value_json: string }>)
      : [];
  const allTransfers = transferRows.map((r) => JSON.parse(r.value_json) as StockTransferRecord);
  const transfers =
    roleCode === 'owner'
      ? allTransfers
      : allTransfers.filter((t) => t.from_branch_id === branchId || t.to_branch_id === branchId);

  const proposals = isPilotEnabled ? listProposals(db, { branchId }) : [];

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

  const printConfig = runtime
    ? runtime.resolveProvider<PrintTransportProvider>('printTransport').getBranchPrintConfig(db, branchId)
    : executeRegisteredAction(
        'core.printTemplate.list',
        { branch_id: branchId },
        { db, actorType: 'system' },
      ).data;

  return {
    organization: org ?? { id: 'org_default', name: 'NexSolutions', default_currency: 'EGP' },
    data_mode: parseDataMode(db),
    active_branch_id: branchId,
    branches,
    all_branches: allBranches,
    warehouses,
    all_warehouses: allWarehouses,
    print_config: printConfig,
    devices,
    categories,
    stock_matrix: matrixResult,
    item_metadata: metaByItemId,
    item_swatches: itemSwatches,
    open_shift: isCashEnabled ? (openShift ?? null) : null,
    tax_policy: activeTaxPolicy ?? {
      id: activeTaxPolicyId,
      tax_rate_bps: 1400,
      service_charge_bps: 1200,
      price_includes_tax: 1,
    },
    tables: isCashEnabled && isKitchenEnabled ? tables : [],
    users,
    roles,
    suppliers: isStockEnabled ? suppliers : [],
    expense_categories: isBooksEnabled ? expenseCategories : [],
    accounts: isBooksEnabled ? accounts : [],
    plugins,
    catalog: pluginManager ? pluginManager.listCatalogWithStatus(db, branchId) : [],
    ui_slots: uiSlots,
    active_preset: activePreset,
    available_presets: Object.values(VERTICAL_PRESET_DEFINITIONS),
    runtime_loaded_plugins: runtime ? runtime.listLoadedPlugins() : [],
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
  const ownerPwaDir = path.resolve(options.ownerPwaPublicDir ?? defaultOwnerPwaDir());
  const backupDir =
    options.backupDir ??
    (options.dbPath && options.dbPath !== ':memory:'
      ? path.resolve(path.dirname(options.dbPath), 'backups')
      : path.join(os.tmpdir(), 'nexcore-backups'));
  const reportsDir =
    options.reportsDir ??
    (options.dbPath && options.dbPath !== ':memory:'
      ? path.resolve(path.dirname(options.dbPath), 'reports')
      : path.join(os.tmpdir(), `nexcore-reports-${crypto.randomUUID().slice(0, 8)}`));

  const dbRef: { current: DatabaseSync } = { current: options.db };
  const initialSessionStore = options.sessionStore ?? new InMemorySessionStore();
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
  const initialEntitlementProvider: PluginEntitlementProvider =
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
      nexcoreDbPath:
        options.dbPath && options.dbPath !== ':memory:'
          ? path.resolve(options.dbPath)
          : undefined,
    });
  const initialCloudTransport = new InMemoryCloudSyncTransport();
  const nexpilotProviderRegistry = new NexPilotProviderRegistry([new LocalTrainedModelAdapter()]);
  const printTransportProvider = new LocalPrintTransportProvider();

  // Wire the real Everything-is-a-Plugin Runtime with all 5 Capability Seams & 7 official server plugins
  const { runtime, routeRegistry, hookLog } = createWebShellPluginRuntime(harness, {
    sessionStore: initialSessionStore,
    pluginEntitlement: initialEntitlementProvider,
    cloudSyncTransport: initialCloudTransport,
    printTransport: printTransportProvider,
    nexpilotProvider: nexpilotProviderRegistry,
  });

  const sessionStore = runtime.resolveProvider<InMemorySessionStore>('sessionStore');
  const entitlementProvider = runtime.resolveProvider<PluginEntitlementProvider>('pluginEntitlement');
  const pluginCreator =
    options.pluginCreator ??
    new NexPilotPluginCreator({
      pluginManager,
      entitlementProvider,
    });
  const reportCreator = new NexPilotReportCreator({
    store: new CustomReportStore({ reportsDir }),
    entitlementProvider,
  });
  let syncEngine = new CloudSyncEngine({
    db: dbRef.current,
    transport: runtime.resolveProvider<InMemoryCloudSyncTransport>('cloudSyncTransport'),
    batchSize: 500,
  });
  let disposeActiveCloudTransportSeam: (() => void) | null = null;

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
    const nextCloudTransport = new InMemoryCloudSyncTransport();
    if (disposeActiveCloudTransportSeam) {
      disposeActiveCloudTransportSeam();
    }
    disposeActiveCloudTransportSeam = runtime.registerProvider(
      'cloudSyncTransport',
      `in_memory_cloud_sync_transport_${crypto.randomUUID().slice(0, 8)}`,
      nextCloudTransport,
      { priority: 20 },
    );
    syncEngine = new CloudSyncEngine({
      db: dbRef.current,
      transport: runtime.resolveProvider<InMemoryCloudSyncTransport>('cloudSyncTransport'),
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

      // 0. Live Owner-Only Mobile PWA Hosting (/pulse & /pulse/* — offline assets before SPA fallback & auth gate)
      if (method === 'GET' && (pathname === '/pulse' || pathname.startsWith('/pulse/'))) {
        if (!harness.isPluginEnabled(db, defaultBranchId, 'nexcore.plugin.nexpulse')) {
          sendJson(res, 403, {
            ok: false,
            code: 'PLUGIN_DISABLED',
            plugin_id: 'nexcore.plugin.nexpulse',
            branch_id: defaultBranchId,
            error: `PLUGIN_DISABLED: plugin 'NexPulse' (nexcore.plugin.nexpulse) is disabled for branch '${defaultBranchId}'`,
          });
          return;
        }
        const subPath = pathname === '/pulse' || pathname === '/pulse/' ? 'index.html' : pathname.slice('/pulse/'.length);
        const safeSub = subPath === '' ? 'index.html' : subPath;
        const resolvedPulseAsset = path.resolve(ownerPwaDir, safeSub);
        if (
          (resolvedPulseAsset === ownerPwaDir || resolvedPulseAsset.startsWith(ownerPwaDir + path.sep)) &&
          fs.existsSync(resolvedPulseAsset) &&
          fs.statSync(resolvedPulseAsset).isFile()
        ) {
          sendStaticFile(res, resolvedPulseAsset);
          return;
        }
        sendJson(res, 404, { ok: false, error: 'Pulse asset not found' });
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
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
        sendJson(res, 200, {
          ok: true,
          data: buildBootstrapState(db, harness, branchId, pluginManager, runtime, session),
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

        if (
          actionName === 'accounting.journal.post' ||
          actionName === 'accounting.safe.transfer'
        ) {
          requireRole(session.roleCode, ['owner', 'accountant']);
        }
        if (actionName === 'accounting.openingBalance.set') {
          requireRole(session.roleCode, ['owner']);
          const ownerPinRaw =
            typeof body['owner_pin'] === 'string' && body['owner_pin'].trim()
              ? body['owner_pin'].trim()
              : typeof rawPayload['owner_pin'] === 'string' && rawPayload['owner_pin'].trim()
                ? rawPayload['owner_pin'].trim()
                : '';
          if (!ownerPinRaw) {
            sendJson(res, 403, {
              ok: false,
              error: 'OWNER_PIN_REQUIRED: تعيين الأرصدة الافتتاحية يتطلب رقم PIN المالك',
            });
            return;
          }
          const pinBranchId = resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
          const pinDevId = resolveBranchDeviceId(db, pinBranchId, defaultDeviceId);
          const pinCheckRes = executeRegisteredAction(
            'core.auth.verifyPin',
            { user_id: session.userId, pin_code: ownerPinRaw, device_id: pinDevId },
            {
              db,
              actorType: 'system',
              deviceId: pinDevId,
              idempotencyKey: `web_openbal_pin_${session.userId}_${crypto.randomUUID()}`,
            },
          ).data as { authenticated: boolean; locked: boolean };
          if (!pinCheckRes.authenticated) {
            sendJson(res, 403, {
              ok: false,
              error: pinCheckRes.locked ? 'ACCOUNT_LOCKED: الحساب مقفول مؤقتاً' : 'OWNER_PIN_INVALID: رقم PIN المالك غير صحيح',
            });
            return;
          }
        }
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
        const topLevelApproverValues = (
          [
            'approved_by_user_id',
            'approved_by',
            'approver_user_id',
            'manager_user_id',
            'closed_by_user_id',
          ] as const
        )
          .map((key) =>
            typeof rawPayload[key] === 'string' && rawPayload[key].trim().length > 0
              ? rawPayload[key].trim()
              : undefined,
          )
          .filter((v): v is string => v !== undefined);
        const settlementApproverValues: string[] = [];
        if (Array.isArray(rawPayload['settlements'])) {
          for (const item of rawPayload['settlements']) {
            if (item && typeof item === 'object' && !Array.isArray(item)) {
              const rec = item as Record<string, unknown>;
              if (
                typeof rec['approved_by_user_id'] === 'string' &&
                rec['approved_by_user_id'].trim().length > 0
              ) {
                settlementApproverValues.push(rec['approved_by_user_id'].trim());
              }
            }
          }
        }
        const uniquePayloadApprovers = Array.from(
          new Set([...topLevelApproverValues, ...settlementApproverValues]),
        );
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
            const inlineApproverPin =
              typeof rawPayload['approver_pin'] === 'string' &&
              rawPayload['approver_pin'].trim().length > 0
                ? rawPayload['approver_pin'].trim()
                : undefined;
            const actionVerifiesInlineApproverPin =
              (actionName === 'pos.order.overrideItemPrice' ||
                actionName === 'pos.order.applyDiscount') &&
              Boolean(inlineApproverPin);
            if (actionVerifiesInlineApproverPin && inlineApproverPin) {
              const inlineCheck = verifyManagerPinIfProvided(
                db,
                payloadApproverId,
                inlineApproverPin,
                deviceId,
              );
              if (!inlineCheck.ok) {
                sendJson(res, inlineCheck.status, { ok: false, error: inlineCheck.error });
                return;
              }
            } else if (!sessionIsSelfManagerOrOwner) {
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

        if (
          actionName.startsWith('reports.') &&
          'reports_dir' in rawPayload &&
          rawPayload['reports_dir'] !== undefined &&
          rawPayload['reports_dir'] !== null &&
          (typeof rawPayload['reports_dir'] !== 'string' || rawPayload['reports_dir'].trim() !== '')
        ) {
          sendJson(res, 403, {
            ok: false,
            error: 'REPORTS_DIR_OVERRIDE_FORBIDDEN: لا يمكن تمرير مسار تقارير خارجي عبر الطلبات',
          });
          return;
        }

        const effectiveActionPayload =
          actionName === 'reports.catalog.list' ||
          actionName === 'reports.custom.run' ||
          actionName === 'reports.export.generate'
            ? { ...rawPayload, reports_dir: reportsDir }
            : rawPayload;

        const targetResolution = collectTargetBranchesFromPayload(db, rawPayload);
        const nestedTargetAction =
          actionName === 'accounting.ledgerPreview' && typeof rawPayload['target_action'] === 'string'
            ? rawPayload['target_action'].trim()
            : '';
        const isTransferAction =
          actionName === 'inventory.transfer.dispatch' ||
          actionName === 'inventory.transfer.confirmReceive' ||
          nestedTargetAction === 'inventory.transfer.dispatch' ||
          nestedTargetAction === 'inventory.transfer.confirmReceive';
        if (actionName !== 'core.mcpToken.issue') {
          if (isTransferAction && targetResolution.allowedBranches && session.roleCode !== 'owner' && session.branchId) {
            if (!targetResolution.allowedBranches.includes(session.branchId)) {
              throw new HttpError(
                403,
                `CROSS_BRANCH: transfer is outside user branch '${session.branchId}'`,
              );
            }
          } else {
            for (const targetBranch of targetResolution.allBranches) {
              assertBranchAccess(session, targetBranch);
            }
            if (targetResolution.branchId) {
              assertBranchAccess(session, targetResolution.branchId);
            }
          }
        }

        const actionBranchId =
          (targetResolution.allowedBranches &&
          session.branchId &&
          targetResolution.allowedBranches.includes(session.branchId)
            ? session.branchId
            : targetResolution.branchId) ??
          session.branchId ??
          defaultBranchId;
        const result = executeRegisteredAction(actionName, effectiveActionPayload, {
          db,
          actorType: 'user',
          actorId,
          deviceId,
          idempotencyKey,
          overrideByUserId,
          reason,
          enforcePluginEntitlements: true,
          branchId: actionBranchId,
        });

        // Emit decoupled cross-plugin runtime hooks after committed POS actions
        if (actionName === 'pos.order.payAndComplete') {
          const orderId = typeof rawPayload['order_id'] === 'string' ? rawPayload['order_id'] : '';
          if (orderId) {
            const ordRow = db
              .prepare('SELECT branch_id, customer_id, total_piasters FROM orders WHERE id = ?')
              .get(orderId) as
              | { branch_id: string; customer_id: string | null; total_piasters: number }
              | undefined;
            if (ordRow) {
              runtime.emit('pos.order.completed', {
                db,
                branchId: ordRow.branch_id,
                orderId,
                customerId: ordRow.customer_id,
                totalPiasters: Number(ordRow.total_piasters),
                actorId,
              });
            }
          }
        } else if (actionName === 'pos.order.fireItems') {
          const orderId = typeof rawPayload['order_id'] === 'string' ? rawPayload['order_id'] : '';
          if (orderId) {
            const ordRow = db.prepare('SELECT branch_id FROM orders WHERE id = ?').get(orderId) as
              | { branch_id: string }
              | undefined;
            if (ordRow) {
              runtime.emit('pos.order.firedToKitchen', {
                db,
                branchId: ordRow.branch_id,
                orderId,
                actorId,
              });
            }
          }
        }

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
        const preset: VerticalPresetName = isVerticalPresetName(presetRaw) ? presetRaw : 'retail';

        const presetDef = VERTICAL_PRESET_DEFINITIONS[preset];
        const newlyUnlockedPlugins = presetDef.enabled_plugins.filter(
          (pid) => !harness.isPluginEnabled(db, defaultBranchId, pid),
        );
        if (
          enforceDeveloperPin &&
          !options.allowLegacyTestBypass &&
          newlyUnlockedPlugins.length > 0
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
                'تفعيل باقة تفتح إضافات غير مفعّلة للفرع الجديد يتطلب رقم PIN المطور الخاص بـ NexSolutions',
              lockout_remaining_ms: entitlement.lockoutRemainingMs,
            });
            return;
          }
        }

        const isHospitality = preset === 'fnb' || preset === 'hybrid';
        const setupRes = executeRegisteredAction(
          'inventory.branch.setup',
          {
            organization_id: organizationId,
            code: branchCode,
            name,
            address: address || undefined,
            phone: phone || undefined,
            warehouse_name: warehouseName,
            preset,
            vat_bps: 1400,
            service_charge_bps: isHospitality ? 1200 : 0,
            price_includes_tax: 1,
            service_charge_scope: isHospitality ? 'dine_in' : 'none',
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

      // 8b. Read-Only Document Connections & Activity Timeline Context API (Core Kernel)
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
        const contextPayload = executeRegisteredAction(
          'core.document.context',
          {
            doc_type: docType,
            doc_id: docId,
            ...(reqUrl.searchParams.get('branch_id')
              ? { branch_id: reqUrl.searchParams.get('branch_id') }
              : {}),
          },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: defaultDeviceId,
          },
        ).data;
        sendJson(res, 200, contextPayload);
        return;
      }

      // 10. Encrypted Backups & System Data Reset (Core Kernel)
      if (method === 'GET' && pathname === '/api/backups') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
        const result = executeRegisteredAction(
          'core.backup.list',
          { branch_id: branchId, limit: 30 },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
          },
        ).data as { backups: unknown[] };
        sendJson(res, 200, { ok: true, backups: result.backups });
        return;
      }

      if (method === 'POST' && pathname === '/api/backups/run') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(
          db,
          typeof body['branch_id'] === 'string' && body['branch_id'].trim()
            ? body['branch_id'].trim()
            : session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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

      if (method === 'GET' && pathname === '/api/audit') {
        requireRole(session.roleCode, ['owner', 'accountant', 'manager']);
        const requestedBranch = reqUrl.searchParams.get('branch_id')?.trim();
        let scopedBranch = requestedBranch;
        if (session.roleCode === 'manager') {
          const mgrBranch = session.branchId ?? defaultBranchId;
          if (requestedBranch && requestedBranch !== mgrBranch) {
            throw new HttpError(
              403,
              `CROSS_BRANCH: branch '${requestedBranch}' is outside user branch '${mgrBranch}'`,
            );
          }
          scopedBranch = mgrBranch;
        }
        const limitRaw = Number.parseInt(reqUrl.searchParams.get('limit') ?? '100', 10);
        const offsetRaw = Number.parseInt(reqUrl.searchParams.get('offset') ?? '0', 10);
        const auditRes = executeRegisteredAction(
          'core.audit.list',
          {
            ...(scopedBranch ? { branch_id: scopedBranch } : {}),
            ...(reqUrl.searchParams.get('from_date')
              ? { from_date: reqUrl.searchParams.get('from_date') }
              : {}),
            ...(reqUrl.searchParams.get('to_date')
              ? { to_date: reqUrl.searchParams.get('to_date') }
              : {}),
            ...(reqUrl.searchParams.get('action_name')
              ? { action_name: reqUrl.searchParams.get('action_name') }
              : {}),
            ...(reqUrl.searchParams.get('actor_type')
              ? { actor_type: reqUrl.searchParams.get('actor_type') }
              : {}),
            ...(reqUrl.searchParams.get('entity_type')
              ? { entity_type: reqUrl.searchParams.get('entity_type') }
              : {}),
            limit: Number.isInteger(limitRaw) ? limitRaw : 100,
            offset: Number.isInteger(offsetRaw) ? offsetRaw : 0,
          },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(
              db,
              scopedBranch ?? session.branchId ?? defaultBranchId,
              defaultDeviceId,
            ),
          },
        ).data as Record<string, unknown>;
        sendJson(res, 200, { ok: true, ...auditRes });
        return;
      }

      if (method === 'POST' && pathname === '/api/backups/verify') {
        requireRole(session.roleCode, ['owner', 'accountant', 'manager']);
        const body = await readJsonBody(req);
        const backupId = typeof body['backup_id'] === 'string' ? body['backup_id'].trim() : '';
        if (!backupId) {
          sendJson(res, 400, { ok: false, error: 'backup_id is required' });
          return;
        }
        const bkpRow = db
          .prepare('SELECT branch_id FROM backups_log WHERE id = ?')
          .get(backupId) as { branch_id: string } | undefined;
        if (!bkpRow) {
          sendJson(res, 404, { ok: false, error: `BACKUP_NOT_FOUND: '${backupId}'` });
          return;
        }
        assertBranchAccess(session, bkpRow.branch_id);
        const passphrase =
          typeof body['passphrase'] === 'string' && body['passphrase'].trim()
            ? body['passphrase'].trim()
            : undefined;

        const verified = executeRegisteredAction(
          'core.backup.verify',
          {
            backup_id: backupId,
            deep: true,
            ...(passphrase ? { passphrase } : {}),
          },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, bkpRow.branch_id, defaultDeviceId),
          },
        ).data;

        sendJson(res, 200, { ok: true, verification: verified });
        return;
      }

      if (method === 'POST' && pathname === '/api/backups/restore') {
        requireRole(session.roleCode, ['owner']);
        const body = await readJsonBody(req);
        const backupId = typeof body['backup_id'] === 'string' ? body['backup_id'].trim() : '';
        const ownerPin = typeof body['owner_pin'] === 'string' ? body['owner_pin'].trim() : '';
        if (!backupId) {
          sendJson(res, 400, { ok: false, error: 'backup_id is required' });
          return;
        }
        if (!ownerPin) {
          sendJson(res, 403, {
            ok: false,
            error: 'OWNER_PIN_REQUIRED: استرجاع النسخة الاحتياطية يتطلب رقم PIN المالك',
          });
          return;
        }

        const effectiveBranchId = resolveEffectiveBranchId(db, defaultBranchId);
        const deviceId = resolveBranchDeviceId(db, effectiveBranchId, defaultDeviceId);
        const pinVerify = executeRegisteredAction(
          'core.auth.verifyPin',
          { user_id: session.userId, pin_code: ownerPin, device_id: deviceId },
          {
            db,
            actorType: 'system',
            deviceId,
            idempotencyKey: `web_restore_pin_${session.userId}_${crypto.randomUUID()}`,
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

        const openShiftsRow = db
          .prepare("SELECT COUNT(*) AS cnt FROM shifts WHERE status = 'open'")
          .get() as { cnt: number } | undefined;
        if (Number(openShiftsRow?.cnt ?? 0) > 0) {
          sendJson(res, 409, {
            ok: false,
            error: 'OPEN_SHIFT_BLOCKS_RESTORE: لا يمكن استرجاع نسخة احتياطية أثناء وجود وردية مفتوحة',
          });
          return;
        }

        const bkpRow = db
          .prepare('SELECT id, branch_id FROM backups_log WHERE id = ?')
          .get(backupId) as { id: string; branch_id: string } | undefined;
        if (!bkpRow) {
          sendJson(res, 404, { ok: false, error: `BACKUP_NOT_FOUND: '${backupId}'` });
          return;
        }

        const passphrase =
          typeof body['passphrase'] === 'string' && body['passphrase'].trim()
            ? body['passphrase'].trim()
            : undefined;

        // 1. Deep isolated verification before touching live DB
        executeRegisteredAction(
          'core.backup.verify',
          {
            backup_id: backupId,
            deep: true,
            ...(passphrase ? { passphrase } : {}),
          },
          { db, actorType: 'user', actorId: session.userId, deviceId },
        );

        // 2. Stage decrypted backup into isolated temp DB path & validate integrity + row counts
        const stagePath = path.join(os.tmpdir(), `nexcore-restore-stage-${crypto.randomUUID()}.db`);
        let siblingSwapPath: string | null = null;
        try {
          restoreEncryptedBackup(db, {
            backupId,
            targetPath: stagePath,
            restoreDeviceId: deviceId,
            ...(passphrase ? { passphrase } : {}),
          });

          // 3. Create automatic pre_migration safety backup of current live DB before swap
          fs.mkdirSync(backupDir, { recursive: true });
          const safetyBackup = executeRegisteredAction(
            'core.backup.run',
            {
              branch_id: bkpRow.branch_id,
              backup_type: 'pre_migration',
              output_dir: backupDir,
              ...(passphrase ? { passphrase } : {}),
            },
            { db, actorType: 'user', actorId: session.userId, deviceId },
          ).data as { id: string; filePath: string };

          // 4. Atomic live DB swap (same-volume rename) + session invalidation
          let nextDb: DatabaseSync;
          if (options.dbPath && options.dbPath !== ':memory:') {
            try {
              dbRef.current.close();
            } catch {
              // ignore already closed
            }
            for (const suffix of ['-wal', '-shm']) {
              const target = `${options.dbPath}${suffix}`;
              if (fs.existsSync(target)) {
                fs.rmSync(target, { force: true });
              }
            }
            siblingSwapPath = path.join(
              path.dirname(options.dbPath),
              `.nexcore-restore-swap-${crypto.randomUUID()}.db`,
            );
            fs.copyFileSync(stagePath, siblingSwapPath);
            fs.renameSync(siblingSwapPath, options.dbPath);
            siblingSwapPath = null;
            nextDb = openDatabase({ dbPath: options.dbPath });
          } else {
            const liveFallbackPath = path.join(
              os.tmpdir(),
              `nexcore-restored-live-${crypto.randomUUID()}.db`,
            );
            fs.copyFileSync(stagePath, liveFallbackPath);
            if (dbRef.current !== options.db) {
              try {
                dbRef.current.close();
              } catch {
                // ignore
              }
            }
            nextDb = openDatabase({ dbPath: liveFallbackPath });
          }

          dbRef.current = nextDb;
          const nextCloudTransport = new InMemoryCloudSyncTransport();
          if (disposeActiveCloudTransportSeam) {
            disposeActiveCloudTransportSeam();
          }
          disposeActiveCloudTransportSeam = runtime.registerProvider(
            'cloudSyncTransport',
            `in_memory_cloud_sync_transport_${crypto.randomUUID().slice(0, 8)}`,
            nextCloudTransport,
            { priority: 20 },
          );
          syncEngine = new CloudSyncEngine({
            db: dbRef.current,
            transport: runtime.resolveProvider<InMemoryCloudSyncTransport>('cloudSyncTransport'),
            batchSize: 500,
          });
          sessionStore.clearAll();

          sendJson(
            res,
            200,
            {
              ok: true,
              restored: true,
              backup_id: backupId,
              safety_backup_id: safetyBackup.id,
              safety_backup_path: safetyBackup.filePath,
              integrity_check: 'ok',
            },
            { 'Set-Cookie': buildClearSessionCookieHeader() },
          );
          return;
        } finally {
          if (siblingSwapPath && fs.existsSync(siblingSwapPath)) {
            fs.rmSync(siblingSwapPath, { force: true });
          }
          for (const suffix of ['', '-wal', '-shm']) {
            const target = `${stagePath}${suffix}`;
            if (fs.existsSync(target)) {
              fs.rmSync(target, { force: true });
            }
          }
        }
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
            : session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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
        if (!isVerticalPresetName(presetRaw)) {
          sendJson(res, 400, {
            ok: false,
            error: 'preset must be retail, fnb, services, contracting, furniture, or hybrid',
          });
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
            : session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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
        const cascadeDependents = body['cascade_dependents'] === true;

        if (!enabled && !cascadeDependents) {
          const activeDepIds = harness.getActiveDependentPluginIds(db, branchId, pluginId);
          if (activeDepIds.length > 0) {
            const activeDepDetails = activeDepIds.map((depId) => {
              const depManifest = harness.getManifest(depId);
              return {
                id: depId,
                brand_name: depManifest?.brand_name ?? depId,
                title_ar: depManifest?.title_ar ?? depId,
              };
            });
            const namesAr = activeDepDetails.map((d) => d.brand_name).join('، ');
            sendJson(res, 409, {
              ok: false,
              error: `PLUGIN_HAS_ACTIVE_DEPENDENTS: cannot disable '${pluginId}' while dependent plugin(s) are enabled: ${activeDepIds.join(', ')}`,
              active_dependents: activeDepDetails,
              message_ar: `لا يمكن تعطيل هذه الإضافة لأنها مطلوبة من: ${namesAr}. يمكنك تعطيلها مع التابعين لها بضغطة واحدة.`,
            });
            return;
          }
        }

        const disabledIds =
          !enabled && cascadeDependents
            ? [...harness.getActiveDependentPluginIds(db, branchId, pluginId), pluginId]
            : [];
        harness.setPluginEnabled(
          db,
          branchId,
          pluginId,
          enabled,
          { actorId, deviceId },
          {},
          { cascadeDependents },
        );
        sendJson(res, 200, {
          ok: true,
          disabled_plugin_ids: disabledIds,
          plugins: harness.listPlugins(db, branchId),
          ui_slots: harness.getActiveUiSlots(db, branchId),
        });
        return;
      }

      // 11b. Unified Plugin Catalog & External Plugin Lifecycle
      if (method === 'GET' && pathname === '/api/plugins/catalog') {
        const branchId = resolveEffectiveBranchId(
          db,
          reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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
            : session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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
            : session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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
            : session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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
          reqUrl.searchParams.get('branch_id') ?? session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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
            : session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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
            : session.branchId ?? defaultBranchId,
        );
        assertBranchAccess(session, branchId);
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

      // 12. Dispatch to Registered Official Runtime Plugins (with real 403 PLUGIN_DISABLED enforcement)
      const handledByPlugin = await routeRegistry.dispatch({
        req,
        res,
        method,
        pathname,
        reqUrl,
        db,
        session,
        defaultBranchId,
        defaultDeviceId,
        harness,
        pluginManager,
        runtime,
        agentScanner,
        autoConnector,
        pluginCreator,
        reportCreator,
        reportsDir,
        enforceDeveloperPin,
        allowLegacyTestBypass: Boolean(options.allowLegacyTestBypass),
        getSyncEngine: () => syncEngine,
        readJsonBody,
        sendJson,
        requireRole,
        assertBranchAccess,
        resolveEffectiveBranchId,
        resolveBranchDeviceId,
        sanitizeFilenameSegment,
      });
      if (handledByPlugin) {
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${method} ${pathname}` });
    })().catch((err: unknown) => {
      if (err instanceof PluginDisabledHttpError) {
        sendJson(res, err.statusCode, {
          ok: false,
          code: err.code,
          plugin_id: err.pluginId,
          branch_id: err.branchId,
          error: err.message,
        });
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, { ok: false, error: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : 'INTERNAL_ERROR';
      const status = mapErrorToHttpStatus(msg);
      const code = msg.includes('PLUGIN_DISABLED') ? 'PLUGIN_DISABLED' : undefined;
      sendJson(res, status, { ok: false, ...(code ? { code } : {}), error: msg });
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
    runtime,
    hookLog,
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
