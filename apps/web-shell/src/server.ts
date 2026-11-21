import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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
import type { StockTransferRecord } from '@nexcore/inventory';
import {
  NexCorePluginHarness,
  approveAndExecuteProposal,
  createDryRunProposal,
  listProposals,
  rejectProposal,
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

export interface WebShellServerOptions {
  db: DatabaseSync;
  host?: string;
  port?: number;
  defaultBranchId?: string;
  defaultDeviceId?: string;
  publicDir?: string;
}

export interface RunningWebShellServer {
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function defaultPublicDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(currentFile), '../public');
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Request JSON body must be an object');
  }
  return parsed as Record<string, unknown>;
}

function buildBootstrapState(
  db: DatabaseSync,
  harness: NexCorePluginHarness,
  branchId: string,
): Record<string, unknown> {
  const org = db
    .prepare('SELECT id, name, default_currency FROM organizations LIMIT 1')
    .get() as unknown as { id: string; name: string; default_currency: string } | undefined;

  const branches = db
    .prepare(
      `SELECT b.id, b.code, b.name, b.address, b.is_local_server,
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
    is_local_server: number;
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

  const openShift = db
    .prepare(
      `SELECT id, branch_id, device_id, cashier_user_id, tax_policy_id, status, opened_at, opening_float_piasters
       FROM shifts
       WHERE branch_id = ? AND status = 'open'
       ORDER BY opened_at DESC
       LIMIT 1`,
    )
    .get(branchId) as unknown as
    | {
        id: string;
        branch_id: string;
        device_id: string;
        cashier_user_id: string;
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
      `SELECT u.id, u.name, u.branch_id, r.code AS role_code, r.name AS role_name, r.max_order_discount_bps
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
    max_order_discount_bps: number;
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

  return {
    organization: org ?? { id: 'org_default', name: 'NexSolutions', default_currency: 'EGP' },
    active_branch_id: branchId,
    branches,
    warehouses,
    categories,
    stock_matrix: matrixResult,
    open_shift: openShift ?? null,
    tables,
    users,
    plugins,
    ui_slots: uiSlots,
    active_preset: activePreset,
    transfers,
    proposals,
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
  const publicDir = options.publicDir ?? defaultPublicDir();

  const harness = new NexCorePluginHarness();
  const cloudTransport = new InMemoryCloudSyncTransport();
  const syncEngine = new CloudSyncEngine({
    db: options.db,
    transport: cloudTransport,
    batchSize: 500,
  });

  const server = http.createServer((req, res) => {
    void (async () => {
      const reqUrl = new URL(req.url ?? '/', `http://${host}:${port || 80}`);
      const pathname = reqUrl.pathname;
      const method = (req.method ?? 'GET').toUpperCase();

      if (method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      // 1. Static Minimalist UI Assets
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const htmlPath = path.join(publicDir, 'index.html');
        if (!fs.existsSync(htmlPath)) {
          sendJson(res, 404, { ok: false, error: 'UI index.html missing' });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(htmlPath, 'utf8'));
        return;
      }

      if (method === 'GET' && pathname.startsWith('/assets/')) {
        const relName = pathname.slice('/assets/'.length);
        const safeName = path.basename(relName);
        if (!safeName || safeName !== relName) {
          sendJson(res, 400, { ok: false, error: 'Invalid asset path' });
          return;
        }
        const assetPath = path.join(publicDir, safeName);
        if (!fs.existsSync(assetPath)) {
          sendJson(res, 404, { ok: false, error: 'Asset not found' });
          return;
        }
        const ext = path.extname(assetPath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_BY_EXT[ext] ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(fs.readFileSync(assetPath, 'utf8'));
        return;
      }

      // 2. API Routes
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, service: 'nexcore-web-shell' });
        return;
      }

      if (method === 'GET' && pathname === '/api/bootstrap') {
        const branchId = reqUrl.searchParams.get('branch_id') ?? defaultBranchId;
        sendJson(res, 200, {
          ok: true,
          data: buildBootstrapState(options.db, harness, branchId),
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
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim().length > 0
            ? body['device_id'].trim()
            : defaultDeviceId;

        if (!pinCode) {
          sendJson(res, 400, { ok: false, error: 'PIN_REQUIRED' });
          return;
        }

        let targetUserId = requestedUserId;
        if (!targetUserId) {
          const activeUsers = options.db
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
            db: options.db,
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
            error: verifyData.locked ? 'ACCOUNT_LOCKED: الحساب مقفول مؤقتاً' : 'INVALID_PIN: رقم الـ PIN غير صحيح',
          });
          return;
        }

        const userRow = options.db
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

        sendJson(res, 200, { ok: true, user: userRow });
        return;
      }

      if (method === 'POST' && pathname === '/api/action') {
        const body = await readJsonBody(req);
        const actionName = typeof body['action'] === 'string' ? body['action'].trim() : '';
        if (!actionName) {
          sendJson(res, 400, { ok: false, error: 'action name is required' });
          return;
        }

        const rawPayload =
          typeof body['payload'] === 'object' && body['payload'] !== null
            ? (body['payload'] as Record<string, unknown>)
            : {};
        const actorId =
          typeof body['actor_id'] === 'string' && body['actor_id'].trim().length > 0
            ? body['actor_id'].trim()
            : 'user_owner_default';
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

        if (overrideByUserId) {
          if (!managerPin) {
            sendJson(res, 403, { ok: false, error: 'MANAGER_PIN_REQUIRED' });
            return;
          }
          const pinRes = executeRegisteredAction(
            'core.auth.verifyPin',
            { user_id: overrideByUserId, pin_code: managerPin, device_id: deviceId },
            {
              db: options.db,
              actorType: 'system',
              deviceId,
              idempotencyKey: `web_override_pin_${crypto.randomUUID()}`,
            },
          ).data as { authenticated: boolean };
          if (!pinRes.authenticated) {
            sendJson(res, 403, { ok: false, error: 'MANAGER_PIN_INVALID: رقم موافقة المدير خطأ' });
            return;
          }
        }

        const result = executeRegisteredAction(actionName, rawPayload, {
          db: options.db,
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

      if (method === 'POST' && pathname === '/api/plugins/preset') {
        const body = await readJsonBody(req);
        const branchId =
          typeof body['branch_id'] === 'string' && body['branch_id'].trim().length > 0
            ? body['branch_id'].trim()
            : defaultBranchId;
        const presetRaw = typeof body['preset'] === 'string' ? body['preset'].trim() : '';
        if (presetRaw !== 'retail' && presetRaw !== 'fnb' && presetRaw !== 'hybrid') {
          sendJson(res, 400, { ok: false, error: 'preset must be retail, fnb, or hybrid' });
          return;
        }
        const actorId =
          typeof body['actor_id'] === 'string' && body['actor_id'].trim().length > 0
            ? body['actor_id'].trim()
            : 'user_owner_default';
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim().length > 0
            ? body['device_id'].trim()
            : defaultDeviceId;

        const plugins = harness.applyVerticalPreset(options.db, branchId, presetRaw, {
          actorId,
          deviceId,
          idempotencyKeyPrefix: `web_preset_${crypto.randomUUID().slice(0, 8)}`,
        });
        const uiSlots = harness.getActiveUiSlots(options.db, branchId);
        sendJson(res, 200, {
          ok: true,
          active_preset: presetRaw,
          plugins,
          ui_slots: uiSlots,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/transfers') {
        const rows = options.db
          .prepare("SELECT value_json FROM settings WHERE key LIKE 'stock_transfer:%' ORDER BY updated_at DESC")
          .all() as unknown as Array<{ value_json: string }>;
        sendJson(res, 200, {
          ok: true,
          transfers: rows.map((r) => JSON.parse(r.value_json) as StockTransferRecord),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/proposals') {
        const branchId = reqUrl.searchParams.get('branch_id') ?? defaultBranchId;
        sendJson(res, 200, { ok: true, proposals: listProposals(options.db, { branchId }) });
        return;
      }

      if (method === 'POST' && pathname === '/api/proposals/create') {
        const body = await readJsonBody(req);
        const branchId =
          typeof body['branch_id'] === 'string' && body['branch_id'].trim().length > 0
            ? body['branch_id'].trim()
            : defaultBranchId;
        const actionName =
          typeof body['action_name'] === 'string' ? body['action_name'].trim() : '';
        const summaryAr =
          typeof body['summary_ar'] === 'string' ? body['summary_ar'].trim() : '';
        const payload =
          typeof body['payload'] === 'object' && body['payload'] !== null
            ? (body['payload'] as Record<string, unknown>)
            : {};
        const proposal = createDryRunProposal(options.db, {
          branchId,
          actionName,
          payload,
          proposedByAgentId: 'nexpilot_ui_agent',
          summaryAr,
        });
        sendJson(res, 200, { ok: true, proposal });
        return;
      }

      if (method === 'POST' && pathname === '/api/proposals/approve') {
        const body = await readJsonBody(req);
        const proposalId =
          typeof body['proposal_id'] === 'string' ? body['proposal_id'].trim() : '';
        const approverUserId =
          typeof body['approver_user_id'] === 'string' ? body['approver_user_id'].trim() : '';
        const approverPin =
          typeof body['approver_pin'] === 'string' ? body['approver_pin'].trim() : '';
        const deviceId =
          typeof body['device_id'] === 'string' && body['device_id'].trim().length > 0
            ? body['device_id'].trim()
            : defaultDeviceId;
        const reason =
          typeof body['reason'] === 'string' && body['reason'].trim().length > 0
            ? body['reason'].trim()
            : undefined;

        const updated = approveAndExecuteProposal(options.db, {
          proposalId,
          approverUserId,
          approverPin,
          deviceId,
          reason,
        });
        sendJson(res, 200, { ok: true, proposal: updated });
        return;
      }

      if (method === 'POST' && pathname === '/api/proposals/reject') {
        const body = await readJsonBody(req);
        const proposalId =
          typeof body['proposal_id'] === 'string' ? body['proposal_id'].trim() : '';
        const reviewerUserId =
          typeof body['reviewer_user_id'] === 'string' ? body['reviewer_user_id'].trim() : '';
        const reason =
          typeof body['reason'] === 'string' && body['reason'].trim().length > 0
            ? body['reason'].trim()
            : 'تم الرفض من المالك';

        const updated = rejectProposal(options.db, { proposalId, reviewerUserId, reason });
        sendJson(res, 200, { ok: true, proposal: updated });
        return;
      }

      if (method === 'GET' && pathname === '/api/owner/summary') {
        const branchId = reqUrl.searchParams.get('branch_id') ?? defaultBranchId;
        const branchDevices = options.db
          .prepare(
            `SELECT b.id AS branch_id,
                    COALESCE((SELECT d.id FROM devices d WHERE d.branch_id = b.id AND d.is_active = 1 LIMIT 1), ?) AS device_id
             FROM branches b WHERE b.is_active = 1`,
          )
          .all(defaultDeviceId) as unknown as Array<{ branch_id: string; device_id: string }>;

        for (const bd of branchDevices) {
          captureBranchOperationsToSyncOutbox(options.db, {
            branchId: bd.branch_id,
            deviceId: bd.device_id,
          });
          captureBranchStockToSyncOutbox(options.db, {
            branchId: bd.branch_id,
            deviceId: bd.device_id,
          });
        }

        const syncReport = await syncEngine.syncOnce();
        const records = cloudTransport.getRecords();
        const localSummary = computeLocalOwnerBranchSummary(options.db, branchId);
        const cloudSummary = computeCloudOwnerBranchSummary(records, branchId);
        const parity = verifyOwnerDashboardParity(localSummary, cloudSummary);
        const cloudStockMatrix = computeCloudBranchStockMatrix(records);
        const stockParity = verifyBranchStockMatrixParity(options.db, cloudStockMatrix);

        sendJson(res, 200, {
          ok: true,
          branch_id: branchId,
          sync_report: syncReport,
          outbox_counts: syncEngine.getOutboxCounts(),
          summary: cloudSummary,
          parity,
          stock_matrix: cloudStockMatrix,
          stock_parity: stockParity,
          proposals: listProposals(options.db, { branchId }),
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${method} ${pathname}` });
    })().catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { ok: false, error: msg });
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
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
