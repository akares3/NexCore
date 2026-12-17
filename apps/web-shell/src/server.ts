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
  DailyBackupScheduler,
  authenticateMcpToken,
  dispatchQueuedPrintJob,
  executeRegisteredAction,
  formatEscPosDocument,
  handleMcpJsonRpcRequest,
  readBranchShiftControls,
  readSecurityAutoLockConfig,
  resolveBranchDeviceId,
  resolveEffectiveBranchId,
  resolveHardwarePrintConfig,
  resolveProfileForPrintJob,
  resolveRequestedOrDefaultBranchId,
  restoreEncryptedBackup,
  revokeMcpTokensForSessionOrUser,
  verifyPinOrPassword,
  type JsonRpcResponseObject,
  type PrintJobRow,
  type PrinterTestPrintOutput,
} from '@nexcore/core';
import {
  applyV26CoreMigrations,
  applyV27Phase14Migrations,
  isV26SchemaApplied,
  isV27SchemaApplied,
  openDatabase,
} from '@nexcore/database';
import {
  AcpCliProviderAdapter,
  AgentAutoConnector,
  LocalAgentScanner,
  LocalTrainedModelAdapter,
  NexPilotChatOrchestrator,
  NexPilotPluginCreator,
  NexPilotProviderRegistry,
  NexPilotReportCreator,
  OllamaProviderAdapter,
  OpenAiCompatibleProviderAdapter,
} from '@nexcore/nexpilot';
import {
  CompositePluginEntitlementProvider,
  CustomReportStore,
  LocalDeveloperPinProvider,
  NexCorePluginHarness,
  NexCorePluginManager,
  OfflineEd25519LicenseProvider,
  VERTICAL_PRESET_DEFINITIONS,
  getBranchActivePreset,
  getSharedActionLicenseProvider,
  isVerticalPresetName,
  resolveDefaultReportsDir,
  resolveNexcoreHomeDir,
  setSharedActionLicenseProvider,
  type ExternalPluginManifest,
  type NexCorePluginRuntime,
  type PluginEntitlementProvider,
  type VerticalPresetName,
} from '@nexcore/plugin-harness';
import {
  CloudSyncEngine,
  createConfiguredCloudSyncTransport,
  resolveSupabaseEnvConfig,
  sanitizeSyncStatusSnapshot,
  type CloudSyncTransport,
  type SupabaseResolvedConfig,
} from '@nexcore/sync-engine';
import { seedCairoDemoDatabase, seedFreshCompanyDatabase } from './demo-seed.js';
import {
  LocalPrintTransportProvider,
  PluginDisabledHttpError,
  PluginLicenseHttpError,
  createWebShellPluginRuntime,
  resolvePrintConfig,
  type BootstrapEnrichContext,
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
  licenseProvider?: OfflineEd25519LicenseProvider;
  requireLicense?: boolean;
  nexcoreHome?: string;
  chatOrchestrator?: NexPilotChatOrchestrator;
  supabaseEnv?: Record<string, string | undefined>;
  enableBackgroundWorkers?: boolean;
  isDemoMode?: boolean;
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

function resolveHttpBranchId(
  db: DatabaseSync,
  session: { roleCode: string; branchId: string | null },
  explicitBranchId: string | null | undefined,
  fallbackBranchId: string,
): string {
  const trimmedExplicit =
    typeof explicitBranchId === 'string' && explicitBranchId.trim().length > 0
      ? explicitBranchId.trim()
      : null;
  if (trimmedExplicit) {
    assertBranchAccess(session, trimmedExplicit);
  }
  const branchId = resolveRequestedOrDefaultBranchId(
    db,
    trimmedExplicit,
    session.branchId ?? fallbackBranchId,
  );
  assertBranchAccess(session, branchId);
  return branchId;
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

  const expenseId = readStr('expense_id');
  if (expenseId) {
    const exp = db
      .prepare('SELECT branch_id FROM expenses WHERE id = ?')
      .get(expenseId) as { branch_id: string } | undefined;
    recordBranch(exp?.branch_id);
  }

  const stockCountId = readStr('stock_count_id');
  if (stockCountId) {
    const sc = db
      .prepare(
        `SELECT w.branch_id
         FROM stock_counts sc
         JOIN warehouses w ON w.id = sc.warehouse_id
         WHERE sc.id = ?`,
      )
      .get(stockCountId) as { branch_id: string } | undefined;
    recordBranch(sc?.branch_id);
  }

  const periodId = readStr('period_id');
  if (periodId) {
    const per = db
      .prepare('SELECT branch_id FROM accounting_periods WHERE id = ?')
      .get(periodId) as { branch_id: string } | undefined;
    recordBranch(per?.branch_id);
  }

  if (isV26SchemaApplied(db)) {
    const journalVoucherId = readStr('journal_voucher_id');
    if (journalVoucherId) {
      const jv = db
        .prepare('SELECT branch_id FROM journal_vouchers WHERE id = ?')
        .get(journalVoucherId) as { branch_id: string } | undefined;
      recordBranch(jv?.branch_id);
    }

    const paymentEntryId = readStr('payment_entry_id');
    if (paymentEntryId) {
      const pe = db
        .prepare('SELECT branch_id FROM payment_entries WHERE id = ?')
        .get(paymentEntryId) as { branch_id: string } | undefined;
      recordBranch(pe?.branch_id);
    }

    const pcvId = readStr('period_closing_voucher_id');
    if (pcvId) {
      const pcv = db
        .prepare('SELECT branch_id FROM period_closing_vouchers WHERE id = ?')
        .get(pcvId) as { branch_id: string } | undefined;
      recordBranch(pcv?.branch_id);
    }
  }

  if (isV27SchemaApplied(db)) {
    const v27Lookup: ReadonlyArray<readonly [field: string, table: string]> = [
      ['backoffice_expense_id', 'backoffice_expenses'],
      ['supplier_bill_id', 'supplier_bills'],
      ['fixed_asset_id', 'fixed_assets'],
      ['wallet_id', 'custody_wallets'],
      ['from_wallet_id', 'custody_wallets'],
      ['to_wallet_id', 'custody_wallets'],
      ['revenue_source_id', 'custody_revenue_sources'],
      ['tx_id', 'custody_transactions'],
    ];
    for (const [field, table] of v27Lookup) {
      const entityId = readStr(field);
      if (!entityId) continue;
      const row = db
        .prepare(`SELECT branch_id FROM ${table} WHERE id = ?`)
        .get(entityId) as { branch_id: string } | undefined;
      recordBranch(row?.branch_id);
    }
  }

  const backupId = readStr('backup_id');
  if (backupId) {
    const bkp = db.prepare('SELECT branch_id FROM backups_log WHERE id = ?').get(backupId) as
      | { branch_id: string }
      | undefined;
    recordBranch(bkp?.branch_id);
  }

  const jobId = readStr('job_id');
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
    recordBranch(pj?.branch_id);
  }

  const transferId = readStr('transfer_id');
  if (transferId) {
    let resolvedFromBranch: string | null = null;
    let resolvedToBranch: string | null = null;
    if (isV26SchemaApplied(db)) {
      const sqlTrf = db
        .prepare('SELECT from_branch_id, to_branch_id FROM stock_transfers WHERE id = ?')
        .get(transferId) as { from_branch_id: string; to_branch_id: string } | undefined;
      if (sqlTrf) {
        resolvedFromBranch = sqlTrf.from_branch_id;
        resolvedToBranch = sqlTrf.to_branch_id;
      }
    }
    if (!resolvedFromBranch) {
      const row = db
        .prepare('SELECT branch_id, value_json FROM settings WHERE key = ?')
        .get(`stock_transfer:${transferId}`) as
        | { branch_id: string; value_json: string }
        | undefined;
      if (row) {
        resolvedFromBranch = row.branch_id;
        try {
          const parsed = JSON.parse(row.value_json) as { to_branch_id?: string };
          if (typeof parsed.to_branch_id === 'string') resolvedToBranch = parsed.to_branch_id;
        } catch {
          // ignore invalid json
        }
      }
    }
    if (resolvedFromBranch) {
      allowedBranches = [resolvedFromBranch, ...(resolvedToBranch ? [resolvedToBranch] : [])];
      if (!primaryBranchId) primaryBranchId = resolvedFromBranch;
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
    message.includes('LICENSE_EXPIRED') ||
    message.includes('INVALID_LICENSE_SIGNATURE') ||
    message.includes('LICENSE_MACHINE_MISMATCH') ||
    message.includes('RBAC_DENIED') ||
    message.includes('OWNER_OR_DELEGATION_REQUIRED') ||
    message.includes('OWNER_ONLY') ||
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
  if (
    message.includes('TOO_MANY_ATTEMPTS') ||
    message.includes('RATE_LIMIT') ||
    message.includes('QUEUE_FULL')
  ) {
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
  session?: { roleCode: string; branchId: string | null; userId?: string },
  extras?: {
    licenseProvider?: OfflineEd25519LicenseProvider;
    supabaseConfig?: SupabaseResolvedConfig;
    syncEngine?: CloudSyncEngine;
    lastSyncError?: string | null;
  },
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

  const plugins = harness.listPlugins(db, branchId);
  const uiSlots = harness.getActiveUiSlots(db, branchId);
  const activePreset: VerticalPresetName = getBranchActivePreset(db, branchId);

  const printProvider = runtime?.tryResolveProvider<PrintTransportProvider>('printTransport');
  const printConfig = printProvider
    ? printProvider.getBranchPrintConfig(db, branchId)
    : resolvePrintConfig(db, branchId);
  const hardwarePrintConfig = printProvider
    ? printProvider.getHardwareConfig(db, branchId)
    : resolveHardwarePrintConfig(db, branchId);

  const licenseStatus = extras?.licenseProvider
    ? extras.licenseProvider.getStatus()
    : new OfflineEd25519LicenseProvider().getStatus();

  const supabaseConfig = extras?.supabaseConfig ?? {
    configured: false as const,
    mode: 'offline_only' as const,
    host: null,
  };
  const outboxCounts = extras?.syncEngine
    ? extras.syncEngine.getOutboxCounts()
    : { pending: 0, synced: 0, failed: 0, total: 0 };
  const lastSyncedRow = db
    .prepare("SELECT MAX(synced_at) AS last_synced_at FROM sync_outbox WHERE status = 'synced'")
    .get() as { last_synced_at: string | null } | undefined;
  const cloudSyncStatus = sanitizeSyncStatusSnapshot(
    supabaseConfig,
    outboxCounts,
    lastSyncedRow?.last_synced_at ?? null,
    extras?.lastSyncError ?? null,
  );

  const openShiftTaxRow = db
    .prepare(
      `SELECT tax_policy_id
       FROM shifts
       WHERE branch_id = ? AND status = 'open'
       ORDER BY opened_at DESC
       LIMIT 1`,
    )
    .get(branchId) as { tax_policy_id: string } | undefined;
  const activeTaxPolicyId =
    openShiftTaxRow?.tax_policy_id ??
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

  const suppliersCnt = Number(
    (
      db.prepare('SELECT COUNT(*) AS cnt FROM suppliers WHERE is_active = 1').get() as
        | { cnt: number }
        | undefined
    )?.cnt ?? 0,
  );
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

  const bootstrapPayload: Record<string, unknown> = {
    organization: org ?? { id: 'org_default', name: 'NexSolutions', default_currency: 'EGP' },
    data_mode: parseDataMode(db),
    active_branch_id: branchId,
    branches,
    all_branches: allBranches,
    warehouses,
    all_warehouses: allWarehouses,
    print_config: printConfig,
    hardware_print_config: hardwarePrintConfig,
    license_status: licenseStatus,
    cloud_sync_status: cloudSyncStatus,
    devices,
    categories,
    stock_matrix: matrixResult,
    item_metadata: metaByItemId,
    item_swatches: itemSwatches,
    item_modifiers: {},
    open_shift: null,
    tax_policy: activeTaxPolicy ?? {
      id: activeTaxPolicyId,
      tax_rate_bps: 1400,
      service_charge_bps: 1200,
      price_includes_tax: 1,
    },
    tables: [],
    users,
    roles,
    suppliers: [],
    expense_categories: [],
    accounts: [],
    plugins,
    catalog: pluginManager ? pluginManager.listCatalogWithStatus(db, branchId) : [],
    ui_slots: uiSlots,
    active_preset: activePreset,
    available_presets: Object.values(VERTICAL_PRESET_DEFINITIONS),
    runtime_loaded_plugins: runtime ? runtime.listLoadedPlugins() : [],
    transfers: [],
    proposals: [],
    setup_progress: {
      branches_count: branches.length,
      warehouses_count: warehouses.length,
      suppliers_count: suppliersCnt,
      items_count: matrixResult.items.length,
      purchases_count: purchasesCnt,
      orders_count: ordersCnt,
      customers_count: customersCnt,
      has_open_shift: Boolean(openShiftTaxRow),
    },
  };

  if (runtime) {
    const enrichCtx: BootstrapEnrichContext = {
      db,
      branchId,
      session,
      harness,
      runtime,
      payload: bootstrapPayload,
    };
    runtime.emit('bootstrap.enrich', enrichCtx);
  }

  return bootstrapPayload;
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
  const isTestRuntime =
    process.env['VITEST'] === 'true' || process.env['NODE_ENV'] === 'test';
  const envNexcoreHome = process.env['NEXCORE_HOME']?.trim() || undefined;
  const nexcoreHome =
    options.nexcoreHome ??
    envNexcoreHome ??
    (isTestRuntime && options.dbPath && options.dbPath !== ':memory:'
      ? path.dirname(path.resolve(options.dbPath))
      : resolveNexcoreHomeDir());

  const reportsDir =
    options.reportsDir ??
    (isTestRuntime
      ? options.dbPath && options.dbPath !== ':memory:'
        ? path.resolve(path.dirname(options.dbPath), 'reports')
        : path.join(os.tmpdir(), `nexcore-reports-${crypto.randomUUID().slice(0, 8)}`)
      : resolveDefaultReportsDir());

  // Fail fast if NEXCORE_SUPABASE_URL / NEXCORE_SUPABASE_KEY are partially or invalidly configured;
  // stay cleanly in silent offline_only mode when both are unset.
  const supabaseConfig = resolveSupabaseEnvConfig(options.supabaseEnv ?? process.env);

  applyV26CoreMigrations(options.db);
  applyV27Phase14Migrations(options.db);
  const dbRef: { current: DatabaseSync } = { current: options.db };
  let serverClosed = false;
  let lastSyncError: string | null = null;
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

  const effectiveIsDemoMode =
    options.isDemoMode ??
    (() => {
      const seedRow = dbRef.current
        .prepare("SELECT value_json FROM settings WHERE key = 'app:data_mode' AND branch_id = 'GLOBAL'")
        .get() as { value_json: string } | undefined;
      if (seedRow) {
        try {
          const parsed = JSON.parse(seedRow.value_json) as { mode?: string };
          return parsed.mode === 'demo';
        } catch {
          return false;
        }
      }
      return Boolean(dbRef.current.prepare("SELECT 1 FROM items WHERE id = 'item_tee_blk_l'").get());
    })();

  const isProdLicenseRequired =
    options.requireLicense ??
    (process.env['NODE_ENV'] === 'production' && !effectiveIsDemoMode);

  const licenseProvider =
    options.licenseProvider ??
    new OfflineEd25519LicenseProvider({
      nexcoreHome,
      requireLicense: isProdLicenseRequired,
    });
  const previousSharedLicenseProvider = getSharedActionLicenseProvider();
  setSharedActionLicenseProvider(licenseProvider);

  const pinProvider =
    options.developerPinProvider instanceof LocalDeveloperPinProvider
      ? options.developerPinProvider
      : new LocalDeveloperPinProvider({ nexcoreHome });
  const initialEntitlementProvider: PluginEntitlementProvider =
    options.developerPinProvider && !(options.developerPinProvider instanceof LocalDeveloperPinProvider)
      ? options.developerPinProvider
      : new CompositePluginEntitlementProvider({
          pinProvider,
          licenseProvider,
          harness,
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
  const initialCloudTransport: CloudSyncTransport = createConfiguredCloudSyncTransport({
    config: supabaseConfig,
    branchId: defaultBranchId,
  });
  const openCodeAdapter = new AcpCliProviderAdapter('opencode');
  const agyAdapter = new AcpCliProviderAdapter('agy');
  const ollamaAdapter = new OllamaProviderAdapter();
  const directApiAdapter = new OpenAiCompatibleProviderAdapter({ nexcoreHome });
  const nexpilotProviderRegistry = new NexPilotProviderRegistry([
    openCodeAdapter,
    agyAdapter,
    ollamaAdapter,
    directApiAdapter,
    new LocalTrainedModelAdapter(),
  ]);
  const chatOrchestrator =
    options.chatOrchestrator ??
    new NexPilotChatOrchestrator({
      nexcoreHome,
      adapters: {
        opencode: openCodeAdapter,
        agy: agyAdapter,
        ollama: ollamaAdapter,
        'direct-api': directApiAdapter,
      },
    });
  const printTransportProvider = new LocalPrintTransportProvider();

  // Wire the real Everything-is-a-Plugin Runtime with all 5 Capability Seams & 8 official server plugins
  const { runtime, routeRegistry, hookLog } = createWebShellPluginRuntime(harness, {
    sessionStore: initialSessionStore,
    pluginEntitlement: initialEntitlementProvider,
    cloudSyncTransport: initialCloudTransport,
    printTransport: printTransportProvider,
    nexpilotProvider: nexpilotProviderRegistry,
    licenseProvider,
    chatOrchestrator,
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
    transport: runtime.resolveProvider<CloudSyncTransport>('cloudSyncTransport'),
    batchSize: 500,
  });
  let disposeActiveCloudTransportSeam: (() => void) | null = null;

  const enableBackgroundWorkers = options.enableBackgroundWorkers ?? !isTestRuntime;
  let backupScheduler: DailyBackupScheduler | null = null;
  let printPollTimer: ReturnType<typeof setInterval> | null = null;
  let dbSwapInProgress = false;

  const isFileLockError = (err: unknown): boolean => {
    const rawCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? (err as { code?: unknown }).code
        : undefined;
    const code = typeof rawCode === 'string' ? rawCode : '';
    const msg = err instanceof Error ? err.message : String(err);
    return (
      code === 'EPERM' ||
      code === 'EBUSY' ||
      code === 'EACCES' ||
      /\b(EPERM|EBUSY|EACCES)\b/.test(msg)
    );
  };

  const rebuildSyncEngineForActiveDb = (): void => {
    syncEngine.stop();
    const nextCloudTransport = createConfiguredCloudSyncTransport({
      config: supabaseConfig,
      branchId: defaultBranchId,
    });
    if (disposeActiveCloudTransportSeam) {
      disposeActiveCloudTransportSeam();
    }
    disposeActiveCloudTransportSeam = runtime.registerProvider(
      'cloudSyncTransport',
      `configured_cloud_sync_transport_${crypto.randomUUID().slice(0, 8)}`,
      nextCloudTransport,
      { priority: 20 },
    );
    syncEngine = new CloudSyncEngine({
      db: dbRef.current,
      transport: runtime.resolveProvider<CloudSyncTransport>('cloudSyncTransport'),
      batchSize: 500,
    });
    if (enableBackgroundWorkers && !serverClosed && supabaseConfig.configured) {
      syncEngine.start(15_000);
    }
  };

  const startBackgroundWorkers = (): void => {
    if (!enableBackgroundWorkers || serverClosed) {
      return;
    }
    if (!backupScheduler) {
      backupScheduler = new DailyBackupScheduler({
        db: dbRef.current,
        getDb: () => (serverClosed || dbSwapInProgress ? null : dbRef.current),
        defaultBranchId,
        outputDir: backupDir,
      });
      backupScheduler.start(60_000);
    }
    if (!printPollTimer) {
      printPollTimer = setInterval(() => {
        if (serverClosed || dbSwapInProgress) return;
        try {
          const activeDb = dbRef.current;
          const queuedBranches = activeDb
            .prepare(
              `SELECT DISTINCT COALESCE(o.branch_id, o2.branch_id, ?) AS branch_id
               FROM print_jobs pj
               LEFT JOIN orders o ON o.id = pj.order_id
               LEFT JOIN kds_tickets kt ON kt.id = pj.ticket_id
               LEFT JOIN orders o2 ON o2.id = kt.order_id
               WHERE pj.status = 'queued'`,
            )
            .all(defaultBranchId) as Array<{ branch_id: string }>;
          for (const row of queuedBranches) {
            void dispatchQueuedPrintJob(activeDb, { branchId: row.branch_id, maxAttempts: 1 }).catch(
              () => {
                // Non-blocking worker flush
              },
            );
          }
        } catch {
          // Ignore transient closed/swapped DB handles in background print worker
        }
      }, 4_000);
      printPollTimer.unref?.();
    }
    if (supabaseConfig.configured) {
      syncEngine.start(15_000);
    }
  };
  startBackgroundWorkers();

  const performDatabaseReset = (
    mode: 'empty' | 'demo',
    orgName?: string,
    branchName?: string,
  ): DatabaseSync => {
    dbSwapInProgress = true;
    try {
      syncEngine.stop();
      let nextDb: DatabaseSync;
      if (options.onResetDatabase) {
        nextDb = options.onResetDatabase(mode, orgName, branchName);
      } else if (options.dbPath && options.dbPath !== ':memory:') {
        try {
          dbRef.current.close();
        } catch {
          // ignore already closed
        }
        try {
          for (const suffix of ['', '-wal', '-shm']) {
            const target = `${options.dbPath}${suffix}`;
            if (fs.existsSync(target)) {
              fs.rmSync(target, { force: true, maxRetries: 3, retryDelay: 50 });
            }
          }
          nextDb = openDatabase({ dbPath: options.dbPath });
          if (mode === 'empty') {
            seedFreshCompanyDatabase(nextDb, { organizationName: orgName, branchName });
          } else {
            seedCairoDemoDatabase(nextDb);
          }
        } catch (resetErr: unknown) {
          if (fs.existsSync(options.dbPath)) {
            try {
              dbRef.current = openDatabase({ dbPath: options.dbPath });
              rebuildSyncEngineForActiveDb();
            } catch {
              // keep original error below
            }
          }
          if (isFileLockError(resetErr)) {
            throw new HttpError(
              409,
              'DB_RESET_LOCKED: تعذّر إعادة تهيئة قاعدة البيانات لأن الملف مستخدم حالياً من عملية أخرى. تم إعادة فتح قاعدة البيانات السابقة بأمان دون فقدان بيانات — أغلق أي برنامج آخر يفتح الملف ثم أعد المحاولة.',
            );
          }
          const detail = resetErr instanceof Error ? resetErr.message : String(resetErr);
          throw new HttpError(
            500,
            `DB_RESET_FAILED: تعذّر إعادة تهيئة قاعدة البيانات وتمت إعادة فتح القاعدة السابقة بأمان (${detail})`,
          );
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
      rebuildSyncEngineForActiveDb();
      lastSyncError = null;
      return nextDb;
    } finally {
      dbSwapInProgress = false;
    }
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

      // 0. Pre-Auth Plugin Hook (e.g. Owner-Only Mobile PWA static hosting on /pulse)
      const handledPreauth = runtime.bail<boolean>('http.preauth', {
        req,
        res,
        method,
        pathname,
        db,
        defaultBranchId,
        harness,
        ownerPwaDir,
        sendJson,
        sendStaticFile,
      });
      if (handledPreauth) {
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

      if (method === 'POST' && pathname === '/mcp') {
        const authHeader =
          typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
        const providedBearer = authHeader.startsWith('Bearer ')
          ? authHeader.slice('Bearer '.length)
          : undefined;
        const auth = authenticateMcpToken(providedBearer, '', db, {
          isAuthSessionActive: (sid) => sessionStore.getSession(sid) !== null,
        });
        if (!auth.authorized) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        for await (const chunk of req) {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
          totalBytes += buf.length;
          if (totalBytes > MAX_JSON_BODY_BYTES) {
            sendJson(res, 413, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'PAYLOAD_TOO_LARGE' },
            });
            return;
          }
          chunks.push(buf);
        }
        const rawBody = Buffer.concat(chunks).toString('utf8').trim();
        let parsedRpc: unknown = {};
        if (rawBody) {
          try {
            parsedRpc = JSON.parse(rawBody);
          } catch (parseErr: unknown) {
            const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
            sendJson(res, 400, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: `Parse error: ${msg}` },
            });
            return;
          }
        }
        if (Array.isArray(parsedRpc)) {
          const responses = parsedRpc
            .map((item) => handleMcpJsonRpcRequest(item, { db, auth }))
            .filter((r): r is JsonRpcResponseObject => r !== null);
          if (responses.length === 0) {
            res.writeHead(202);
            res.end();
            return;
          }
          sendJson(res, 200, responses);
          return;
        }
        const rpcResponse = handleMcpJsonRpcRequest(parsedRpc, { db, auth });
        if (rpcResponse === null) {
          res.writeHead(202);
          res.end();
          return;
        }
        sendJson(res, 200, rpcResponse);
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
            `SELECT u.id, u.name, u.branch_id, u.pin_code_hash, r.code AS role_code, r.name AS role_name, r.max_order_discount_bps
             FROM users u
             JOIN roles r ON r.id = u.role_id
             WHERE u.id = ?`,
          )
          .get(targetUserId) as unknown as {
          id: string;
          name: string;
          branch_id: string | null;
          pin_code_hash: string;
          role_code: string;
          role_name: string;
          max_order_discount_bps: number;
        };

        const mustChangeDefaultPin =
          !effectiveIsDemoMode &&
          userRow.pin_code_hash !== 'seeded_unprovisioned_pin_hash' &&
          verifyPinOrPassword('0000', userRow.pin_code_hash);

        const priorSession = sessionStore.getSessionFromRequest(req);
        if (priorSession) {
          sessionStore.deleteSession(priorSession.sid);
          try {
            revokeMcpTokensForSessionOrUser(db, {
              authSessionId: priorSession.sid,
              subjectUserId: priorSession.userId,
              reason: 'user_switch_login',
            });
          } catch {
            // Non-blocking revocation
          }
        }

        const session = sessionStore.createSession({
          userId: userRow.id,
          roleCode: userRow.role_code,
          branchId: userRow.branch_id,
          name: userRow.name,
        });

        const safeUser = {
          id: userRow.id,
          name: userRow.name,
          branch_id: userRow.branch_id,
          role_code: userRow.role_code,
          role_name: userRow.role_name,
          max_order_discount_bps: userRow.max_order_discount_bps,
          must_change_default_pin: mustChangeDefaultPin,
        };

        sendJson(
          res,
          200,
          { ok: true, user: safeUser, must_change_default_pin: mustChangeDefaultPin },
          { 'Set-Cookie': buildSessionCookieHeader(session.sid, SESSION_TTL_SECONDS) },
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const activeSession = sessionStore.getSessionFromRequest(req);
        sessionStore.deleteSessionFromRequest(req);
        if (activeSession) {
          try {
            revokeMcpTokensForSessionOrUser(db, {
              authSessionId: activeSession.sid,
              subjectUserId: activeSession.userId,
              reason: 'user_logout',
            });
          } catch {
            // Non-blocking revocation
          }
        }
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': buildClearSessionCookieHeader() },
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/lock') {
        const activeSession = sessionStore.getSessionFromRequest(req);
        sessionStore.deleteSessionFromRequest(req);
        if (activeSession) {
          try {
            revokeMcpTokensForSessionOrUser(db, {
              authSessionId: activeSession.sid,
              subjectUserId: activeSession.userId,
              reason: 'screen_auto_lock',
            });
          } catch {
            // Non-blocking revocation
          }
        }
        sendJson(
          res,
          200,
          { ok: true, locked: true },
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
            `SELECT u.id, u.name, u.branch_id, u.is_active, u.pin_code_hash, r.code AS role_code, r.name AS role_name, r.max_order_discount_bps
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
              pin_code_hash: string;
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

        const mustChangeDefaultPin =
          !effectiveIsDemoMode &&
          userRow.pin_code_hash !== 'seeded_unprovisioned_pin_hash' &&
          verifyPinOrPassword('0000', userRow.pin_code_hash);

        sendJson(res, 200, {
          ok: true,
          must_change_default_pin: mustChangeDefaultPin,
          user: {
            id: userRow.id,
            name: userRow.name,
            branch_id: userRow.branch_id,
            role_code: userRow.role_code,
            role_name: userRow.role_name,
            max_order_discount_bps: userRow.max_order_discount_bps,
            must_change_default_pin: mustChangeDefaultPin,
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

      if (method === 'POST' && pathname === '/api/auth/change-pin') {
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
        const deviceId = resolveBranchDeviceId(db, branchId, defaultDeviceId);
        const changed = executeRegisteredAction(
          'core.user.changeOwnPin',
          body,
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId,
            branchId,
          },
        ).data;
        sendJson(res, 200, { ok: true, result: changed });
        return;
      }

      if (method === 'GET' && pathname === '/api/security/auto-lock') {
        const cfg = executeRegisteredAction(
          'core.security.getAutoLock',
          {},
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: defaultDeviceId,
          },
        ).data;
        sendJson(res, 200, { ok: true, config: cfg });
        return;
      }

      if (method === 'POST' && pathname === '/api/security/auto-lock') {
        requireRole(session.roleCode, ['owner']);
        const body = await readJsonBody(req);
        const cfg = executeRegisteredAction(
          'core.security.saveAutoLock',
          body,
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: defaultDeviceId,
          },
        ).data;
        sendJson(res, 200, { ok: true, config: cfg });
        return;
      }

      if (method === 'GET' && pathname === '/api/shifts/controls') {
        const branchId = resolveHttpBranchId(
          db,
          session,
          reqUrl.searchParams.get('branch_id'),
          defaultBranchId,
        );
        const controls = executeRegisteredAction(
          'core.shiftControls.get',
          { branch_id: branchId },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
            branchId,
          },
        ).data;
        sendJson(res, 200, { ok: true, controls });
        return;
      }

      if (method === 'POST' && pathname === '/api/shifts/controls') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
        );
        const controls = executeRegisteredAction(
          'core.shiftControls.save',
          { ...body, branch_id: branchId },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
            branchId,
          },
        ).data;
        sendJson(res, 200, { ok: true, controls });
        return;
      }

      if (method === 'GET' && pathname === '/api/bootstrap') {
        const branchId = resolveHttpBranchId(
          db,
          session,
          reqUrl.searchParams.get('branch_id'),
          defaultBranchId,
        );
        const bootData = buildBootstrapState(db, harness, branchId, pluginManager, runtime, session, {
          licenseProvider,
          supabaseConfig,
          syncEngine,
          lastSyncError,
        });
        bootData['security_auto_lock'] = readSecurityAutoLockConfig(db, branchId);
        bootData['shift_controls'] = readBranchShiftControls(db, branchId);
        sendJson(res, 200, {
          ok: true,
          data: bootData,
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
            ? { ...(body['payload'] as Record<string, unknown>) }
            : {};
        if (
          (actionName === 'accounting.period.reopen' ||
            actionName === 'accounting.periodClosing.cancel') &&
          typeof body['owner_pin'] === 'string' &&
          body['owner_pin'].trim().length > 0 &&
          typeof rawPayload['owner_pin'] !== 'string'
        ) {
          rawPayload['owner_pin'] = body['owner_pin'].trim();
        }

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
          const targetBranchId = resolveHttpBranchId(
            db,
            session,
            typeof rawPayload['branch_id'] === 'string' ? rawPayload['branch_id'] : undefined,
            defaultBranchId,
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

        if (actionName.startsWith('core.license.')) {
          if (actionName === 'core.license.activate') {
            requireRole(session.roleCode, ['owner']);
          }
          for (const forbiddenKey of ['nexcore_home', 'license_file_path', 'machine_id_seed'] as const) {
            if (
              forbiddenKey in rawPayload &&
              rawPayload[forbiddenKey] !== undefined &&
              rawPayload[forbiddenKey] !== null &&
              (typeof rawPayload[forbiddenKey] !== 'string' ||
                rawPayload[forbiddenKey].trim() !== '')
            ) {
              sendJson(res, 403, {
                ok: false,
                error: `LICENSE_OVERRIDE_FORBIDDEN: لا يمكن تمرير ${forbiddenKey} خارجياً عبر الطلبات`,
              });
              return;
            }
          }
        }

        const effectiveActionPayload =
          actionName === 'reports.catalog.list' ||
          actionName === 'reports.custom.run' ||
          actionName === 'reports.export.generate'
            ? { ...rawPayload, reports_dir: reportsDir }
            : actionName.startsWith('core.license.')
              ? {
                  ...rawPayload,
                  ...(nexcoreHome ? { nexcore_home: nexcoreHome } : {}),
                  license_file_path: licenseProvider.getLicenseFilePath(),
                }
              : actionName === 'core.mcpToken.issue'
                ? {
                    ...rawPayload,
                    auth_session_id: rawSession.sid,
                    subject_user_id:
                      typeof rawPayload['subject_user_id'] === 'string' &&
                      rawPayload['subject_user_id'].trim().length > 0
                        ? rawPayload['subject_user_id'].trim()
                        : session.userId,
                  }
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
              const hwConfig = printTransportProvider.getHardwareConfig(db, ordRow.branch_id);
              if (hwConfig.auto_print_receipt && hwConfig.transport_mode !== 'browser_preview') {
                setImmediate(() => {
                  if (serverClosed || dbRef.current !== db) {
                    return;
                  }
                  void printTransportProvider.dispatchQueuedJobs(db, ordRow.branch_id).catch(() => {
                    // Non-blocking background print: jobs remain safely queued/retried in print_jobs
                  });
                });
              }
            }
          }
        } else if (actionName === 'pos.order.fireItems' || actionName === 'pos.order.refirePrep') {
          const orderId = typeof rawPayload['order_id'] === 'string' ? rawPayload['order_id'] : '';
          if (orderId) {
            const ordRow = db.prepare('SELECT branch_id FROM orders WHERE id = ?').get(orderId) as
              | { branch_id: string }
              | undefined;
            if (ordRow) {
              if (actionName === 'pos.order.fireItems') {
                runtime.emit('pos.order.firedToKitchen', {
                  db,
                  branchId: ordRow.branch_id,
                  orderId,
                  actorId,
                });
              }
              setImmediate(() => {
                if (serverClosed || dbRef.current !== db) {
                  return;
                }
                void printTransportProvider.dispatchQueuedJobs(db, ordRow.branch_id).catch(() => {
                  // Non-blocking prep print flush
                });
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
        const branchId = resolveHttpBranchId(
          db,
          session,
          reqUrl.searchParams.get('branch_id'),
          defaultBranchId,
        );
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

      if (method === 'GET' && pathname === '/api/backups/schedule') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const scheduleData = executeRegisteredAction(
          'core.backup.getSchedule',
          { nexcore_home: nexcoreHome },
          { db, actorType: 'user', actorId: session.userId, deviceId: defaultDeviceId },
        ).data;
        sendJson(res, 200, { ok: true, ...(scheduleData as Record<string, unknown>) });
        return;
      }

      if (method === 'POST' && pathname === '/api/backups/schedule') {
        requireRole(session.roleCode, ['owner']);
        const body = await readJsonBody(req);
        const scheduleData = executeRegisteredAction(
          'core.backup.saveSchedule',
          body,
          { db, actorType: 'user', actorId: session.userId, deviceId: defaultDeviceId },
        ).data;
        sendJson(res, 200, { ok: true, ...(scheduleData as Record<string, unknown>) });
        return;
      }

      if (method === 'POST' && pathname === '/api/backups/run') {
        requireRole(session.roleCode, ['owner', 'manager', 'accountant']);
        const body = await readJsonBody(req);
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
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
          dbSwapInProgress = true;
          try {
            syncEngine.stop();
            let nextDb: DatabaseSync;
            if (options.dbPath && options.dbPath !== ':memory:') {
              try {
                dbRef.current.close();
              } catch {
                // ignore already closed
              }
              try {
                for (const suffix of ['-wal', '-shm']) {
                  const target = `${options.dbPath}${suffix}`;
                  if (fs.existsSync(target)) {
                    fs.rmSync(target, { force: true, maxRetries: 3, retryDelay: 50 });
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
              } catch (swapErr: unknown) {
                if (fs.existsSync(options.dbPath)) {
                  try {
                    dbRef.current = openDatabase({ dbPath: options.dbPath });
                    rebuildSyncEngineForActiveDb();
                  } catch {
                    // preserve original swap error
                  }
                }
                if (isFileLockError(swapErr)) {
                  throw new HttpError(
                    409,
                    'DB_RESTORE_LOCKED: تعذّر استبدال ملف قاعدة البيانات لأنه مستخدم مؤقتاً من عملية أخرى. تم إعادة فتح القاعدة الحالية بأمان — حاول مجدداً بعد ثوانٍ.',
                  );
                }
                throw swapErr;
              }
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
            rebuildSyncEngineForActiveDb();
            lastSyncError = null;
            sessionStore.clearAll();
          } finally {
            dbSwapInProgress = false;
          }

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
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
        );
        const presetRaw = typeof body['preset'] === 'string' ? body['preset'].trim() : '';
        if (!isVerticalPresetName(presetRaw)) {
          sendJson(res, 400, {
            ok: false,
            error: 'preset must be retail, fnb, services, contracting, furniture, or hybrid',
          });
          return;
        }
        const presetDef = VERTICAL_PRESET_DEFINITIONS[presetRaw];
        const developerPin =
          typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
        if (enforceDeveloperPin && !options.allowLegacyTestBypass) {
          const entitlement = await entitlementProvider.verifyEntitlement({
            branchId,
            pluginId: `preset:${presetRaw}`,
            operation: 'enable',
            developerPin,
            actorId: session.userId,
            allowTestBypass: options.allowLegacyTestBypass,
          });
          if (!entitlement.allowed) {
            const code = entitlement.reason?.includes('LICENSE_EXPIRED')
              ? 'LICENSE_EXPIRED'
              : entitlement.reason?.includes('LICENSE_MACHINE_MISMATCH')
                ? 'LICENSE_MACHINE_MISMATCH'
                : entitlement.reason?.includes('INVALID_LICENSE_SIGNATURE')
                  ? 'INVALID_LICENSE_SIGNATURE'
                  : undefined;
            sendJson(res, 403, {
              ok: false,
              ...(code ? { code } : {}),
              error: entitlement.reason || 'DEVELOPER_PIN_REQUIRED',
              message_ar: 'تفعيل أو تعديل الإضافات يتطلب رقم PIN المطور الخاص بـ NexSolutions',
              lockout_remaining_ms: entitlement.lockoutRemainingMs,
            });
            return;
          }
        }
        for (const pid of presetDef.enabled_plugins) {
          const licenseCheck = licenseProvider.checkPluginEntitlement(
            pid,
            harness.getManifest(pid),
          );
          if (!licenseCheck.allowed) {
            sendJson(res, 403, {
              ok: false,
              code: licenseCheck.errorCode ?? 'LICENSE_EXPIRED',
              plugin_id: pid,
              error: licenseCheck.reason ?? 'LICENSE_EXPIRED',
            });
            return;
          }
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
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
        );
        const pluginId = typeof body['plugin_id'] === 'string' ? body['plugin_id'].trim() : '';
        const enabled = body['enabled'] === true || body['enabled'] === 1;
        if (!pluginId) {
          sendJson(res, 400, { ok: false, error: 'plugin_id is required' });
          return;
        }
        const developerPin =
          typeof body['developer_pin'] === 'string' ? body['developer_pin'].trim() : undefined;
        const entitlement = await entitlementProvider.verifyEntitlement({
          branchId,
          pluginId,
          operation: enabled ? 'enable' : 'disable',
          developerPin,
          actorId: session.userId,
          allowTestBypass: Boolean(options.allowLegacyTestBypass || !enforceDeveloperPin),
        });
        if (!entitlement.allowed) {
          const code = entitlement.reason?.includes('LICENSE_EXPIRED')
            ? 'LICENSE_EXPIRED'
            : entitlement.reason?.includes('LICENSE_MACHINE_MISMATCH')
              ? 'LICENSE_MACHINE_MISMATCH'
              : entitlement.reason?.includes('INVALID_LICENSE_SIGNATURE')
                ? 'INVALID_LICENSE_SIGNATURE'
                : undefined;
          sendJson(res, 403, {
            ok: false,
            ...(code ? { code } : {}),
            error: entitlement.reason || 'DEVELOPER_PIN_REQUIRED',
            message_ar: 'تفعيل أو تعديل الإضافات يتطلب رقم PIN المطور الخاص بـ NexSolutions',
            lockout_remaining_ms: entitlement.lockoutRemainingMs,
          });
          return;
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
        const branchId = resolveHttpBranchId(
          db,
          session,
          reqUrl.searchParams.get('branch_id'),
          defaultBranchId,
        );
        const catalog = pluginManager.listCatalogWithStatus(db, branchId);
        sendJson(res, 200, { ok: true, catalog });
        return;
      }

      if (method === 'POST' && pathname === '/api/plugins/external/install') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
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
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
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
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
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
        const branchId = resolveHttpBranchId(
          db,
          session,
          reqUrl.searchParams.get('branch_id'),
          defaultBranchId,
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
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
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
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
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

      // 11c. Core Kernel Licensing & Thermal Printing Hardware Routes
      if (method === 'GET' && pathname === '/api/license/status') {
        const branchId = resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
        const actionStatus = executeRegisteredAction(
          'core.license.status',
          {
            ...(nexcoreHome ? { nexcore_home: nexcoreHome } : {}),
            license_file_path: licenseProvider.getLicenseFilePath(),
          },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
            branchId,
          },
        ).data;
        const effectiveStatus = options.licenseProvider
          ? licenseProvider.getStatus()
          : actionStatus;
        sendJson(res, 200, { ok: true, status: effectiveStatus });
        return;
      }

      if (method === 'POST' && pathname === '/api/license/activate') {
        requireRole(session.roleCode, ['owner']);
        const body = await readJsonBody(req);
        const branchId = resolveEffectiveBranchId(db, session.branchId ?? defaultBranchId);
        const activated = executeRegisteredAction(
          'core.license.activate',
          {
            license_key: body['license_key'],
            ...(nexcoreHome ? { nexcore_home: nexcoreHome } : {}),
            license_file_path: licenseProvider.getLicenseFilePath(),
          },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
            branchId,
          },
        ).data as Record<string, unknown>;
        sendJson(res, 200, { ok: true, ...activated });
        return;
      }

      if (method === 'GET' && pathname === '/api/printer/hardware') {
        const branchId = resolveHttpBranchId(
          db,
          session,
          reqUrl.searchParams.get('branch_id'),
          defaultBranchId,
        );
        const config = executeRegisteredAction(
          'core.printer.getHardwareConfig',
          { branch_id: branchId },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
            branchId,
          },
        ).data;
        sendJson(res, 200, { ok: true, config });
        return;
      }

      if (method === 'POST' && pathname === '/api/printer/hardware') {
        requireRole(session.roleCode, ['owner', 'manager']);
        const body = await readJsonBody(req);
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
        );
        const config = executeRegisteredAction(
          'core.printer.saveHardwareConfig',
          { ...body, branch_id: branchId },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
            branchId,
          },
        ).data;
        sendJson(res, 200, { ok: true, config });
        return;
      }

      if (method === 'POST' && pathname === '/api/printer/test-print') {
        const body = await readJsonBody(req);
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
        );
        const orderIdRaw = typeof body['order_id'] === 'string' ? body['order_id'].trim() : '';
        if (orderIdRaw) {
          const ordRow = db
            .prepare('SELECT branch_id FROM orders WHERE id = ?')
            .get(orderIdRaw) as { branch_id: string } | undefined;
          if (ordRow) {
            assertBranchAccess(session, ordRow.branch_id);
            if (ordRow.branch_id !== branchId) {
              throw new HttpError(
                403,
                `CROSS_BRANCH: order '${orderIdRaw}' belongs to branch '${ordRow.branch_id}', not '${branchId}'`,
              );
            }
          }
        }
        const testRes = executeRegisteredAction(
          'core.printer.testPrint',
          { ...body, branch_id: branchId },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
            branchId,
          },
        ).data as PrinterTestPrintOutput;

        const requestedProfile =
          typeof body['profile'] === 'string' && body['profile'].trim()
            ? body['profile'].trim()
            : typeof body['station'] === 'string' && body['station'].trim()
              ? body['station'].trim()
              : undefined;
        let finalResult: PrinterTestPrintOutput = testRes;
        if (testRes.status === 'queued' && !testRes.preview_only) {
          const hwConfig = printTransportProvider.getHardwareConfig(db, branchId);
          const resolvedProfile = resolveProfileForPrintJob(
            hwConfig,
            {
              document_type:
                requestedProfile === 'kitchen' || requestedProfile === 'bar'
                  ? 'prep_ticket'
                  : 'receipt',
              printer_name: requestedProfile ?? hwConfig.windows_printer_name,
            },
            requestedProfile,
          );
          const profilePrintConfig = { ...hwConfig, ...resolvedProfile };
          if (testRes.enqueued_in_db) {
            try {
              const runRes = await dispatchQueuedPrintJob(db, {
                branchId,
                transport: printTransportProvider.createTransport(profilePrintConfig),
              });
              const updatedRow = db
                .prepare('SELECT status, error FROM print_jobs WHERE id = ?')
                .get(testRes.job_id) as { status: 'queued' | 'printed' | 'failed'; error: string | null } | undefined;
              finalResult = {
                ...testRes,
                dispatched: runRes.printed > 0 || updatedRow?.status === 'printed',
                status: updatedRow?.status ?? (runRes.printed > 0 ? 'printed' : 'failed'),
                error: updatedRow?.error ?? testRes.error,
              };
            } catch (dispatchErr: unknown) {
              finalResult = {
                ...testRes,
                dispatched: false,
                status: 'failed',
                error: dispatchErr instanceof Error ? dispatchErr.message : String(dispatchErr),
              };
            }
          } else {
            const transport = printTransportProvider.createTransport(profilePrintConfig);
            const syntheticRow: PrintJobRow = {
              id: testRes.job_id,
              order_id: null,
              ticket_id: null,
              round_number: 1,
              printer_name:
                resolvedProfile.transport_mode === 'windows_spooler'
                  ? resolvedProfile.windows_printer_name
                  : requestedProfile
                    ? `${requestedProfile}_printer`
                    : 'receipt_printer_1',
              document_type: 'reprint',
              payload_json: JSON.stringify({ test: true, branch_id: branchId }),
              status: 'queued',
              attempts: 1,
              error: null,
              source_print_job_id: null,
              idempotency_key: testRes.job_id,
              created_by: session.userId,
              printing_started_at: new Date().toISOString(),
              printed_at: null,
              created_at: new Date().toISOString(),
            };
            try {
              const escPosBytes =
                testRes.escpos_bytes_base64.length > 0
                  ? Buffer.from(testRes.escpos_bytes_base64, 'base64')
                  : formatEscPosDocument(syntheticRow, {
                      paperWidth: resolvedProfile.paper_width,
                      openCashDrawer: hwConfig.open_cash_drawer,
                    });
              await Promise.resolve(transport.send(syntheticRow, escPosBytes));
              finalResult = { ...testRes, dispatched: true, status: 'printed', error: null };
            } catch (sendErr: unknown) {
              finalResult = {
                ...testRes,
                dispatched: false,
                status: 'failed',
                error: sendErr instanceof Error ? sendErr.message : String(sendErr),
              };
            }
          }
        }

        sendJson(res, 200, { ok: true, result: finalResult });
        return;
      }

      if (method === 'GET' && pathname === '/api/printer/queue') {
        const branchId = resolveHttpBranchId(
          db,
          session,
          reqUrl.searchParams.get('branch_id'),
          defaultBranchId,
        );
        const statusParam = reqUrl.searchParams.get('status')?.trim();
        const limitRaw = reqUrl.searchParams.get('limit');
        const limitVal = limitRaw !== null ? Number.parseInt(limitRaw, 10) : undefined;
        const queueRes = executeRegisteredAction(
          'core.printer.queueList',
          {
            branch_id: branchId,
            ...(statusParam ? { status: statusParam } : {}),
            ...(limitVal !== undefined && Number.isInteger(limitVal) ? { limit: limitVal } : {}),
          },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
            branchId,
          },
        ).data as Record<string, unknown>;
        sendJson(res, 200, { ok: true, ...queueRes });
        return;
      }

      if (method === 'POST' && pathname === '/api/printer/retry') {
        const body = await readJsonBody(req);
        const branchId = resolveHttpBranchId(
          db,
          session,
          typeof body['branch_id'] === 'string' ? body['branch_id'] : undefined,
          defaultBranchId,
        );
        const retryRes = executeRegisteredAction(
          'core.printer.retryFailed',
          { ...body, branch_id: branchId },
          {
            db,
            actorType: 'user',
            actorId: session.userId,
            deviceId: resolveBranchDeviceId(db, branchId, defaultDeviceId),
            branchId,
          },
        ).data as { retried_count: number; retried_job_ids: string[] };

        let workerResult: unknown = null;
        if (retryRes.retried_count > 0) {
          try {
            workerResult = await printTransportProvider.dispatchQueuedJobs(db, branchId);
          } catch {
            workerResult = null;
          }
        }
        sendJson(res, 200, {
          ok: true,
          ...retryRes,
          ...(workerResult ? { worker_result: workerResult } : {}),
        });
        return;
      }

      // 12. Dispatch to Registered Official Runtime Plugins (with real 403 PLUGIN_DISABLED & license enforcement)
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
        licenseProvider,
        agentScanner,
        autoConnector,
        pluginCreator,
        reportCreator,
        reportsDir,
        enforceDeveloperPin,
        allowLegacyTestBypass: Boolean(options.allowLegacyTestBypass),
        getSyncEngine: () => syncEngine,
        getSupabaseConfig: () => supabaseConfig,
        getLastSyncError: () => lastSyncError,
        setLastSyncError: (nextErr) => {
          lastSyncError = nextErr;
        },
        getChatOrchestrator: () => chatOrchestrator,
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
      if (err instanceof PluginLicenseHttpError) {
        sendJson(res, err.statusCode, {
          ok: false,
          code: err.code,
          plugin_id: err.pluginId,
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
      const code = msg.includes('PLUGIN_DISABLED')
        ? 'PLUGIN_DISABLED'
        : msg.includes('LICENSE_EXPIRED')
          ? 'LICENSE_EXPIRED'
          : msg.includes('LICENSE_MACHINE_MISMATCH')
            ? 'LICENSE_MACHINE_MISMATCH'
            : msg.includes('INVALID_LICENSE_SIGNATURE')
              ? 'INVALID_LICENSE_SIGNATURE'
              : undefined;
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
        serverClosed = true;
        if (printPollTimer) {
          clearInterval(printPollTimer);
          printPollTimer = null;
        }
        backupScheduler?.stop();
        syncEngine.stop();
        if (getSharedActionLicenseProvider() === licenseProvider) {
          setSharedActionLicenseProvider(previousSharedLicenseProvider);
        }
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
