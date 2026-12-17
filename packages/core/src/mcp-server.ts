import crypto from 'node:crypto';
import http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { isV26SchemaApplied, isV27SchemaApplied } from '@nexcore/database';
import {
  assertActionPluginEntitlement,
  executeRegisteredAction,
  isActionVisibleForBranch,
  listRegisteredActions,
} from './define-action.js';
import { ensureAiAgentServiceAccount } from './actions/core-actions.js';
import { assertBranchExists } from './branch-resolver.js';
import { prepareProposalPayloadWithStableId } from './proposal-utils.js';
import { sha256Hex } from './security.js';

export interface McpServeOptions {
  host: string;
  port: number;
  token: string;
  db?: DatabaseSync;
  watchParentPid?: boolean;
  isAuthSessionActive?: (sessionId: string) => boolean;
}

export interface McpAuthValidationOptions {
  isAuthSessionActive?: (sessionId: string) => boolean;
}

export interface McpStdioOptions {
  db: DatabaseSync;
  token?: string;
  branchId?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  watchParentPid?: boolean;
  onExit?: (code: number) => void;
}

export interface McpHttpBridgeOptions {
  url: string;
  token: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  watchParentPid?: boolean;
}

export interface McpTokenAuthResult {
  authorized: boolean;
  source: 'static' | 'mcp_token' | 'local_stdio' | 'none';
  tokenId?: string;
  branchId?: string;
  allBranches?: boolean;
  issuedByUserId?: string;
  subjectUserId?: string;
  authSessionId?: string;
  deploymentMode?: 'hub' | 'terminal';
}

export interface JsonRpcRequestObject {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponseObject {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

class McpGuardError extends Error {
  public readonly httpStatus: number;
  public readonly rpcCode: number;
  public readonly errorCode: string;

  public constructor(
    errorCode: string,
    message: string,
    httpStatus = 403,
    rpcCode = -32003,
  ) {
    super(`${errorCode}: ${message}`);
    this.name = 'McpGuardError';
    this.errorCode = errorCode;
    this.httpStatus = httpStatus;
    this.rpcCode = rpcCode;
  }
}

const MCP_FORBIDDEN_ERROR_PREFIXES = [
  'PLUGIN_DISABLED',
  'RBAC_DENIED',
  'LICENSE_EXPIRED',
  'INVALID_LICENSE_SIGNATURE',
  'LICENSE_MACHINE_MISMATCH',
] as const;

function classifyMcpError(err: unknown): {
  httpStatus: number;
  rpcCode: number;
  errorCode: string | undefined;
  message: string;
} {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof McpGuardError) {
    return {
      httpStatus: err.httpStatus,
      rpcCode: err.rpcCode,
      errorCode: err.errorCode,
      message,
    };
  }
  if (message.startsWith('BRANCH_NOT_FOUND:')) {
    return {
      httpStatus: 404,
      rpcCode: -32602,
      errorCode: 'BRANCH_NOT_FOUND',
      message,
    };
  }
  for (const prefix of MCP_FORBIDDEN_ERROR_PREFIXES) {
    if (message.startsWith(`${prefix}:`)) {
      return {
        httpStatus: 403,
        rpcCode: -32003,
        errorCode: prefix,
        message,
      };
    }
  }
  return {
    httpStatus: 400,
    rpcCode: -32603,
    errorCode: undefined,
    message,
  };
}

function assertNoMcpReportsDirOverride(name: string, rawArgs: Record<string, unknown>): void {
  if (
    name.startsWith('reports.') &&
    'reports_dir' in rawArgs &&
    rawArgs['reports_dir'] !== undefined &&
    rawArgs['reports_dir'] !== null &&
    (typeof rawArgs['reports_dir'] !== 'string' || rawArgs['reports_dir'].trim() !== '')
  ) {
    throw new McpGuardError(
      'REPORTS_DIR_OVERRIDE_FORBIDDEN',
      'External reports_dir override is forbidden over MCP',
      403,
      -32003,
    );
  }
}

function assertNoMcpLicenseOverride(name: string, rawArgs: Record<string, unknown>): void {
  if (!name.startsWith('core.license.')) {
    return;
  }
  for (const key of ['nexcore_home', 'license_file_path', 'machine_id_seed'] as const) {
    if (
      key in rawArgs &&
      rawArgs[key] !== undefined &&
      rawArgs[key] !== null &&
      (typeof rawArgs[key] !== 'string' || rawArgs[key].trim() !== '')
    ) {
      throw new McpGuardError(
        'LICENSE_OVERRIDE_FORBIDDEN',
        `External ${key} override is forbidden over MCP`,
        403,
        -32003,
      );
    }
  }
}

function timingSafeTokenMatch(provided: string, expectedToken: string): boolean {
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Authenticates a raw MCP bearer token value against static admin token or revocable DB mcp_tokens.
 */
export function authenticateMcpToken(
  provided: string | undefined,
  staticToken: string,
  db?: DatabaseSync,
  options?: McpAuthValidationOptions,
): McpTokenAuthResult {
  if (!provided) {
    return { authorized: false, source: 'none' };
  }

  if (staticToken && timingSafeTokenMatch(provided, staticToken)) {
    return {
      authorized: true,
      source: 'static',
      allBranches: true,
    };
  }

  if (db) {
    const tokenHash = sha256Hex(provided);
    const nowIso = new Date().toISOString();
    const row = db
      .prepare(
        `SELECT id, branch_id, issued_by_user_id, expires_at, revoked_at
         FROM mcp_tokens
         WHERE token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          id: string;
          branch_id: string;
          issued_by_user_id: string;
          expires_at: string;
          revoked_at: string | null;
        }
      | undefined;

    if (row && row.revoked_at === null && row.expires_at > nowIso) {
      let allBranches = false;
      let subjectUserId: string | undefined;
      let authSessionId: string | undefined;
      let deploymentMode: 'hub' | 'terminal' | undefined;
      const metaRow = db
        .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
        .get(`mcp_token_meta:${row.id}`, row.branch_id) as { value_json: string } | undefined;
      if (metaRow) {
        try {
          const parsedMeta = JSON.parse(metaRow.value_json) as {
            all_branches?: boolean;
            subject_user_id?: string | null;
            auth_session_id?: string | null;
            deployment_mode?: string | null;
          };
          allBranches = parsedMeta.all_branches === true;
          if (typeof parsedMeta.subject_user_id === 'string' && parsedMeta.subject_user_id.trim()) {
            subjectUserId = parsedMeta.subject_user_id.trim();
          }
          if (typeof parsedMeta.auth_session_id === 'string' && parsedMeta.auth_session_id.trim()) {
            authSessionId = parsedMeta.auth_session_id.trim();
          }
          if (parsedMeta.deployment_mode === 'hub' || parsedMeta.deployment_mode === 'terminal') {
            deploymentMode = parsedMeta.deployment_mode;
          }
        } catch {
          allBranches = false;
        }
      }

      if (authSessionId && options?.isAuthSessionActive && !options.isAuthSessionActive(authSessionId)) {
        return { authorized: false, source: 'none' };
      }

      if (subjectUserId) {
        const subjectUser = db
          .prepare(
            `SELECT u.is_active, r.code AS role_code
             FROM users u
             JOIN roles r ON r.id = u.role_id
             WHERE u.id = ?`,
          )
          .get(subjectUserId) as { is_active: number; role_code: string } | undefined;
        if (!subjectUser || subjectUser.is_active !== 1) {
          return { authorized: false, source: 'none' };
        }
        const policyRow = db
          .prepare("SELECT value_json FROM settings WHERE key = ? AND branch_id = 'GLOBAL'")
          .get(`nexpilot_user_policy:${subjectUserId}`) as { value_json: string } | undefined;
        let allowCliAgent = subjectUser.role_code === 'owner';
        if (policyRow) {
          try {
            const parsedPolicy = JSON.parse(policyRow.value_json) as { allow_cli_agent?: boolean };
            allowCliAgent =
              subjectUser.role_code === 'owner'
                ? parsedPolicy.allow_cli_agent !== false
                : parsedPolicy.allow_cli_agent === true;
          } catch {
            allowCliAgent = subjectUser.role_code === 'owner';
          }
        }
        if (!allowCliAgent) {
          return { authorized: false, source: 'none' };
        }
      }

      return {
        authorized: true,
        source: 'mcp_token',
        tokenId: row.id,
        branchId: row.branch_id,
        allBranches,
        issuedByUserId: row.issued_by_user_id,
        ...(subjectUserId ? { subjectUserId } : {}),
        ...(authSessionId ? { authSessionId } : {}),
        ...(deploymentMode ? { deploymentMode } : {}),
      };
    }
  }

  return { authorized: false, source: 'none' };
}

function authenticateBearerHeader(
  headerValue: string | undefined,
  staticToken: string,
  db?: DatabaseSync,
  options?: McpAuthValidationOptions,
): McpTokenAuthResult {
  if (!headerValue) {
    return { authorized: false, source: 'none' };
  }
  const prefix = 'Bearer ';
  if (!headerValue.startsWith(prefix)) {
    return { authorized: false, source: 'none' };
  }
  const provided = headerValue.slice(prefix.length);
  return authenticateMcpToken(provided, staticToken, db, options);
}

const MAX_MCP_BODY_BYTES = 1024 * 1024; // 1 MiB hard cap

function assertEntityBranchMatch(
  auth: McpTokenAuthResult,
  entityBranchId: string | null | undefined,
  entityKey: string,
): void {
  if (
    !auth.allBranches &&
    auth.branchId &&
    typeof entityBranchId === 'string' &&
    entityBranchId.trim().length > 0 &&
    entityBranchId.trim() !== auth.branchId
  ) {
    throw new McpGuardError(
      'BRANCH_SCOPE_DENIED',
      `Token is restricted to branch '${auth.branchId}' and cannot access '${entityBranchId.trim()}' via '${entityKey}'`,
      403,
      -32003,
    );
  }
}

function assertBranchScope(
  auth: McpTokenAuthResult,
  rawArgs: Record<string, unknown>,
  db?: DatabaseSync,
): Record<string, unknown> {
  const branchKeys = ['branch_id', 'from_branch_id', 'to_branch_id'] as const;
  for (const key of branchKeys) {
    if (!(key in rawArgs)) continue;
    const val = rawArgs[key];
    if (val !== undefined && val !== null && typeof val !== 'string') {
      throw new McpGuardError(
        'INVALID_BRANCH_SCOPE',
        `'${key}' must be a string when supplied`,
        400,
        -32602,
      );
    }
    if (typeof val === 'string') {
      assertEntityBranchMatch(auth, val, key);
    }
  }

  if (db && !auth.allBranches && auth.branchId) {
    const readStr = (key: string): string | null => {
      const val = rawArgs[key];
      return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
    };

    const warehouseId = readStr('warehouse_id');
    if (warehouseId) {
      const wh = db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(warehouseId) as
        | { branch_id: string }
        | undefined;
      assertEntityBranchMatch(auth, wh?.branch_id, 'warehouse_id');
    }

    const fromWarehouseId = readStr('from_warehouse_id');
    if (fromWarehouseId) {
      const wh = db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(fromWarehouseId) as
        | { branch_id: string }
        | undefined;
      assertEntityBranchMatch(auth, wh?.branch_id, 'from_warehouse_id');
    } else {
      const toWarehouseId = readStr('to_warehouse_id');
      if (toWarehouseId) {
        const wh = db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(toWarehouseId) as
          | { branch_id: string }
          | undefined;
        assertEntityBranchMatch(auth, wh?.branch_id, 'to_warehouse_id');
      }
    }

    const orderId = readStr('order_id');
    if (orderId) {
      const ord = db.prepare('SELECT branch_id FROM orders WHERE id = ?').get(orderId) as
        | { branch_id: string }
        | undefined;
      assertEntityBranchMatch(auth, ord?.branch_id, 'order_id');
    }

    const shiftId = readStr('shift_id');
    if (shiftId) {
      const sh = db.prepare('SELECT branch_id FROM shifts WHERE id = ?').get(shiftId) as
        | { branch_id: string }
        | undefined;
      assertEntityBranchMatch(auth, sh?.branch_id, 'shift_id');
    }

    const purchaseInvoiceId = readStr('purchase_invoice_id');
    if (purchaseInvoiceId) {
      const inv = db
        .prepare('SELECT branch_id FROM purchase_invoices WHERE id = ?')
        .get(purchaseInvoiceId) as { branch_id: string } | undefined;
      assertEntityBranchMatch(auth, inv?.branch_id, 'purchase_invoice_id');
    }

    const expenseId = readStr('expense_id');
    if (expenseId) {
      const exp = db
        .prepare('SELECT branch_id FROM expenses WHERE id = ?')
        .get(expenseId) as { branch_id: string } | undefined;
      assertEntityBranchMatch(auth, exp?.branch_id, 'expense_id');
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
      assertEntityBranchMatch(auth, sc?.branch_id, 'stock_count_id');
    }

    const periodId = readStr('period_id');
    if (periodId) {
      const per = db
        .prepare('SELECT branch_id FROM accounting_periods WHERE id = ?')
        .get(periodId) as { branch_id: string } | undefined;
      assertEntityBranchMatch(auth, per?.branch_id, 'period_id');
    }

    if (isV26SchemaApplied(db)) {
      const journalVoucherId = readStr('journal_voucher_id');
      if (journalVoucherId) {
        const jv = db
          .prepare('SELECT branch_id FROM journal_vouchers WHERE id = ?')
          .get(journalVoucherId) as { branch_id: string } | undefined;
        assertEntityBranchMatch(auth, jv?.branch_id, 'journal_voucher_id');
      }

      const paymentEntryId = readStr('payment_entry_id');
      if (paymentEntryId) {
        const pe = db
          .prepare('SELECT branch_id FROM payment_entries WHERE id = ?')
          .get(paymentEntryId) as { branch_id: string } | undefined;
        assertEntityBranchMatch(auth, pe?.branch_id, 'payment_entry_id');
      }

      const pcvId = readStr('period_closing_voucher_id');
      if (pcvId) {
        const pcv = db
          .prepare('SELECT branch_id FROM period_closing_vouchers WHERE id = ?')
          .get(pcvId) as { branch_id: string } | undefined;
        assertEntityBranchMatch(auth, pcv?.branch_id, 'period_closing_voucher_id');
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
        assertEntityBranchMatch(auth, row?.branch_id, field);
      }
    }

    const ticketId = readStr('ticket_id');
    if (ticketId) {
      const kt = db
        .prepare('SELECT o.branch_id FROM kds_tickets k JOIN orders o ON o.id = k.order_id WHERE k.id = ?')
        .get(ticketId) as { branch_id: string } | undefined;
      assertEntityBranchMatch(auth, kt?.branch_id, 'ticket_id');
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
      assertEntityBranchMatch(auth, pj?.branch_id, 'job_id');
    }

    const backupId = readStr('backup_id');
    if (backupId) {
      const bkp = db.prepare('SELECT branch_id FROM backups_log WHERE id = ?').get(backupId) as
        | { branch_id: string }
        | undefined;
      assertEntityBranchMatch(auth, bkp?.branch_id, 'backup_id');
    }

    const nestedPayload = rawArgs['payload'];
    if (
      typeof nestedPayload === 'object' &&
      nestedPayload !== null &&
      !Array.isArray(nestedPayload)
    ) {
      assertBranchScope(auth, nestedPayload as Record<string, unknown>, db);
    }

    const transferId = readStr('transfer_id');
    if (transferId) {
      let srcBranchId: string | null = null;
      let destBranchId: string | null = null;
      if (isV26SchemaApplied(db)) {
        const sqlTrf = db
          .prepare('SELECT from_branch_id, to_branch_id FROM stock_transfers WHERE id = ?')
          .get(transferId) as { from_branch_id: string; to_branch_id: string } | undefined;
        if (sqlTrf) {
          srcBranchId = sqlTrf.from_branch_id;
          destBranchId = sqlTrf.to_branch_id;
        }
      }
      if (!srcBranchId) {
        const row = db
          .prepare('SELECT branch_id, value_json FROM settings WHERE key = ?')
          .get(`stock_transfer:${transferId}`) as
          | { branch_id: string; value_json: string }
          | undefined;
        if (row) {
          srcBranchId = row.branch_id;
          try {
            const parsed = JSON.parse(row.value_json) as { to_branch_id?: string };
            if (typeof parsed.to_branch_id === 'string') {
              destBranchId = parsed.to_branch_id;
            }
          } catch {
            // ignore invalid JSON
          }
        }
      }
      if (srcBranchId) {
        const srcMatches = srcBranchId === auth.branchId;
        const dstMatches = destBranchId === auth.branchId;
        if (!srcMatches && !dstMatches) {
          assertEntityBranchMatch(auth, srcBranchId, 'transfer_id');
        }
      }
    }
  }

  return rawArgs;
}

function normalizeBranchScopedArgs(
  auth: McpTokenAuthResult,
  rawArgs: Record<string, unknown>,
  toolName: string,
  db?: DatabaseSync,
): Record<string, unknown> {
  assertBranchScope(auth, rawArgs, db);
  if (auth.allBranches || !auth.branchId || toolName === 'system.ping') {
    return rawArgs;
  }
  const existing = rawArgs['branch_id'];
  if (
    existing === undefined ||
    existing === null ||
    (typeof existing === 'string' && existing.trim().length === 0)
  ) {
    return { ...rawArgs, branch_id: auth.branchId };
  }
  return rawArgs;
}

function resolveMcpAuditActorId(db: DatabaseSync, auth: McpTokenAuthResult): string {
  const actorId = auth.tokenId
    ? `mcp_token:${auth.tokenId}`
    : auth.source === 'static'
      ? 'mcp_token:static'
      : 'mcp_token:local_stdio';
  return ensureAiAgentServiceAccount(db, {
    actorId,
    branchId: auth.branchId ?? null,
  });
}

function createScopedProposalRecord(
  db: DatabaseSync,
  auth: McpTokenAuthResult,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  assertBranchScope(auth, rawArgs, db);

  const requestedBranch =
    typeof rawArgs['branch_id'] === 'string' && rawArgs['branch_id'].trim().length > 0
      ? rawArgs['branch_id'].trim()
      : (auth.branchId ?? '');
  const actionName =
    typeof rawArgs['action_name'] === 'string' ? rawArgs['action_name'].trim() : '';
  const summaryAr =
    typeof rawArgs['summary_ar'] === 'string' && rawArgs['summary_ar'].trim().length > 0
      ? rawArgs['summary_ar'].trim()
      : `مقترح تعديل عبر ${actionName}`;
  const agentId =
    typeof rawArgs['agent_id'] === 'string' && rawArgs['agent_id'].trim().length > 0
      ? rawArgs['agent_id'].trim()
      : auth.tokenId
        ? `mcp_token:${auth.tokenId}`
        : 'nexpilot_mcp_agent';
  const rawPayload =
    typeof rawArgs['payload'] === 'object' &&
    rawArgs['payload'] !== null &&
    !Array.isArray(rawArgs['payload'])
      ? (rawArgs['payload'] as Record<string, unknown>)
      : {};

  if (!requestedBranch || !actionName) {
    throw new McpGuardError(
      'INVALID_PROPOSAL_INPUT',
      'nexpilot.proposal.propose/create requires non-empty branch_id and action_name',
      400,
      -32602,
    );
  }
  assertBranchExists(db, requestedBranch);
  if (actionName === 'core.plugin.toggle' || actionName === 'core.module.toggle') {
    throw new McpGuardError(
      'DEVELOPER_PIN_REQUIRED',
      'Plugin and module entitlement changes require Developer PIN and cannot be proposed via MCP',
      403,
      -32003,
    );
  }
  if (actionName === 'accounting.openingBalance.set' || actionName === 'custody.ownerFinancing.record') {
    throw new McpGuardError(
      'OWNER_PIN_REQUIRED',
      `${actionName} requires direct Owner PIN verification and cannot be proposed via MCP`,
      403,
      -32003,
    );
  }
  if (actionName === 'pos.shift.closeBlind' || actionName === 'pos.shift.closeWithExceptions') {
    throw new McpGuardError(
      'PROPOSAL_ACTION_FORBIDDEN',
      `${actionName} cannot be proposed or simulated via NexPilot/MCP to preserve Blind Shift Close`,
      403,
      -32003,
    );
  }

  assertBranchScope(auth, rawPayload, db);
  const payload =
    !auth.allBranches &&
    auth.branchId &&
    'branch_id' in rawPayload &&
    (rawPayload['branch_id'] === undefined ||
      rawPayload['branch_id'] === null ||
      (typeof rawPayload['branch_id'] === 'string' && rawPayload['branch_id'].trim().length === 0))
      ? { ...rawPayload, branch_id: requestedBranch }
      : rawPayload;

  const proposalId = `prop_${crypto.randomUUID()}`;
  const prepared = prepareProposalPayloadWithStableId(actionName, payload);

  // Enforce full plugin lock (403 PLUGIN_DISABLED) for both NexPilot itself and the proposed target action
  assertActionPluginEntitlement({
    db,
    actionName: 'nexpilot.proposal.create',
    module: 'core',
    rawInput: rawArgs,
    branchId: requestedBranch,
    mode: 'strict',
  });
  assertActionPluginEntitlement({
    db,
    actionName,
    module: 'core',
    rawInput: prepared.payload,
    branchId: requestedBranch,
    mode: 'strict',
  });

  const previewHumanActorId = auth.subjectUserId ?? auth.issuedByUserId ?? 'user_owner_default';
  if (auth.subjectUserId) {
    const subjRow = db
      .prepare(
        `SELECT r.code AS role_code
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1`,
      )
      .get(auth.subjectUserId) as { role_code: string } | undefined;
    if (subjRow && subjRow.role_code !== 'owner') {
      const policyRow = db
        .prepare("SELECT value_json FROM settings WHERE key = ? AND branch_id = 'GLOBAL'")
        .get(`nexpilot_user_policy:${auth.subjectUserId}`) as { value_json: string } | undefined;
      let accessLevel: 'read_only' | 'read_and_propose' = 'read_only';
      if (policyRow) {
        try {
          const parsedPolicy = JSON.parse(policyRow.value_json) as { access_level?: string };
          if (parsedPolicy.access_level === 'read_and_propose') {
            accessLevel = 'read_and_propose';
          }
        } catch {
          accessLevel = 'read_only';
        }
      }
      if (accessLevel !== 'read_and_propose') {
        throw new McpGuardError(
          'NEXPILOT_PROPOSAL_ACCESS_DENIED',
          `User '${auth.subjectUserId}' NexPilot access_level is read_only`,
          403,
          -32003,
        );
      }
    }
  }
  const dryPreview = executeRegisteredAction(actionName, prepared.payload, {
    db,
    actorType: 'user',
    actorId: previewHumanActorId,
    subjectUserId: auth.subjectUserId ?? null,
    dryRun: true,
    idempotencyKey: `dry_mcp_${proposalId}`,
    enforcePluginEntitlements: true,
    branchId: requestedBranch,
  });

  const nowIso = new Date().toISOString();
  const proposalRecord: Record<string, unknown> = {
    proposal_id: proposalId,
    branch_id: requestedBranch,
    action_name: actionName,
    payload: prepared.payload,
    summary_ar: summaryAr,
    proposed_by_agent_id: agentId,
    dry_run_preview: dryPreview.data,
    preview_ids_are_ephemeral: prepared.previewIdsAreEphemeral,
    preview_id_note: prepared.previewIdNote,
    stabilized_id_field: prepared.stabilizedIdField,
    stabilized_id_value: prepared.stabilizedIdValue,
    execution_idempotency_key: `nexpilot_exec_${proposalId}`,
    status: 'pending_approval',
    created_at: nowIso,
    decided_at: null,
    decided_by_user_id: null,
    decision_reason: null,
    executed_audit_id: null,
    confirmed_entity_id: null,
    execution_result: null,
  };

  const auditActorId = resolveMcpAuditActorId(db, auth);
  const auditId = `aud_${crypto.randomUUID()}`;
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(
      `INSERT INTO settings (key, branch_id, value_json, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run(`nexpilot_proposal:${proposalId}`, requestedBranch, JSON.stringify(proposalRecord), nowIso);

    db.prepare(
      `INSERT INTO audit_logs (
        id, timestamp, actor_type, actor_id, device_id,
        action_name, entity_type, entity_id,
        before_json, after_json, reason, idempotency_key, deduplicated_of_audit_id, override_by_user_id
      ) VALUES (?, ?, 'ai_agent', ?, NULL, 'nexpilot.proposal.create', 'nexpilot_proposal', ?, NULL, ?, ?, ?, NULL, NULL)`,
    ).run(
      auditId,
      nowIso,
      auditActorId,
      proposalId,
      JSON.stringify(proposalRecord),
      `MCP Dry-Run proposal created by ${agentId}`,
      `mcp_prop_${proposalId}`,
    );
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return proposalRecord;
}

function listScopedProposalRecords(
  db: DatabaseSync,
  auth: McpTokenAuthResult,
  rawArgs: Record<string, unknown>,
): { proposals: Array<Record<string, unknown>> } {
  assertBranchScope(auth, rawArgs);

  const requestedBranch =
    !auth.allBranches && auth.branchId
      ? auth.branchId
      : typeof rawArgs['branch_id'] === 'string' && rawArgs['branch_id'].trim().length > 0
        ? rawArgs['branch_id'].trim()
        : null;

  if (requestedBranch) {
    assertBranchExists(db, requestedBranch);
    assertActionPluginEntitlement({
      db,
      actionName: 'nexpilot.proposal.list',
      module: 'core',
      rawInput: rawArgs,
      branchId: requestedBranch,
      mode: 'strict',
    });
  }
  const statusFilter =
    typeof rawArgs['status'] === 'string' && rawArgs['status'].trim().length > 0
      ? rawArgs['status'].trim()
      : null;
  const rawLimit = typeof rawArgs['limit'] === 'number' ? Math.trunc(rawArgs['limit']) : 50;
  const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? rawLimit : 50));

  const rows = (
    requestedBranch
      ? db
          .prepare(
            `SELECT branch_id, value_json FROM settings
             WHERE key LIKE 'nexpilot_proposal:%' AND branch_id = ?
             ORDER BY updated_at DESC`,
          )
          .all(requestedBranch)
      : db
          .prepare(
            `SELECT branch_id, value_json FROM settings
             WHERE key LIKE 'nexpilot_proposal:%'
             ORDER BY updated_at DESC`,
          )
          .all()
  ) as Array<{ branch_id: string; value_json: string }>;

  const proposals: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    if (!requestedBranch && !isActionVisibleForBranch(db, 'nexpilot.proposal.list', row.branch_id)) {
      continue;
    }
    try {
      const parsed = JSON.parse(row.value_json) as Record<string, unknown>;
      if (statusFilter && parsed['status'] !== statusFilter) {
        continue;
      }
      proposals.push(parsed);
      if (proposals.length >= limit) {
        break;
      }
    } catch {
      // Ignore malformed proposal JSON
    }
  }

  return { proposals };
}

function buildFallbackInputSchema(actionName: string): Record<string, unknown> {
  if (actionName === 'accounting.reports.vat') {
    return {
      type: 'object',
      properties: {
        branch_id: { type: 'string' },
        year: { type: 'integer' },
        month: { type: 'integer' },
      },
      additionalProperties: true,
    };
  }
  if (actionName === 'accounting.reports.balances') {
    return {
      type: 'object',
      properties: {
        branch_id: { type: 'string' },
        as_of_date: { type: 'string' },
        include_closing: { type: 'boolean' },
      },
      additionalProperties: true,
    };
  }
  if (actionName === 'accounting.ledgerPreview') {
    return {
      type: 'object',
      properties: {
        target_action: { type: 'string' },
        payload: { type: 'object' },
      },
      required: ['target_action', 'payload'],
      additionalProperties: true,
    };
  }
  if (actionName === 'crm.customer.orders') {
    return {
      type: 'object',
      properties: {
        customer_id: { type: 'string' },
        branch_id: { type: 'string' },
        limit: { type: 'integer' },
      },
      required: ['customer_id'],
      additionalProperties: true,
    };
  }
  if (actionName === 'core.outbox.replay') {
    return {
      type: 'object',
      properties: {
        event_id: { type: 'string' },
        all: { type: 'boolean' },
      },
      additionalProperties: true,
    };
  }
  return {
    type: 'object',
    properties: {
      branch_id: { type: 'string' },
    },
    additionalProperties: true,
  };
}

function buildMcpToolList(
  db?: DatabaseSync,
  auth?: McpTokenAuthResult,
): Array<{
  name: string;
  description: string;
  isWrite: boolean;
  inputSchema: Record<string, unknown>;
}> {
  const registered = listRegisteredActions().map((meta) => ({
    name: meta.name,
    description: meta.isWrite
      ? `[READ-ONLY/DRY-RUN PROPOSAL REQUIRED] ${meta.description}`
      : meta.description,
    isWrite: meta.isWrite,
    inputSchema: meta.inputSchema ?? buildFallbackInputSchema(meta.name),
  }));

  const proposalSchema: Record<string, unknown> = {
    type: 'object',
    properties: {
      branch_id: { type: 'string' },
      action_name: { type: 'string' },
      payload: { type: 'object' },
      summary_ar: { type: 'string' },
      agent_id: { type: 'string' },
    },
    required: ['branch_id', 'action_name', 'payload'],
    additionalProperties: true,
  };

  const proposalTools = [
    {
      name: 'nexpilot.proposal.propose',
      description:
        'Validates a proposed write action via dry-run ROLLBACK and stores a pending approval draft for Owner/Manager PIN authorization.',
      isWrite: false,
      inputSchema: proposalSchema,
    },
    {
      name: 'nexpilot.proposal.create',
      description:
        'Creates a validated Dry-Run proposal draft pending Owner/Manager PIN authorization (alias of nexpilot.proposal.propose).',
      isWrite: false,
      inputSchema: proposalSchema,
    },
    {
      name: 'nexpilot.proposal.list',
      description:
        'Lists branch-scoped NexPilot proposals (strictly constrained to the authenticated MCP token branch scope).',
      isWrite: false,
      inputSchema: {
        type: 'object',
        properties: {
          branch_id: { type: 'string' },
          status: { type: 'string' },
          limit: { type: 'integer' },
        },
        additionalProperties: true,
      },
    },
  ];

  const byName = new Map<string, { name: string; description: string; isWrite: boolean; inputSchema: Record<string, unknown> }>();
  for (const tool of registered) {
    byName.set(tool.name, tool);
  }
  for (const pt of proposalTools) {
    if (!byName.has(pt.name)) {
      byName.set(pt.name, pt);
    }
  }
  const deduplicated = Array.from(byName.values());

  if (db && auth && !auth.allBranches && auth.branchId) {
    const branchId = auth.branchId;
    return deduplicated.filter((tool) => isActionVisibleForBranch(db, tool.name, branchId));
  }

  return deduplicated;
}

/**
 * Handles a single standard JSON-RPC 2.0 MCP message (initialize, ping, tools/list, tools/call).
 * Returns null for JSON-RPC notifications (such as notifications/initialized).
 */
export function handleMcpJsonRpcRequest(
  rawMessage: unknown,
  ctx: {
    db?: DatabaseSync;
    auth: McpTokenAuthResult;
  },
): JsonRpcResponseObject | null {
  if (typeof rawMessage !== 'object' || rawMessage === null || Array.isArray(rawMessage)) {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request: expected JSON object' },
    };
  }

  const msg = rawMessage as Record<string, unknown>;
  const id =
    typeof msg['id'] === 'string' || typeof msg['id'] === 'number' || msg['id'] === null
      ? msg['id']
      : undefined;
  const method = typeof msg['method'] === 'string' ? msg['method'] : '';

  if (msg['jsonrpc'] !== '2.0' || !method) {
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code: -32600, message: 'Invalid Request: jsonrpc 2.0 and method required' },
    };
  }

  if (method.startsWith('notifications/')) {
    return null;
  }

  if (id === undefined) {
    // Non-notification methods should carry an id, default null cleanly
    return null;
  }

  if (!ctx.auth.authorized) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32001, message: 'UNAUTHORIZED: Invalid, expired, or revoked MCP token' },
    };
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: 'nexcore-mcp',
          version: '2.5.0',
        },
        scope: {
          source: ctx.auth.source,
          branch_id: ctx.auth.branchId ?? null,
          all_branches: Boolean(ctx.auth.allBranches),
        },
      },
    };
  }

  if (method === 'ping') {
    return {
      jsonrpc: '2.0',
      id,
      result: {},
    };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: buildMcpToolList(ctx.db, ctx.auth),
      },
    };
  }

  if (method === 'tools/call') {
    if (!ctx.db) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: 'Database unavailable' },
      };
    }

    const params =
      typeof msg['params'] === 'object' && msg['params'] !== null && !Array.isArray(msg['params'])
        ? (msg['params'] as Record<string, unknown>)
        : {};
    const name = typeof params['name'] === 'string' ? params['name'].trim() : '';
    if (!name) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'Invalid params: tools/call requires tool name' },
      };
    }

    const rawArgs =
      typeof params['arguments'] === 'object' &&
      params['arguments'] !== null &&
      !Array.isArray(params['arguments'])
        ? (params['arguments'] as Record<string, unknown>)
        : {};

    try {
      assertNoMcpReportsDirOverride(name, rawArgs);
      assertNoMcpLicenseOverride(name, rawArgs);
      const scopedArgs = normalizeBranchScopedArgs(ctx.auth, rawArgs, name, ctx.db);

      if (name === 'nexpilot.proposal.propose' || name === 'nexpilot.proposal.create') {
        const proposalRecord = createScopedProposalRecord(ctx.db, ctx.auth, scopedArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(proposalRecord) }],
            structuredContent: proposalRecord,
            isError: false,
          },
        };
      }

      if (name === 'nexpilot.proposal.list') {
        const listed = listScopedProposalRecords(ctx.db, ctx.auth, scopedArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(listed) }],
            structuredContent: listed,
            isError: false,
          },
        };
      }

      const dryRun = params['dry_run'] === true;
      const idempotencyKey =
        typeof params['idempotency_key'] === 'string' ? params['idempotency_key'] : undefined;

      const auditActorId = resolveMcpAuditActorId(ctx.db, ctx.auth);
      const execResult = executeRegisteredAction(name, scopedArgs, {
        db: ctx.db,
        actorType: 'ai_agent',
        actorId: auditActorId,
        subjectUserId: ctx.auth.subjectUserId ?? null,
        dryRun,
        idempotencyKey,
        enforcePluginEntitlements: true,
        branchId: ctx.auth.branchId ?? null,
      });

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(execResult) }],
          structuredContent: execResult,
          isError: false,
        },
      };
    } catch (err: unknown) {
      const classified = classifyMcpError(err);
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: classified.rpcCode,
          message: classified.message,
          data: {
            httpStatus: classified.httpStatus,
            ...(classified.errorCode ? { error: classified.errorCode } : {}),
          },
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

/**
 * Stateful parser for both newline-delimited JSON-RPC 2.0 and Content-Length HTTP-style MCP framing
 * (clean-room TypeScript adaptation inspired by codegraph MIT).
 */
export function createJsonRpcStreamFramer(onMessage: (parsed: unknown) => void, onParseError?: (err: Error) => void): {
  push: (chunk: Buffer | string) => void;
} {
  let buffer = Buffer.alloc(0);

  return {
    push(chunk: Buffer | string): void {
      const incoming = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      buffer = Buffer.concat([buffer, incoming]);

      while (buffer.length > 0) {
        const strStart = buffer.toString('utf8', 0, Math.min(buffer.length, 64));

        // 1. Check Content-Length framing (LSP / framed stdio)
        if (/^Content-Length:/i.test(strStart.trimStart())) {
          const headerEndCrlf = buffer.indexOf('\r\n\r\n');
          const headerEndLf = buffer.indexOf('\n\n');
          let headerEnd = -1;
          let separatorLen = 0;
          if (headerEndCrlf !== -1 && (headerEndLf === -1 || headerEndCrlf < headerEndLf)) {
            headerEnd = headerEndCrlf;
            separatorLen = 4;
          } else if (headerEndLf !== -1) {
            headerEnd = headerEndLf;
            separatorLen = 2;
          }
          if (headerEnd === -1) {
            if (buffer.length > MAX_MCP_BODY_BYTES) {
              buffer = Buffer.alloc(0);
              onParseError?.(
                new McpGuardError(
                  'MCP_PAYLOAD_TOO_LARGE',
                  `MCP frame header exceeds maximum allowed size (${MAX_MCP_BODY_BYTES} bytes)`,
                  413,
                  -32600,
                ),
              );
            }
            return;
          }

          const headerStr = buffer.subarray(0, headerEnd).toString('utf8');
          const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
          if (!match || !match[1]) {
            buffer = buffer.subarray(headerEnd + separatorLen);
            onParseError?.(new Error('Invalid Content-Length header'));
            continue;
          }

          const contentLength = Number.parseInt(match[1], 10);
          if (contentLength > MAX_MCP_BODY_BYTES) {
            buffer = Buffer.alloc(0);
            onParseError?.(
              new McpGuardError(
                'MCP_PAYLOAD_TOO_LARGE',
                `MCP payload exceeds maximum allowed size (${MAX_MCP_BODY_BYTES} bytes)`,
                413,
                -32600,
              ),
            );
            return;
          }
          const bodyStart = headerEnd + separatorLen;
          if (buffer.length < bodyStart + contentLength) {
            return;
          }

          const bodySlice = buffer.subarray(bodyStart, bodyStart + contentLength).toString('utf8');
          buffer = buffer.subarray(bodyStart + contentLength);
          try {
            onMessage(JSON.parse(bodySlice));
          } catch (err) {
            onParseError?.(err instanceof Error ? err : new Error(String(err)));
          }
          continue;
        }

        // 2. Standard newline-delimited JSON-RPC framing (MCP 2024-11-05)
        const newlineIdx = buffer.indexOf('\n');
        if (newlineIdx === -1) {
          if (buffer.length > MAX_MCP_BODY_BYTES) {
            buffer = Buffer.alloc(0);
            onParseError?.(
              new McpGuardError(
                'MCP_PAYLOAD_TOO_LARGE',
                `MCP payload exceeds maximum allowed size (${MAX_MCP_BODY_BYTES} bytes)`,
                413,
                -32600,
              ),
            );
          }
          return;
        }
        if (newlineIdx > MAX_MCP_BODY_BYTES) {
          buffer = buffer.subarray(newlineIdx + 1);
          onParseError?.(
            new McpGuardError(
              'MCP_PAYLOAD_TOO_LARGE',
              `MCP payload exceeds maximum allowed size (${MAX_MCP_BODY_BYTES} bytes)`,
              413,
              -32600,
            ),
          );
          continue;
        }

        const line = buffer.subarray(0, newlineIdx).toString('utf8').trim();
        buffer = buffer.subarray(newlineIdx + 1);
        if (!line) {
          continue;
        }

        try {
          onMessage(JSON.parse(line));
        } catch (err) {
          onParseError?.(err instanceof Error ? err : new Error(String(err)));
        }
      }
    },
  };
}

/**
 * Starts the MCP JSON-RPC 2.0 Stdio transport (newline-delimited stdout frames) with Windows parent-PID guard.
 */
export function startMcpStdioServer(options: McpStdioOptions): { close: () => void } {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  let closed = false;

  const resolveAuth = (): McpTokenAuthResult => {
    if (options.token) {
      return authenticateMcpToken(options.token, '', options.db);
    }
    return {
      authorized: true,
      source: 'local_stdio',
      branchId: options.branchId,
      allBranches: !options.branchId,
    };
  };

  const writeResponse = (resp: JsonRpcResponseObject): void => {
    if (closed) return;
    output.write(`${JSON.stringify(resp)}\n`);
  };

  const framer = createJsonRpcStreamFramer(
    (parsed) => {
      if (Array.isArray(parsed)) {
        const responses = parsed
          .map((item) => handleMcpJsonRpcRequest(item, { db: options.db, auth: resolveAuth() }))
          .filter((res): res is JsonRpcResponseObject => res !== null);
        if (responses.length > 0 && !closed) {
          output.write(`${JSON.stringify(responses)}\n`);
        }
        return;
      }

      const response = handleMcpJsonRpcRequest(parsed, {
        db: options.db,
        auth: resolveAuth(),
      });
      if (response) {
        writeResponse(response);
      }
    },
    (err) => {
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` },
      });
    },
  );

  const onData = (chunk: Buffer | string): void => {
    framer.push(chunk);
  };

  input.on('data', onData);

  let ppidTimer: NodeJS.Timeout | null = null;
  if (options.watchParentPid) {
    const parentPid = process.ppid;
    ppidTimer = setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        close();
        options.onExit?.(0);
      }
    }, 50);
    ppidTimer.unref();
  }

  const close = (): void => {
    if (closed) return;
    closed = true;
    input.off('data', onData);
    if (ppidTimer) {
      clearInterval(ppidTimer);
      ppidTimer = null;
    }
  };

  const onEnd = (): void => {
    close();
    options.onExit?.(0);
  };
  input.on('end', onEnd);

  return { close };
}

/**
 * Proxies newline-delimited / Content-Length stdio MCP JSON-RPC frames directly to a Hub `/mcp` HTTP endpoint
 * using a bearer token, with zero local SQLite database access (`NEXCORE_DB`-free terminal mode).
 */
export async function startMcpHttpBridge(options: McpHttpBridgeOptions): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const parsedEndpoint = new URL(options.url);
  if (!parsedEndpoint.pathname || parsedEndpoint.pathname === '/') {
    parsedEndpoint.pathname = '/mcp';
  }
  const targetUrl = parsedEndpoint.toString();
  const token = options.token.trim();

  await new Promise<void>((resolve) => {
    let closed = false;
    let stdinEnded = false;
    const inFlight = new Set<Promise<void>>();

    const maybeFinish = (): void => {
      if (stdinEnded && inFlight.size === 0 && !closed) {
        closed = true;
        cleanup();
        resolve();
      }
    };

    const writeFrame = (payload: unknown): void => {
      if (!closed) {
        output.write(`${JSON.stringify(payload)}\n`);
      }
    };

    const forwardMessage = (parsed: unknown): void => {
      const requestId =
        !Array.isArray(parsed) &&
        typeof parsed === 'object' &&
        parsed !== null &&
        'id' in parsed
          ? ((parsed as { id?: string | number | null }).id ?? null)
          : null;

      const task = (async () => {
        try {
          const response = await fetch(targetUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(parsed),
          });
          if (response.status === 202) {
            return;
          }
          const rawBody = await response.text();
          if (response.ok) {
            const trimmed = rawBody.trim();
            if (trimmed) {
              output.write(`${trimmed}\n`);
            }
            return;
          }
          let errorMsg = `HTTP ${response.status}`;
          if (rawBody.trim()) {
            try {
              const errJson = JSON.parse(rawBody) as { error?: string | { message?: string } };
              if (typeof errJson.error === 'string' && errJson.error) {
                errorMsg = errJson.error;
              } else if (
                errJson.error &&
                typeof errJson.error === 'object' &&
                typeof errJson.error.message === 'string'
              ) {
                errorMsg = errJson.error.message;
              }
            } catch {
              errorMsg = rawBody.trim();
            }
          }
          const rpcCode = response.status === 401 ? -32001 : response.status === 403 ? -32003 : -32000;
          const errFrame: JsonRpcResponseObject = {
            jsonrpc: '2.0',
            id: requestId,
            error: {
              code: rpcCode,
              message: errorMsg,
              data: { httpStatus: response.status },
            },
          };
          writeFrame(errFrame);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          const errFrame: JsonRpcResponseObject = {
            jsonrpc: '2.0',
            id: requestId,
            error: {
              code: -32000,
              message: `HUB_BRIDGE_NETWORK_ERROR: ${msg}`,
            },
          };
          writeFrame(errFrame);
        }
      })();

      inFlight.add(task);
      void task.finally(() => {
        inFlight.delete(task);
        maybeFinish();
      });
    };

    const framer = createJsonRpcStreamFramer(forwardMessage, (err) => {
      writeFrame({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` },
      });
    });

    const onData = (chunk: Buffer | string): void => {
      framer.push(chunk);
    };
    const onEnd = (): void => {
      stdinEnded = true;
      maybeFinish();
    };
    const onClose = (): void => {
      if (!closed) {
        closed = true;
        cleanup();
        resolve();
      }
    };

    let ppidTimer: NodeJS.Timeout | null = null;
    if (options.watchParentPid) {
      const parentPid = process.ppid;
      ppidTimer = setInterval(() => {
        try {
          process.kill(parentPid, 0);
        } catch {
          onClose();
        }
      }, 100);
      ppidTimer.unref();
    }

    const cleanup = (): void => {
      input.off('data', onData);
      input.off('end', onEnd);
      process.off('SIGINT', onClose);
      process.off('SIGTERM', onClose);
      if (ppidTimer) {
        clearInterval(ppidTimer);
        ppidTimer = null;
      }
    };

    input.on('data', onData);
    input.on('end', onEnd);
    process.on('SIGINT', onClose);
    process.on('SIGTERM', onClose);
  });
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = MAX_MCP_BODY_BYTES,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new McpGuardError(
        'PAYLOAD_TOO_LARGE',
        `Request body exceeds maximum size (${maxBytes} bytes)`,
        413,
        -32600,
      );
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw) as unknown;
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  closeConnection = false,
): void {
  const payload = JSON.stringify(body);
  const headers: Record<string, string | number> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  };
  if (closeConnection) {
    headers['Connection'] = 'close';
  }
  res.writeHead(statusCode, headers);
  res.end(payload);
}

/**
 * Creates the authenticated localhost HTTP MCP server supporting BOTH JSON-RPC 2.0 (/mcp)
 * and backward-compatible REST endpoints (/tools/list, /tools/call) with branch isolation.
 */
export function createMcpHttpServer(options: McpServeOptions): http.Server {
  return http.createServer((req, res) => {
    const authHeader = req.headers.authorization;
    const normalizedAuth = typeof authHeader === 'string' ? authHeader : undefined;
    const auth = authenticateBearerHeader(normalizedAuth, options.token, options.db, {
      isAuthSessionActive: options.isAuthSessionActive,
    });

    if (!auth.authorized) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    const reqUrl = new URL(req.url ?? '/', `http://${options.host}:${options.port}`);

    // Standard JSON-RPC 2.0 endpoint
    if ((reqUrl.pathname === '/mcp' || reqUrl.pathname === '/') && req.method === 'POST') {
      void readJsonBody(req)
        .then((parsed) => {
          if (Array.isArray(parsed)) {
            const responses = parsed
              .map((item) => handleMcpJsonRpcRequest(item, { db: options.db, auth }))
              .filter((r): r is JsonRpcResponseObject => r !== null);
            if (responses.length === 0) {
              res.writeHead(202);
              res.end();
              return;
            }
            sendJson(res, 200, responses);
            return;
          }

          const response = handleMcpJsonRpcRequest(parsed, { db: options.db, auth });
          if (response === null) {
            res.writeHead(202);
            res.end();
            return;
          }
          sendJson(res, 200, response);
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          if (err instanceof McpGuardError) {
            sendJson(
              res,
              err.httpStatus,
              {
                jsonrpc: '2.0',
                id: null,
                error: { code: err.rpcCode, message },
              },
              err.httpStatus === 413,
            );
            return;
          }
          sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: `Parse error: ${message}` },
          });
        });
      return;
    }

    // Backward-compatible REST tool listing
    if (reqUrl.pathname === '/tools/list' && (req.method === 'GET' || req.method === 'POST')) {
      sendJson(res, 200, {
        ok: true,
        tools: buildMcpToolList(options.db, auth),
      });
      return;
    }

    // Backward-compatible REST tool invocation with branch-scope & ai_agent read-only enforcement
    if (reqUrl.pathname === '/tools/call' && req.method === 'POST') {
      if (!options.db) {
        sendJson(res, 503, { ok: false, error: 'Database unavailable' });
        return;
      }
      const db = options.db;
      void readJsonBody(req)
        .then((parsed) => {
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
            return;
          }
          const body = parsed as Record<string, unknown>;
          const name = body['name'];
          if (typeof name !== 'string' || !name) {
            sendJson(res, 400, { ok: false, error: 'Missing tool name' });
            return;
          }
          const rawArgs =
            typeof body['arguments'] === 'object' &&
            body['arguments'] !== null &&
            !Array.isArray(body['arguments'])
              ? (body['arguments'] as Record<string, unknown>)
              : {};

          assertNoMcpReportsDirOverride(name, rawArgs);
      assertNoMcpLicenseOverride(name, rawArgs);
          const scopedArgs = normalizeBranchScopedArgs(auth, rawArgs, name, db);

          if (name === 'nexpilot.proposal.propose' || name === 'nexpilot.proposal.create') {
            const proposal = createScopedProposalRecord(db, auth, scopedArgs);
            sendJson(res, 200, { ok: true, action: name, proposal });
            return;
          }

          if (name === 'nexpilot.proposal.list') {
            const listed = listScopedProposalRecords(db, auth, scopedArgs);
            sendJson(res, 200, { ok: true, action: name, ...listed });
            return;
          }

          const idempotencyKey =
            typeof body['idempotency_key'] === 'string' ? body['idempotency_key'] : undefined;
          const dryRun = typeof body['dry_run'] === 'boolean' ? body['dry_run'] : false;

          const auditActorId = resolveMcpAuditActorId(db, auth);
          const result = executeRegisteredAction(name, scopedArgs, {
            db,
            actorType: 'ai_agent',
            actorId: auditActorId,
            idempotencyKey,
            dryRun,
            enforcePluginEntitlements: true,
            branchId: auth.branchId ?? null,
          });
          sendJson(res, 200, result);
        })
        .catch((err: unknown) => {
          const classified = classifyMcpError(err);
          sendJson(
            res,
            classified.httpStatus,
            {
              ok: false,
              ...(classified.errorCode ? { code: classified.errorCode } : {}),
              error: classified.message,
            },
            classified.httpStatus === 413,
          );
        });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  });
}

/**
 * Starts the MCP HTTP server and monitors parent PID liveness so Windows background kills
 * do not leave orphaned node processes holding ports or file locks.
 */
export function startMcpServer(options: McpServeOptions): Promise<http.Server> {
  const server = createMcpHttpServer(options);

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(options.port, options.host, () => {
      if (options.watchParentPid) {
        const parentPid = process.ppid;
        const timer = setInterval(() => {
          try {
            process.kill(parentPid, 0);
          } catch {
            clearInterval(timer);
            server.closeAllConnections?.();
            server.close(() => {
              process.exit(0);
            });
          }
        }, 50);
        timer.unref();
      }
      resolve(server);
    });
  });
}
