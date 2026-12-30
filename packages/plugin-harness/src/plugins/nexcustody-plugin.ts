import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  assertBranchExists,
  assertOwnerOrDelegatedCapability,
  defineAction,
  executeRegisteredAction,
  hasDelegatedCapability,
  verifyDbUserPinWithLockout,
  type ActionTransactionContext,
  type Phase13DelegatableCapability,
} from '@nexcore/core';
import { ensureV27Schema } from '@nexcore/database';

const CUSTODY_PLUGIN_ID = 'nexcore.plugin.nexcustody';
const CUTOFF_HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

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
  return trimmed === '' ? undefined : trimmed;
}

function requireInt(obj: Record<string, unknown>, field: string, actionName: string): number {
  const raw = obj[field];
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(parsed)) {
    throw new Error(`${actionName}.${field} must be an integer`);
  }
  return parsed;
}

function optionalInt(obj: Record<string, unknown>, field: string): number | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(parsed)) {
    throw new Error(`${field} must be an integer`);
  }
  return parsed;
}

function optionalBoolean(obj: Record<string, unknown>, field: string): boolean | undefined {
  const val = obj[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (val === true || val === 1 || val === '1' || val === 'true') {
    return true;
  }
  if (val === false || val === 0 || val === '0' || val === 'false') {
    return false;
  }
  throw new Error(`${field} must be a boolean`);
}

function assertIsoDate(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error(`INVALID_DATE: ${label} '${raw}' must be YYYY-MM-DD`);
  }
  return trimmed;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Computes operational date respecting branch cutoff time (e.g. '03:30').
 * Times strictly before cutoff belong to the previous calendar day.
 */
export function computeOperationalDate(nowIso: string, cutoffHHMM: string): string {
  const datePart = nowIso.slice(0, 10);
  if (!CUTOFF_HHMM_RE.test(cutoffHHMM) || cutoffHHMM === '00:00') {
    return datePart;
  }
  const timeMatch = /T(\d{2}:\d{2})/.exec(nowIso);
  const currentHHMM = timeMatch?.[1] ?? '12:00';
  if (currentHHMM < cutoffHHMM) {
    const dt = new Date(`${datePart}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() - 1);
    return dt.toISOString().slice(0, 10);
  }
  return datePart;
}

function resolveBranchOperationalDate(db: DatabaseSync, branchId: string, explicitDate?: string): string {
  if (explicitDate) {
    return assertIsoDate(explicitDate, 'operational_date');
  }
  const row = db
    .prepare('SELECT operational_day_cutoff_time FROM branches WHERE id = ?')
    .get(branchId) as { operational_day_cutoff_time: string } | undefined;
  const cutoff = row?.operational_day_cutoff_time ?? '00:00';
  const now = new Date();
  const cairoOffsetIso = new Date(now.getTime() + 2 * 3600 * 1000).toISOString();
  return computeOperationalDate(cairoOffsetIso, cutoff);
}

function assertOwnerOrAccountantOrDelegated(
  ctx: ActionTransactionContext,
  delegatedPermissionCode: Phase13DelegatableCapability,
  actionName: string,
): void {
  if (ctx.actorType !== 'user') {
    return;
  }
  const actorRow = ctx.db
    .prepare(
      `SELECT r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND u.is_active = 1`,
    )
    .get(ctx.actorId ?? '') as { role_code: string } | undefined;
  if (!actorRow) {
    throw new Error(`RBAC_DENIED: active user required for ${actionName}`);
  }
  if (actorRow.role_code === 'owner' || actorRow.role_code === 'accountant') {
    return;
  }
  assertOwnerOrDelegatedCapability(ctx, delegatedPermissionCode, actionName);
}

function nextUniqueAccountCode(db: DatabaseSync, startBase: number): string {
  let num = startBase;
  while (
    db.prepare('SELECT 1 FROM accounts WHERE code = ?').get(String(num)) !== undefined
  ) {
    num += 1;
  }
  return String(num);
}

function nextCustodyCode(
  db: DatabaseSync,
  table: 'custody_wallets' | 'custody_revenue_sources',
  prefix: string,
): string {
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number } | undefined;
  let seq = Number(row?.cnt ?? 0) + 1;
  let code = `${prefix}-${String(seq).padStart(3, '0')}`;
  while (db.prepare(`SELECT 1 FROM ${table} WHERE code = ?`).get(code) !== undefined) {
    seq += 1;
    code = `${prefix}-${String(seq).padStart(3, '0')}`;
  }
  return code;
}

function nextCustodyTxNumber(db: DatabaseSync, dateIso: string): string {
  const ymd = dateIso.replace(/-/g, '');
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM custody_transactions').get() as
    | { cnt: number }
    | undefined;
  let seq = Number(row?.cnt ?? 0) + 1;
  let candidate = `CUS-${ymd}-${String(seq).padStart(4, '0')}`;
  while (
    db.prepare('SELECT 1 FROM custody_transactions WHERE tx_number = ?').get(candidate) !== undefined
  ) {
    seq += 1;
    candidate = `CUS-${ymd}-${String(seq).padStart(4, '0')}`;
  }
  return candidate;
}

function getAccountGlBalance(
  db: DatabaseSync,
  accountId: string,
  asOfDate?: string,
): { debit_piasters: number; credit_piasters: number; net_piasters: number } {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_piasters), 0) AS d,
              COALESCE(SUM(jl.credit_piasters), 0) AS c
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       WHERE jl.account_id = ?
         AND (? IS NULL OR je.entry_date <= ?)`,
    )
    .get(accountId, asOfDate ?? null, asOfDate ?? null) as
    | { d: number; c: number }
    | undefined;
  const debit = Number(row?.d ?? 0);
  const credit = Number(row?.c ?? 0);
  return {
    debit_piasters: debit,
    credit_piasters: credit,
    net_piasters: debit - credit,
  };
}

interface CustodyWalletDbRow {
  id: string;
  branch_id: string;
  code: string;
  name: string;
  wallet_kind: 'main_safe' | 'sub_safe' | 'personal_custody';
  account_id: string;
  holder_name: string | null;
  holder_user_id: string | null;
  allow_negative: 0 | 1;
  is_active: 0 | 1;
  notes: string | null;
  created_by: string;
  created_at: string;
}

function loadActiveWallet(
  db: DatabaseSync,
  walletId: string,
  expectedBranchId?: string,
): CustodyWalletDbRow {
  const row = db
    .prepare('SELECT * FROM custody_wallets WHERE id = ?')
    .get(walletId) as unknown as CustodyWalletDbRow | undefined;
  if (!row || row.is_active !== 1) {
    throw new Error(`CUSTODY_WALLET_NOT_FOUND_OR_INACTIVE: '${walletId}'`);
  }
  if (expectedBranchId && row.branch_id !== expectedBranchId) {
    throw new Error(
      `CROSS_BRANCH: wallet '${row.id}' belongs to '${row.branch_id}', not '${expectedBranchId}'`,
    );
  }
  return row;
}

function isActiveOwner(db: DatabaseSync, userId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS ok
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND u.is_active = 1 AND r.code = 'owner'
       LIMIT 1`,
    )
    .get(userId) as { ok: number } | undefined;
  return Boolean(row);
}

function resolvePinVerificationUserId(
  db: DatabaseSync,
  actorId: string | null,
  delegatedCaps: readonly Phase13DelegatableCapability[],
): string {
  if (actorId) {
    if (isActiveOwner(db, actorId)) {
      return actorId;
    }
    const activeUser = db
      .prepare('SELECT id FROM users WHERE id = ? AND is_active = 1 LIMIT 1')
      .get(actorId) as { id: string } | undefined;
    if (activeUser && delegatedCaps.some((cap) => hasDelegatedCapability(db, activeUser.id, cap))) {
      return activeUser.id;
    }
  }
  throw new Error(
    `OWNER_OR_DELEGATION_REQUIRED: active owner or delegated user required for PIN verification (${delegatedCaps.join('|')})`,
  );
}

function isAccountUnderCashOrCustodySubtree(db: DatabaseSync, accountId: string): boolean {
  let cursor: string | null = accountId;
  for (let depth = 0; depth < 12 && cursor; depth += 1) {
    const acc = db
      .prepare('SELECT id, parent_account_id, system_role FROM accounts WHERE id = ?')
      .get(cursor) as { id: string; parent_account_id: string | null; system_role: string | null } | undefined;
    if (!acc) return false;
    if (
      acc.id === 'acc_grp_1001' ||
      acc.id === 'acc_grp_1100' ||
      acc.system_role === 'main_safe' ||
      acc.system_role === 'cash_drawer' ||
      acc.system_role === 'bank_card_pos' ||
      acc.system_role === 'instapay' ||
      acc.system_role === 'mobile_wallet'
    ) {
      return true;
    }
    cursor = acc.parent_account_id;
  }
  return false;
}

function assertWalletOutflowAllowed(
  db: DatabaseSync,
  wallet: CustodyWalletDbRow,
  outflowPiasters: number,
): void {
  if (Number(wallet.allow_negative) === 1) {
    return;
  }
  const bal = getAccountGlBalance(db, wallet.account_id).net_piasters;
  if (bal - outflowPiasters < 0) {
    throw new Error(
      `INSUFFICIENT_CUSTODY_BALANCE: wallet '${wallet.name}' (${wallet.code}) balance=${bal} piasters < outflow=${outflowPiasters} piasters`,
    );
  }
}

function postPluginJournal(
  ctx: ActionTransactionContext,
  params: {
    branch_id: string;
    entry_date: string;
    description: string;
    reference_type: string;
    reference_id: string;
    lines: Array<{
      account_id?: string;
      system_role?: string;
      cost_center_id?: string | null;
      subledger_entity_type?: string | null;
      subledger_entity_id?: string | null;
      debit_piasters: number;
      credit_piasters: number;
      memo?: string | null;
    }>;
    idempotencySuffix: string;
  },
): { journal_entry_id: string; entry_number: string } {
  const res = executeRegisteredAction(
    'accounting.journal.postFromPlugin',
    {
      branch_id: params.branch_id,
      plugin_id: CUSTODY_PLUGIN_ID,
      entry_date: params.entry_date,
      description: params.description,
      reference_type: params.reference_type,
      reference_id: params.reference_id,
      lines: params.lines,
    },
    {
      db: ctx.db,
      actorType: 'system',
      actorId: ctx.actorId ?? 'user_owner_default',
      deviceId: ctx.deviceId,
      // Outer custody.* dryRun owns the enclosing transaction/SAVEPOINT rollback;
      // nested dryRun: true would roll back inner rows prematurely and break FK validation.
      dryRun: false,
      idempotencyKey: `custody_je_${params.idempotencySuffix}`,
      enforcePluginEntitlements: true,
      branchId: params.branch_id,
    },
  );
  return res.data as { journal_entry_id: string; entry_number: string };
}

export interface CustodyWalletOutput {
  wallet_id: string;
  branch_id: string;
  code: string;
  name: string;
  wallet_kind: 'main_safe' | 'sub_safe' | 'personal_custody';
  account_id: string;
  account_code: string;
  account_name: string;
  holder_name: string | null;
  holder_user_id: string | null;
  allow_negative: boolean;
  is_active: boolean;
  notes: string | null;
  balance_piasters: number;
  total_inflow_piasters: number;
  total_outflow_piasters: number;
  is_negative_owed_to_holder: boolean;
}

function formatWalletRow(db: DatabaseSync, w: CustodyWalletDbRow): CustodyWalletOutput {
  const acc = db
    .prepare('SELECT code, name FROM accounts WHERE id = ?')
    .get(w.account_id) as { code: string; name: string } | undefined;
  const gl = getAccountGlBalance(db, w.account_id);
  return {
    wallet_id: w.id,
    branch_id: w.branch_id,
    code: w.code,
    name: w.name,
    wallet_kind: w.wallet_kind,
    account_id: w.account_id,
    account_code: acc?.code ?? '',
    account_name: acc?.name ?? '',
    holder_name: w.holder_name,
    holder_user_id: w.holder_user_id,
    allow_negative: Number(w.allow_negative) === 1,
    is_active: Number(w.is_active) === 1,
    notes: w.notes,
    balance_piasters: gl.net_piasters,
    total_inflow_piasters: gl.debit_piasters,
    total_outflow_piasters: gl.credit_piasters,
    is_negative_owed_to_holder: gl.net_piasters < 0,
  };
}

// ============================================================
// 1. custody.wallet.{create, update, list}
// ============================================================
export interface CustodyWalletCreateInput {
  branch_id: string;
  code?: string;
  name: string;
  wallet_kind: 'main_safe' | 'sub_safe' | 'personal_custody';
  account_id?: string;
  holder_name?: string;
  holder_user_id?: string;
  allow_negative: boolean;
  opening_balance_piasters?: number;
  opening_date?: string;
  owner_pin?: string;
  notes?: string;
}

export const custodyWalletCreateAction = defineAction<
  CustodyWalletCreateInput,
  CustodyWalletOutput
>({
  name: 'custody.wallet.create',
  module: 'custody',
  permissionCode: 'accounting.safe.transfer',
  description: 'Create a safe or personal custody wallet automatically linked to a NexBooks COA account',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_wallet',
  validate(raw) {
    const obj = asRecord(raw, 'custody.wallet.create');
    const kind = requireString(obj, 'wallet_kind', 'custody.wallet.create');
    if (kind !== 'main_safe' && kind !== 'sub_safe' && kind !== 'personal_custody') {
      throw new Error(`INVALID_WALLET_KIND: '${kind}'`);
    }
    const allowNeg = optionalBoolean(obj, 'allow_negative');
    const openingRaw = optionalInt(obj, 'opening_balance_piasters');
    const openingDate = optionalString(obj, 'opening_date');
    if (openingDate && !/^\d{4}-\d{2}-\d{2}$/.test(openingDate)) {
      throw new Error(`custody.wallet.create.opening_date must be YYYY-MM-DD (got '${openingDate}')`);
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'custody.wallet.create'),
      code: optionalString(obj, 'code'),
      name: requireString(obj, 'name', 'custody.wallet.create'),
      wallet_kind: kind,
      account_id: optionalString(obj, 'account_id'),
      holder_name: optionalString(obj, 'holder_name'),
      holder_user_id: optionalString(obj, 'holder_user_id'),
      allow_negative: allowNeg ?? (kind === 'personal_custody' || kind === 'sub_safe'),
      opening_balance_piasters: openingRaw,
      opening_date: openingDate,
      owner_pin: optionalString(obj, 'owner_pin'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(_input, output) {
    return output.wallet_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrAccountantOrDelegated(ctx, 'erp.coa.manage', 'custody.wallet.create');
    assertBranchExists(ctx.db, input.branch_id);

    const hasOpeningBalance =
      input.opening_balance_piasters !== undefined && input.opening_balance_piasters !== 0;
    if (hasOpeningBalance) {
      if (ctx.actorType === 'ai_agent') {
        throw new Error(
          'RBAC_DENIED: ai_agent is not permitted to execute custody.wallet.create with opening balance',
        );
      }
      if (ctx.actorType === 'user') {
        const actorIsAuthorized =
          Boolean(ctx.actorId) &&
          (isActiveOwner(ctx.db, ctx.actorId!) ||
            hasDelegatedCapability(ctx.db, ctx.actorId!, 'erp.opening.balance') ||
            hasDelegatedCapability(ctx.db, ctx.actorId!, 'erp.fiscal.manage'));
        if (!actorIsAuthorized) {
          throw new Error(
            "OWNER_OR_DELEGATION_REQUIRED: capability 'erp.opening.balance' for custody.wallet.create requires owner role or explicit owner delegation",
          );
        }
        if (!(ctx.dryRun && !input.owner_pin)) {
          if (!input.owner_pin) {
            throw new Error(
              'OWNER_PIN_REQUIRED: 403 Owner PIN is required when setting a non-zero wallet opening balance',
            );
          }
          const pinUserId = resolvePinVerificationUserId(ctx.db, ctx.actorId, [
            'erp.opening.balance',
            'erp.fiscal.manage',
          ]);
          verifyDbUserPinWithLockout(ctx.db, {
            userId: pinUserId,
            rawPin: input.owner_pin,
            errorPrefix: 'INVALID_PIN',
          });
        }
      }
    }

    const code = input.code ?? nextCustodyCode(ctx.db, 'custody_wallets', 'WAL');
    const dupCode = ctx.db
      .prepare('SELECT id FROM custody_wallets WHERE code = ?')
      .get(code) as { id: string } | undefined;
    if (dupCode) {
      throw new Error(`WALLET_CODE_EXISTS: '${code}'`);
    }

    let accountId = input.account_id;
    if (accountId) {
      const acc = ctx.db
        .prepare('SELECT id, account_type, is_group, is_active FROM accounts WHERE id = ?')
        .get(accountId) as
        | { id: string; account_type: string; is_group: number; is_active: number }
        | undefined;
      if (
        !acc ||
        acc.is_active !== 1 ||
        Number(acc.is_group) === 1 ||
        acc.account_type !== 'asset' ||
        !isAccountUnderCashOrCustodySubtree(ctx.db, acc.id)
      ) {
        throw new Error(
          `INVALID_WALLET_ACCOUNT: '${accountId}' must be an active leaf asset account under Cash/Banks (1001) or Custody (1100)`,
        );
      }
      const alreadyBound = ctx.db
        .prepare('SELECT id FROM custody_wallets WHERE account_id = ?')
        .get(accountId) as { id: string } | undefined;
      if (alreadyBound) {
        throw new Error(`WALLET_ACCOUNT_ALREADY_LINKED: '${accountId}'`);
      }
    } else {
      const parentGroupId =
        input.wallet_kind === 'personal_custody' ? 'acc_grp_1100' : 'acc_grp_1001';
      const baseCode = input.wallet_kind === 'personal_custody' ? 1160 : 1060;
      const newCoaCode = nextUniqueAccountCode(ctx.db, baseCode);
      const coaRes = executeRegisteredAction(
        'accounting.account.create',
        {
          code: newCoaCode,
          name: input.name,
          account_type: 'asset',
          parent_account_id: parentGroupId,
          is_group: false,
        },
        {
          db: ctx.db,
          actorType: 'system',
          actorId: ctx.actorId ?? 'user_owner_default',
          deviceId: ctx.deviceId,
          // Outer custody.* dryRun owns the enclosing rollback.
          dryRun: false,
          idempotencyKey: `custody_coa_w_${ctx.idempotencyKey}`,
          enforcePluginEntitlements: true,
          branchId: input.branch_id,
        },
      );
      accountId = (coaRes.data as { account_id: string }).account_id;
    }

    const walletId = `cw_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO custody_wallets (
          id, branch_id, code, name, wallet_kind, account_id,
          holder_name, holder_user_id, allow_negative, is_active,
          notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        walletId,
        input.branch_id,
        code,
        input.name,
        input.wallet_kind,
        accountId,
        input.holder_name ?? null,
        input.holder_user_id ?? null,
        input.allow_negative ? 1 : 0,
        input.notes ?? null,
        ctx.actorId ?? 'user_owner_default',
        createdAt,
      );

    if (hasOpeningBalance && input.opening_balance_piasters !== undefined) {
      const asOfDate = input.opening_date ?? resolveBranchOperationalDate(ctx.db, input.branch_id);
      executeRegisteredAction(
        'accounting.openingBalance.set',
        {
          branch_id: input.branch_id,
          account_id: accountId,
          contra_equity_account_id: 'acc_3010',
          amount_piasters: input.opening_balance_piasters,
          as_of_date: asOfDate,
          owner_pin: input.owner_pin,
          description: `رصيد افتتاحي ${input.name}`,
        },
        {
          db: ctx.db,
          actorType: 'system',
          actorId: ctx.actorId ?? 'user_owner_default',
          deviceId: ctx.deviceId,
          // Outer custody.* dryRun owns the enclosing rollback.
          dryRun: false,
          idempotencyKey: `custody_wal_ob_${ctx.idempotencyKey}`,
          enforcePluginEntitlements: true,
          branchId: input.branch_id,
        },
      );
    }

    const created = ctx.db
      .prepare('SELECT * FROM custody_wallets WHERE id = ?')
      .get(walletId) as unknown as CustodyWalletDbRow;
    return formatWalletRow(ctx.db, created);
  },
});

export const custodyWalletUpdateAction = defineAction<
  {
    wallet_id: string;
    name?: string;
    holder_name?: string;
    allow_negative?: boolean;
    is_active?: boolean;
    notes?: string;
  },
  CustodyWalletOutput
>({
  name: 'custody.wallet.update',
  module: 'custody',
  permissionCode: 'accounting.safe.transfer',
  description: 'Update custody wallet holder, allow_negative policy, or active status',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_wallet',
  validate(raw) {
    const obj = asRecord(raw, 'custody.wallet.update');
    return {
      wallet_id: requireString(obj, 'wallet_id', 'custody.wallet.update'),
      name: optionalString(obj, 'name'),
      holder_name: optionalString(obj, 'holder_name'),
      allow_negative: optionalBoolean(obj, 'allow_negative'),
      is_active: optionalBoolean(obj, 'is_active'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(input) {
    return input.wallet_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrAccountantOrDelegated(ctx, 'erp.coa.manage', 'custody.wallet.update');
    const existing = ctx.db
      .prepare('SELECT * FROM custody_wallets WHERE id = ?')
      .get(input.wallet_id) as unknown as CustodyWalletDbRow | undefined;
    if (!existing) {
      throw new Error(`CUSTODY_WALLET_NOT_FOUND: '${input.wallet_id}'`);
    }
    if (ctx.branchId && existing.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: wallet '${existing.id}' belongs to '${existing.branch_id}', not '${ctx.branchId}'`,
      );
    }

    ctx.db
      .prepare(
        `UPDATE custody_wallets
         SET name = COALESCE(?, name),
             holder_name = COALESCE(?, holder_name),
             allow_negative = COALESCE(?, allow_negative),
             is_active = COALESCE(?, is_active),
             notes = COALESCE(?, notes)
         WHERE id = ?`,
      )
      .run(
        input.name ?? null,
        input.holder_name ?? null,
        input.allow_negative === undefined ? null : input.allow_negative ? 1 : 0,
        input.is_active === undefined ? null : input.is_active ? 1 : 0,
        input.notes ?? null,
        existing.id,
      );

    const updated = ctx.db
      .prepare('SELECT * FROM custody_wallets WHERE id = ?')
      .get(existing.id) as unknown as CustodyWalletDbRow;
    return formatWalletRow(ctx.db, updated);
  },
});

export const custodyWalletListAction = defineAction<
  { branch_id?: string; include_inactive?: boolean },
  { wallets: CustodyWalletOutput[] }
>({
  name: 'custody.wallet.list',
  module: 'custody',
  permissionCode: 'accounting.reports.read',
  description: 'List safes and personal custody wallets with live GL balances',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'custody_wallet',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'custody.wallet.list');
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      include_inactive: optionalBoolean(obj, 'include_inactive') ?? false,
    };
  },
  getEntityId(input) {
    return input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('branch_id = ?');
      params.push(input.branch_id);
    }
    if (!input.include_inactive) {
      clauses.push('is_active = 1');
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(`SELECT * FROM custody_wallets ${whereSql} ORDER BY wallet_kind ASC, code ASC`)
      .all(...params) as unknown as CustodyWalletDbRow[];
    return {
      wallets: rows.map((w) => formatWalletRow(ctx.db, w)),
    };
  },
});

// ============================================================
// 2. custody.revenueSource.{create, update, list}
// ============================================================
export interface CustodyRevenueSourceOutput {
  revenue_source_id: string;
  branch_id: string;
  code: string;
  name: string;
  source_kind: 'tickets' | 'tenant_rent' | 'utility_recovery' | 'sub_activity' | 'other';
  revenue_account_id: string;
  revenue_account_code: string;
  revenue_account_name: string;
  default_sub_category: string | null;
  is_active: boolean;
  notes: string | null;
}

interface CustodyRevenueSourceDbRow {
  id: string;
  branch_id: string;
  code: string;
  name: string;
  source_kind: 'tickets' | 'tenant_rent' | 'utility_recovery' | 'sub_activity' | 'other';
  revenue_account_id: string;
  default_sub_category: string | null;
  is_active: 0 | 1;
  notes: string | null;
}

function formatRevenueSourceRow(
  db: DatabaseSync,
  rs: CustodyRevenueSourceDbRow,
): CustodyRevenueSourceOutput {
  const acc = db
    .prepare('SELECT code, name FROM accounts WHERE id = ?')
    .get(rs.revenue_account_id) as { code: string; name: string } | undefined;
  return {
    revenue_source_id: rs.id,
    branch_id: rs.branch_id,
    code: rs.code,
    name: rs.name,
    source_kind: rs.source_kind,
    revenue_account_id: rs.revenue_account_id,
    revenue_account_code: acc?.code ?? '',
    revenue_account_name: acc?.name ?? '',
    default_sub_category: rs.default_sub_category,
    is_active: Number(rs.is_active) === 1,
    notes: rs.notes,
  };
}

export const custodyRevenueSourceCreateAction = defineAction<
  {
    branch_id: string;
    code?: string;
    name: string;
    source_kind: 'tickets' | 'tenant_rent' | 'utility_recovery' | 'sub_activity' | 'other';
    revenue_account_id?: string;
    default_sub_category?: string;
    notes?: string;
  },
  CustodyRevenueSourceOutput
>({
  name: 'custody.revenueSource.create',
  module: 'custody',
  permissionCode: 'accounting.safe.transfer',
  description: 'Create a non-POS revenue source or tenant linked to a 4xxx revenue account in NexBooks',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_revenue_source',
  validate(raw) {
    const obj = asRecord(raw, 'custody.revenueSource.create');
    const kind = optionalString(obj, 'source_kind') ?? 'other';
    if (
      kind !== 'tickets' &&
      kind !== 'tenant_rent' &&
      kind !== 'utility_recovery' &&
      kind !== 'sub_activity' &&
      kind !== 'other'
    ) {
      throw new Error(`INVALID_SOURCE_KIND: '${kind}'`);
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'custody.revenueSource.create'),
      code: optionalString(obj, 'code'),
      name: requireString(obj, 'name', 'custody.revenueSource.create'),
      source_kind: kind,
      revenue_account_id: optionalString(obj, 'revenue_account_id'),
      default_sub_category: optionalString(obj, 'default_sub_category'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(_input, output) {
    return output.revenue_source_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrAccountantOrDelegated(ctx, 'erp.coa.manage', 'custody.revenueSource.create');
    assertBranchExists(ctx.db, input.branch_id);

    const code = input.code ?? nextCustodyCode(ctx.db, 'custody_revenue_sources', 'REV');
    const dup = ctx.db
      .prepare('SELECT id FROM custody_revenue_sources WHERE code = ?')
      .get(code) as { id: string } | undefined;
    if (dup) {
      throw new Error(`REVENUE_SOURCE_CODE_EXISTS: '${code}'`);
    }

    let revAccountId = input.revenue_account_id;
    if (revAccountId) {
      const acc = ctx.db
        .prepare('SELECT id, account_type, is_group, is_active FROM accounts WHERE id = ?')
        .get(revAccountId) as
        | { id: string; account_type: string; is_group: number; is_active: number }
        | undefined;
      if (!acc || acc.is_active !== 1 || Number(acc.is_group) === 1 || acc.account_type !== 'revenue') {
        throw new Error(`INVALID_REVENUE_ACCOUNT: '${revAccountId}' must be an active leaf revenue account`);
      }
    } else {
      const newCoaCode = nextUniqueAccountCode(ctx.db, 4100);
      const coaRes = executeRegisteredAction(
        'accounting.account.create',
        {
          code: newCoaCode,
          name: `إيراد: ${input.name}`,
          account_type: 'revenue',
          parent_account_id: 'acc_grp_4000',
          is_group: false,
        },
        {
          db: ctx.db,
          actorType: 'system',
          actorId: ctx.actorId ?? 'user_owner_default',
          deviceId: ctx.deviceId,
          // Outer custody.* dryRun owns the enclosing rollback.
          dryRun: false,
          idempotencyKey: `custody_coa_r_${ctx.idempotencyKey}`,
          enforcePluginEntitlements: true,
          branchId: input.branch_id,
        },
      );
      revAccountId = (coaRes.data as { account_id: string }).account_id;
    }

    const id = `crs_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO custody_revenue_sources (
          id, branch_id, code, name, source_kind, revenue_account_id,
          default_sub_category, is_active, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        id,
        input.branch_id,
        code,
        input.name,
        input.source_kind,
        revAccountId,
        input.default_sub_category ?? null,
        input.notes ?? null,
        ctx.actorId ?? 'user_owner_default',
        createdAt,
      );

    const row = ctx.db
      .prepare('SELECT * FROM custody_revenue_sources WHERE id = ?')
      .get(id) as unknown as CustodyRevenueSourceDbRow;
    return formatRevenueSourceRow(ctx.db, row);
  },
});

export const custodyRevenueSourceUpdateAction = defineAction<
  {
    revenue_source_id: string;
    name?: string;
    default_sub_category?: string;
    is_active?: boolean;
    notes?: string;
  },
  CustodyRevenueSourceOutput
>({
  name: 'custody.revenueSource.update',
  module: 'custody',
  permissionCode: 'accounting.safe.transfer',
  description: 'Update a non-POS revenue source',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_revenue_source',
  validate(raw) {
    const obj = asRecord(raw, 'custody.revenueSource.update');
    return {
      revenue_source_id: requireString(obj, 'revenue_source_id', 'custody.revenueSource.update'),
      name: optionalString(obj, 'name'),
      default_sub_category: optionalString(obj, 'default_sub_category'),
      is_active: optionalBoolean(obj, 'is_active'),
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(input) {
    return input.revenue_source_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrAccountantOrDelegated(ctx, 'erp.coa.manage', 'custody.revenueSource.update');
    const row = ctx.db
      .prepare('SELECT * FROM custody_revenue_sources WHERE id = ?')
      .get(input.revenue_source_id) as unknown as CustodyRevenueSourceDbRow | undefined;
    if (!row) {
      throw new Error(`REVENUE_SOURCE_NOT_FOUND: '${input.revenue_source_id}'`);
    }
    if (ctx.branchId && row.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: revenue source '${row.id}' belongs to '${row.branch_id}', not '${ctx.branchId}'`,
      );
    }
    ctx.db
      .prepare(
        `UPDATE custody_revenue_sources
         SET name = COALESCE(?, name),
             default_sub_category = COALESCE(?, default_sub_category),
             is_active = COALESCE(?, is_active),
             notes = COALESCE(?, notes)
         WHERE id = ?`,
      )
      .run(
        input.name ?? null,
        input.default_sub_category ?? null,
        input.is_active === undefined ? null : input.is_active ? 1 : 0,
        input.notes ?? null,
        row.id,
      );
    const updated = ctx.db
      .prepare('SELECT * FROM custody_revenue_sources WHERE id = ?')
      .get(row.id) as unknown as CustodyRevenueSourceDbRow;
    return formatRevenueSourceRow(ctx.db, updated);
  },
});

export const custodyRevenueSourceListAction = defineAction<
  { branch_id?: string; include_inactive?: boolean },
  { revenue_sources: CustodyRevenueSourceOutput[] }
>({
  name: 'custody.revenueSource.list',
  module: 'custody',
  permissionCode: 'accounting.reports.read',
  description: 'List configured non-POS revenue sources and tenants',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'custody_revenue_source',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'custody.revenueSource.list');
    const branchRaw = optionalString(obj, 'branch_id');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      include_inactive: optionalBoolean(obj, 'include_inactive') ?? false,
    };
  },
  getEntityId(input) {
    return input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('branch_id = ?');
      params.push(input.branch_id);
    }
    if (!input.include_inactive) {
      clauses.push('is_active = 1');
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(`SELECT * FROM custody_revenue_sources ${whereSql} ORDER BY code ASC`)
      .all(...params) as unknown as CustodyRevenueSourceDbRow[];
    return {
      revenue_sources: rows.map((r) => formatRevenueSourceRow(ctx.db, r)),
    };
  },
});

// ============================================================
// 3. custody_transactions shared output formatter
// ============================================================
export type CustodyTxType =
  | 'transfer'
  | 'expense'
  | 'fixed_asset'
  | 'supplier_payment'
  | 'employee_advance'
  | 'advance_recovery'
  | 'revenue_collection'
  | 'owner_financing_in'
  | 'owner_financing_out';

export interface CustodyTransactionOutput {
  tx_id: string;
  tx_number: string;
  branch_id: string;
  tx_type: CustodyTxType;
  operational_date: string;
  recorded_at: string;
  wallet_id: string;
  wallet_name: string;
  counterparty_wallet_id: string | null;
  counterparty_wallet_name: string | null;
  target_account_id: string | null;
  target_account_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  revenue_source_id: string | null;
  revenue_source_name: string | null;
  employee_name: string | null;
  category_label: string | null;
  sub_category_label: string | null;
  amount_piasters: number;
  payment_method: string;
  ref_no: string | null;
  description: string;
  cost_center_id: string | null;
  docstatus: 0 | 1 | 2;
  reversal_of_tx_id: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  payment_entry_id: string | null;
  fixed_asset_id: string | null;
  cancel_reason: string | null;
  created_at: string;
}

interface CustodyTxDbRow {
  id: string;
  tx_number: string;
  branch_id: string;
  tx_type: CustodyTxType;
  operational_date: string;
  recorded_at: string;
  wallet_id: string;
  counterparty_wallet_id: string | null;
  target_account_id: string | null;
  supplier_id: string | null;
  revenue_source_id: string | null;
  employee_name: string | null;
  category_label: string | null;
  sub_category_label: string | null;
  amount_piasters: number;
  payment_method: string;
  ref_no: string | null;
  description: string;
  cost_center_id: string | null;
  docstatus: 0 | 1 | 2;
  reversal_of_tx_id: string | null;
  journal_entry_id: string | null;
  reversal_journal_entry_id: string | null;
  payment_entry_id: string | null;
  fixed_asset_id: string | null;
  cancel_reason: string | null;
  created_at: string;
}

function formatCustodyTxRow(db: DatabaseSync, row: CustodyTxDbRow): CustodyTransactionOutput {
  const w = db
    .prepare('SELECT name FROM custody_wallets WHERE id = ?')
    .get(row.wallet_id) as { name: string } | undefined;
  const cw = row.counterparty_wallet_id
    ? (db
        .prepare('SELECT name FROM custody_wallets WHERE id = ?')
        .get(row.counterparty_wallet_id) as { name: string } | undefined)
    : undefined;
  const acc = row.target_account_id
    ? (db
        .prepare('SELECT name FROM accounts WHERE id = ?')
        .get(row.target_account_id) as { name: string } | undefined)
    : undefined;
  const sup = row.supplier_id
    ? (db.prepare('SELECT name FROM suppliers WHERE id = ?').get(row.supplier_id) as
        | { name: string }
        | undefined)
    : undefined;
  const rs = row.revenue_source_id
    ? (db
        .prepare('SELECT name FROM custody_revenue_sources WHERE id = ?')
        .get(row.revenue_source_id) as { name: string } | undefined)
    : undefined;

  return {
    tx_id: row.id,
    tx_number: row.tx_number,
    branch_id: row.branch_id,
    tx_type: row.tx_type,
    operational_date: row.operational_date,
    recorded_at: row.recorded_at,
    wallet_id: row.wallet_id,
    wallet_name: w?.name ?? row.wallet_id,
    counterparty_wallet_id: row.counterparty_wallet_id,
    counterparty_wallet_name: cw?.name ?? null,
    target_account_id: row.target_account_id,
    target_account_name: acc?.name ?? null,
    supplier_id: row.supplier_id,
    supplier_name: sup?.name ?? null,
    revenue_source_id: row.revenue_source_id,
    revenue_source_name: rs?.name ?? null,
    employee_name: row.employee_name,
    category_label: row.category_label,
    sub_category_label: row.sub_category_label,
    amount_piasters: Number(row.amount_piasters),
    payment_method: row.payment_method,
    ref_no: row.ref_no,
    description: row.description,
    cost_center_id: row.cost_center_id,
    docstatus: row.docstatus,
    reversal_of_tx_id: row.reversal_of_tx_id,
    journal_entry_id: row.journal_entry_id,
    reversal_journal_entry_id: row.reversal_journal_entry_id,
    payment_entry_id: row.payment_entry_id,
    fixed_asset_id: row.fixed_asset_id,
    cancel_reason: row.cancel_reason,
    created_at: row.created_at,
  };
}

// ============================================================
// 4. custody.transfer.record (Wallet-to-Wallet Transfer — Zero P&L)
// ============================================================
export const custodyTransferRecordAction = defineAction<
  {
    branch_id: string;
    from_wallet_id: string;
    to_wallet_id: string;
    amount_piasters: number;
    operational_date?: string;
    payment_method: string;
    ref_no?: string;
    description: string;
    cost_center_id?: string;
  },
  CustodyTransactionOutput
>({
  name: 'custody.transfer.record',
  module: 'custody',
  permissionCode: 'accounting.safe.transfer',
  description: 'Transfer funds between safes and personal custody wallets with zero P&L impact',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_transaction',
  validate(raw) {
    const obj = asRecord(raw, 'custody.transfer.record');
    const fromWalletId = requireString(obj, 'from_wallet_id', 'custody.transfer.record');
    const toWalletId = requireString(obj, 'to_wallet_id', 'custody.transfer.record');
    if (fromWalletId === toWalletId) {
      throw new Error('from_wallet_id and to_wallet_id must differ');
    }
    const amount = requireInt(obj, 'amount_piasters', 'custody.transfer.record');
    if (amount <= 0) {
      throw new Error('custody.transfer.record.amount_piasters must be > 0');
    }
    const dateRaw = optionalString(obj, 'operational_date');
    return {
      branch_id: requireString(obj, 'branch_id', 'custody.transfer.record'),
      from_wallet_id: fromWalletId,
      to_wallet_id: toWalletId,
      amount_piasters: amount,
      operational_date: dateRaw ? assertIsoDate(dateRaw, 'operational_date') : undefined,
      payment_method: optionalString(obj, 'payment_method') ?? 'cash',
      ref_no: optionalString(obj, 'ref_no'),
      description: optionalString(obj, 'description') ?? 'تحويل عهدة',
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(_input, output) {
    return output.tx_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrAccountantOrDelegated(ctx, 'erp.payment.entry', 'custody.transfer.record');
    assertBranchExists(ctx.db, input.branch_id);

    const fromWallet = loadActiveWallet(ctx.db, input.from_wallet_id, input.branch_id);
    const toWallet = loadActiveWallet(ctx.db, input.to_wallet_id, input.branch_id);
    assertWalletOutflowAllowed(ctx.db, fromWallet, input.amount_piasters);

    const opDate = resolveBranchOperationalDate(ctx.db, input.branch_id, input.operational_date);
    const txId = `ctx_${crypto.randomUUID()}`;
    const txNumber = nextCustodyTxNumber(ctx.db, opDate);
    const nowIso = new Date().toISOString();

    const je = postPluginJournal(ctx, {
      branch_id: input.branch_id,
      entry_date: opDate,
      description: `Custody transfer ${txNumber}: ${fromWallet.name} -> ${toWallet.name} (${input.description})`,
      reference_type: 'custody_transfer',
      reference_id: txId,
      idempotencySuffix: `trf_${ctx.idempotencyKey}`,
      lines: [
        {
          account_id: toWallet.account_id,
          cost_center_id: input.cost_center_id ?? null,
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `Received custody from ${fromWallet.name}`,
        },
        {
          account_id: fromWallet.account_id,
          cost_center_id: input.cost_center_id ?? null,
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: `Transferred custody to ${toWallet.name}`,
        },
      ],
    });

    ctx.db
      .prepare(
        `INSERT INTO custody_transactions (
          id, tx_number, branch_id, tx_type, operational_date, recorded_at,
          wallet_id, counterparty_wallet_id, target_account_id, supplier_id,
          revenue_source_id, employee_name, category_label, sub_category_label,
          amount_piasters, payment_method, ref_no, description, cost_center_id,
          docstatus, journal_entry_id, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, 'transfer', ?, ?, ?, ?, ?, NULL, NULL, NULL, 'تحويل عهدة', 'تحويل بين عهد وخزائن', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        txId,
        txNumber,
        input.branch_id,
        opDate,
        nowIso,
        toWallet.id,
        fromWallet.id,
        fromWallet.account_id,
        input.amount_piasters,
        input.payment_method,
        input.ref_no ?? null,
        input.description,
        input.cost_center_id ?? null,
        je.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        ctx.actorId ?? 'user_owner_default',
        nowIso,
      );

    const row = ctx.db
      .prepare('SELECT * FROM custody_transactions WHERE id = ?')
      .get(txId) as unknown as CustodyTxDbRow;
    return formatCustodyTxRow(ctx.db, row);
  },
});

// ============================================================
// 5. custody.spend.record (4 Modes: expense, fixed_asset, supplier_payment, employee_advance)
// ============================================================
export interface CustodySpendInput {
  branch_id: string;
  wallet_id: string;
  spend_kind: 'expense' | 'fixed_asset' | 'supplier_payment' | 'employee_advance';
  amount_piasters: number;
  operational_date?: string;
  target_account_id?: string;
  supplier_id?: string;
  references?: Array<{ reference_type: 'purchase_invoice'; reference_id: string; allocated_piasters: number }>;
  bill_allocations?: Array<{ supplier_bill_id: string; allocated_piasters: number }>;
  employee_name?: string;
  asset_name?: string;
  category_label?: string;
  sub_category_label?: string;
  payment_method: string;
  ref_no?: string;
  description: string;
  cost_center_id?: string;
}

export const custodySpendRecordAction = defineAction<
  CustodySpendInput,
  CustodyTransactionOutput
>({
  name: 'custody.spend.record',
  module: 'custody',
  permissionCode: 'accounting.expense.record',
  description:
    'Spend directly from a custody wallet or safe: operational expense, fixed asset, supplier payment (2010), or employee advance (1150)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_transaction',
  validate(raw) {
    const obj = asRecord(raw, 'custody.spend.record');
    const kind = requireString(obj, 'spend_kind', 'custody.spend.record');
    if (
      kind !== 'expense' &&
      kind !== 'fixed_asset' &&
      kind !== 'supplier_payment' &&
      kind !== 'employee_advance'
    ) {
      throw new Error(`INVALID_SPEND_KIND: '${kind}'`);
    }
    const amount = requireInt(obj, 'amount_piasters', 'custody.spend.record');
    if (amount <= 0) {
      throw new Error('custody.spend.record.amount_piasters must be > 0');
    }
    const dateRaw = optionalString(obj, 'operational_date');
    const supplierId = optionalString(obj, 'supplier_id');
    const targetAccId = optionalString(obj, 'target_account_id');
    const empName = optionalString(obj, 'employee_name');

    if (kind === 'expense' && !targetAccId) {
      throw new Error('custody.spend.record requires target_account_id for expense');
    }
    if (kind === 'fixed_asset' && !targetAccId) {
      throw new Error('custody.spend.record requires target_account_id (15xx) for fixed_asset');
    }
    if (kind === 'supplier_payment' && !supplierId) {
      throw new Error('custody.spend.record requires supplier_id for supplier_payment');
    }
    if (kind === 'employee_advance') {
      if (!empName) {
        throw new Error('custody.spend.record requires employee_name for employee_advance');
      }
      if (supplierId) {
        throw new Error('ADVANCE_SUPPLIER_FORBIDDEN: employee advances cannot specify supplier_id');
      }
    }

    const refs = Array.isArray(obj['references'])
      ? (obj['references'] as Array<{
          reference_type: 'purchase_invoice';
          reference_id: string;
          allocated_piasters: number;
        }>)
      : undefined;
    const billAllocs = Array.isArray(obj['bill_allocations'])
      ? (obj['bill_allocations'] as Array<{ supplier_bill_id: string; allocated_piasters: number }>)
      : undefined;

    return {
      branch_id: requireString(obj, 'branch_id', 'custody.spend.record'),
      wallet_id: requireString(obj, 'wallet_id', 'custody.spend.record'),
      spend_kind: kind,
      amount_piasters: amount,
      operational_date: dateRaw ? assertIsoDate(dateRaw, 'operational_date') : undefined,
      target_account_id: targetAccId,
      supplier_id: supplierId,
      references: refs,
      bill_allocations: billAllocs,
      employee_name: empName,
      asset_name: optionalString(obj, 'asset_name'),
      category_label: optionalString(obj, 'category_label'),
      sub_category_label: optionalString(obj, 'sub_category_label'),
      payment_method: optionalString(obj, 'payment_method') ?? 'cash',
      ref_no: optionalString(obj, 'ref_no'),
      description: requireString(obj, 'description', 'custody.spend.record'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(_input, output) {
    return output.tx_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrAccountantOrDelegated(ctx, 'erp.payment.entry', 'custody.spend.record');
    assertBranchExists(ctx.db, input.branch_id);

    const wallet = loadActiveWallet(ctx.db, input.wallet_id, input.branch_id);
    assertWalletOutflowAllowed(ctx.db, wallet, input.amount_piasters);
    const opDate = resolveBranchOperationalDate(ctx.db, input.branch_id, input.operational_date);

    const txId = `ctx_${crypto.randomUUID()}`;
    const txNumber = nextCustodyTxNumber(ctx.db, opDate);
    const nowIso = new Date().toISOString();

    let journalEntryId: string | null = null;
    let paymentEntryId: string | null = null;
    let fixedAssetId: string | null = null;
    let resolvedTargetAccountId: string | null = input.target_account_id ?? null;

    if (input.spend_kind === 'expense') {
      const targetAcc = ctx.db
        .prepare('SELECT id, account_type, is_group, is_active FROM accounts WHERE id = ?')
        .get(input.target_account_id!) as
        | { id: string; account_type: string; is_group: number; is_active: number }
        | undefined;
      if (!targetAcc || targetAcc.is_active !== 1 || Number(targetAcc.is_group) === 1 || targetAcc.account_type !== 'expense') {
        throw new Error(`INVALID_EXPENSE_ACCOUNT: '${input.target_account_id!}'`);
      }
      const je = postPluginJournal(ctx, {
        branch_id: input.branch_id,
        entry_date: opDate,
        description: `Custody expense ${txNumber}: ${input.description}`,
        reference_type: 'custody_expense',
        reference_id: txId,
        idempotencySuffix: `exp_${ctx.idempotencyKey}`,
        lines: [
          {
            account_id: targetAcc.id,
            cost_center_id: input.cost_center_id ?? null,
            debit_piasters: input.amount_piasters,
            credit_piasters: 0,
            memo: input.description,
          },
          {
            account_id: wallet.account_id,
            cost_center_id: input.cost_center_id ?? null,
            debit_piasters: 0,
            credit_piasters: input.amount_piasters,
            memo: `Paid from ${wallet.name}`,
          },
        ],
      });
      journalEntryId = je.journal_entry_id;
    } else if (input.spend_kind === 'fixed_asset') {
      const assetAcc = ctx.db
        .prepare('SELECT id, account_type, is_group, is_active FROM accounts WHERE id = ?')
        .get(input.target_account_id!) as
        | { id: string; account_type: string; is_group: number; is_active: number }
        | undefined;
      if (!assetAcc || assetAcc.is_active !== 1 || Number(assetAcc.is_group) === 1 || assetAcc.account_type !== 'asset') {
        throw new Error(`INVALID_FIXED_ASSET_ACCOUNT: '${input.target_account_id!}'`);
      }
      const je = postPluginJournal(ctx, {
        branch_id: input.branch_id,
        entry_date: opDate,
        description: `Custody fixed asset ${txNumber}: ${input.asset_name ?? input.description}`,
        reference_type: 'custody_fixed_asset',
        reference_id: txId,
        idempotencySuffix: `fa_${ctx.idempotencyKey}`,
        lines: [
          {
            account_id: assetAcc.id,
            cost_center_id: input.cost_center_id ?? null,
            debit_piasters: input.amount_piasters,
            credit_piasters: 0,
            memo: input.asset_name ?? input.description,
          },
          {
            account_id: wallet.account_id,
            cost_center_id: input.cost_center_id ?? null,
            debit_piasters: 0,
            credit_piasters: input.amount_piasters,
            memo: `Paid from ${wallet.name}`,
          },
        ],
      });
      journalEntryId = je.journal_entry_id;

      const faRes = executeRegisteredAction(
        'accounting.fixedAsset.register',
        {
          branch_id: input.branch_id,
          name: input.asset_name ?? input.description,
          asset_account_id: assetAcc.id,
          acquisition_date: opDate,
          acquisition_cost_piasters: input.amount_piasters,
          source_type: 'custody_tx',
          source_id: txId,
          journal_entry_id: je.journal_entry_id,
          notes: input.description,
        },
        {
          db: ctx.db,
          actorType: 'system',
          actorId: ctx.actorId ?? 'user_owner_default',
          deviceId: ctx.deviceId,
          // Outer custody.* dryRun owns the enclosing rollback.
          dryRun: false,
          idempotencyKey: `custody_fa_${ctx.idempotencyKey}`,
          enforcePluginEntitlements: true,
          branchId: input.branch_id,
        },
      );
      fixedAssetId = (faRes.data as { fixed_asset_id: string }).fixed_asset_id;
    } else if (input.spend_kind === 'supplier_payment') {
      const peRes = executeRegisteredAction(
        'accounting.paymentEntry.create',
        {
          branch_id: input.branch_id,
          payment_type: 'pay',
          party_type: 'supplier',
          party_id: input.supplier_id!,
          paid_account_id: wallet.account_id,
          paid_amount_piasters: input.amount_piasters,
          posting_date: opDate,
          cost_center_id: input.cost_center_id,
          notes: `${txNumber}: ${input.description}`,
          save_as_draft: false,
          references: input.references ?? [],
          bill_allocations: input.bill_allocations ?? [],
        },
        {
          db: ctx.db,
          actorType: 'system',
          actorId: ctx.actorId ?? 'user_owner_default',
          deviceId: ctx.deviceId,
          // Outer custody.* dryRun owns the enclosing rollback.
          dryRun: false,
          idempotencyKey: `custody_pe_${ctx.idempotencyKey}`,
          enforcePluginEntitlements: true,
          branchId: input.branch_id,
        },
      );
      const peData = peRes.data as { payment_entry_id: string; journal_entry_id: string };
      paymentEntryId = peData.payment_entry_id;
      journalEntryId = peData.journal_entry_id;
      const apAcc = ctx.db
        .prepare("SELECT id FROM accounts WHERE system_role = 'supplier_payable' LIMIT 1")
        .get() as { id: string } | undefined;
      resolvedTargetAccountId = apAcc?.id ?? null;
    } else {
      // employee_advance -> 1150 employee_advances (never touches supplier subledger)
      const advAcc = ctx.db
        .prepare("SELECT id FROM accounts WHERE system_role = 'employee_advances' LIMIT 1")
        .get() as { id: string } | undefined;
      if (!advAcc) {
        throw new Error('EMPLOYEE_ADVANCES_ACCOUNT_MISSING: acc_1150 missing');
      }
      resolvedTargetAccountId = advAcc.id;
      const je = postPluginJournal(ctx, {
        branch_id: input.branch_id,
        entry_date: opDate,
        description: `Employee advance ${txNumber} (${input.employee_name!}): ${input.description}`,
        reference_type: 'custody_employee_advance',
        reference_id: txId,
        idempotencySuffix: `adv_${ctx.idempotencyKey}`,
        lines: [
          {
            account_id: advAcc.id,
            cost_center_id: input.cost_center_id ?? null,
            subledger_entity_type: 'employee',
            subledger_entity_id: input.employee_name!,
            debit_piasters: input.amount_piasters,
            credit_piasters: 0,
            memo: `Advance to ${input.employee_name!}`,
          },
          {
            account_id: wallet.account_id,
            cost_center_id: input.cost_center_id ?? null,
            debit_piasters: 0,
            credit_piasters: input.amount_piasters,
            memo: `Paid from ${wallet.name}`,
          },
        ],
      });
      journalEntryId = je.journal_entry_id;
    }

    const defaultCat =
      input.category_label ??
      (input.spend_kind === 'supplier_payment'
        ? 'مشتريات'
        : input.spend_kind === 'fixed_asset'
          ? 'تجهيزات وأصول'
          : input.spend_kind === 'employee_advance'
            ? 'سلف موظفين'
            : 'تشغيل');

    ctx.db
      .prepare(
        `INSERT INTO custody_transactions (
          id, tx_number, branch_id, tx_type, operational_date, recorded_at,
          wallet_id, counterparty_wallet_id, target_account_id, supplier_id,
          revenue_source_id, employee_name, category_label, sub_category_label,
          amount_piasters, payment_method, ref_no, description, cost_center_id,
          docstatus, journal_entry_id, payment_entry_id, fixed_asset_id,
          idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        txId,
        txNumber,
        input.branch_id,
        input.spend_kind,
        opDate,
        nowIso,
        wallet.id,
        resolvedTargetAccountId,
        input.spend_kind === 'supplier_payment' ? (input.supplier_id ?? null) : null,
        input.spend_kind === 'employee_advance' ? (input.employee_name ?? null) : null,
        defaultCat,
        input.sub_category_label ?? null,
        input.amount_piasters,
        input.payment_method,
        input.ref_no ?? null,
        input.description,
        input.cost_center_id ?? null,
        journalEntryId,
        paymentEntryId,
        fixedAssetId,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        ctx.actorId ?? 'user_owner_default',
        nowIso,
      );

    const row = ctx.db
      .prepare('SELECT * FROM custody_transactions WHERE id = ?')
      .get(txId) as unknown as CustodyTxDbRow;
    return formatCustodyTxRow(ctx.db, row);
  },
});

// ============================================================
// 6. custody.advance.recover (Recover Employee Advance from 1150)
// ============================================================
export const custodyAdvanceRecoverAction = defineAction<
  {
    branch_id: string;
    wallet_id: string;
    employee_name: string;
    amount_piasters: number;
    operational_date?: string;
    description: string;
    cost_center_id?: string;
  },
  CustodyTransactionOutput
>({
  name: 'custody.advance.recover',
  module: 'custody',
  permissionCode: 'accounting.expense.record',
  description: 'Recover an employee advance from 1150 employee_advances back into a safe or custody wallet',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_transaction',
  validate(raw) {
    const obj = asRecord(raw, 'custody.advance.recover');
    const amount = requireInt(obj, 'amount_piasters', 'custody.advance.recover');
    if (amount <= 0) {
      throw new Error('custody.advance.recover.amount_piasters must be > 0');
    }
    const dateRaw = optionalString(obj, 'operational_date');
    return {
      branch_id: requireString(obj, 'branch_id', 'custody.advance.recover'),
      wallet_id: requireString(obj, 'wallet_id', 'custody.advance.recover'),
      employee_name: requireString(obj, 'employee_name', 'custody.advance.recover'),
      amount_piasters: amount,
      operational_date: dateRaw ? assertIsoDate(dateRaw, 'operational_date') : undefined,
      description: optionalString(obj, 'description') ?? 'تحصيل سلفة موظف',
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(_input, output) {
    return output.tx_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrAccountantOrDelegated(ctx, 'erp.payment.entry', 'custody.advance.recover');
    assertBranchExists(ctx.db, input.branch_id);

    const wallet = loadActiveWallet(ctx.db, input.wallet_id, input.branch_id);
    const advAcc = ctx.db
      .prepare("SELECT id FROM accounts WHERE system_role = 'employee_advances' LIMIT 1")
      .get() as { id: string } | undefined;
    if (!advAcc) {
      throw new Error('EMPLOYEE_ADVANCES_ACCOUNT_MISSING');
    }

    const opDate = resolveBranchOperationalDate(ctx.db, input.branch_id, input.operational_date);
    const txId = `ctx_${crypto.randomUUID()}`;
    const txNumber = nextCustodyTxNumber(ctx.db, opDate);
    const nowIso = new Date().toISOString();

    const je = postPluginJournal(ctx, {
      branch_id: input.branch_id,
      entry_date: opDate,
      description: `Advance recovery ${txNumber} (${input.employee_name}): ${input.description}`,
      reference_type: 'custody_advance_recovery',
      reference_id: txId,
      idempotencySuffix: `advrec_${ctx.idempotencyKey}`,
      lines: [
        {
          account_id: wallet.account_id,
          cost_center_id: input.cost_center_id ?? null,
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `Advance repaid by ${input.employee_name}`,
        },
        {
          account_id: advAcc.id,
          cost_center_id: input.cost_center_id ?? null,
          subledger_entity_type: 'employee',
          subledger_entity_id: input.employee_name,
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: `Repayment of advance (${input.employee_name})`,
        },
      ],
    });

    ctx.db
      .prepare(
        `INSERT INTO custody_transactions (
          id, tx_number, branch_id, tx_type, operational_date, recorded_at,
          wallet_id, target_account_id, employee_name, category_label, sub_category_label,
          amount_piasters, payment_method, description, cost_center_id,
          docstatus, journal_entry_id, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, 'advance_recovery', ?, ?, ?, ?, ?, 'سلف موظفين', 'تحصيل سلفة', ?, 'cash', ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        txId,
        txNumber,
        input.branch_id,
        opDate,
        nowIso,
        wallet.id,
        advAcc.id,
        input.employee_name,
        input.amount_piasters,
        input.description,
        input.cost_center_id ?? null,
        je.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        ctx.actorId ?? 'user_owner_default',
        nowIso,
      );

    const row = ctx.db
      .prepare('SELECT * FROM custody_transactions WHERE id = ?')
      .get(txId) as unknown as CustodyTxDbRow;
    return formatCustodyTxRow(ctx.db, row);
  },
});

// ============================================================
// 7. custody.revenue.record (Non-POS Revenue Collection with Cutoff)
// ============================================================
export const custodyRevenueRecordAction = defineAction<
  {
    branch_id: string;
    wallet_id: string;
    revenue_source_id: string;
    amount_piasters: number;
    operational_date?: string;
    category_label?: string;
    sub_category_label?: string;
    payment_method: string;
    ref_no?: string;
    description: string;
    cost_center_id?: string;
  },
  CustodyTransactionOutput
>({
  name: 'custody.revenue.record',
  module: 'custody',
  permissionCode: 'accounting.expense.record',
  description: 'Record non-POS daily revenue collection from a source/tenant into a safe or custody wallet',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_transaction',
  validate(raw) {
    const obj = asRecord(raw, 'custody.revenue.record');
    const amount = requireInt(obj, 'amount_piasters', 'custody.revenue.record');
    if (amount <= 0) {
      throw new Error('custody.revenue.record.amount_piasters must be > 0');
    }
    const dateRaw = optionalString(obj, 'operational_date');
    return {
      branch_id: requireString(obj, 'branch_id', 'custody.revenue.record'),
      wallet_id: requireString(obj, 'wallet_id', 'custody.revenue.record'),
      revenue_source_id: requireString(obj, 'revenue_source_id', 'custody.revenue.record'),
      amount_piasters: amount,
      operational_date: dateRaw ? assertIsoDate(dateRaw, 'operational_date') : undefined,
      category_label: optionalString(obj, 'category_label'),
      sub_category_label: optionalString(obj, 'sub_category_label'),
      payment_method: optionalString(obj, 'payment_method') ?? 'cash',
      ref_no: optionalString(obj, 'ref_no'),
      description: optionalString(obj, 'description') ?? 'إيراد يومي',
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(_input, output) {
    return output.tx_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrAccountantOrDelegated(ctx, 'erp.payment.entry', 'custody.revenue.record');
    assertBranchExists(ctx.db, input.branch_id);

    const wallet = loadActiveWallet(ctx.db, input.wallet_id, input.branch_id);
    const rs = ctx.db
      .prepare('SELECT * FROM custody_revenue_sources WHERE id = ?')
      .get(input.revenue_source_id) as unknown as CustodyRevenueSourceDbRow | undefined;
    if (!rs || rs.is_active !== 1) {
      throw new Error(`REVENUE_SOURCE_NOT_FOUND_OR_INACTIVE: '${input.revenue_source_id}'`);
    }
    if (rs.branch_id !== input.branch_id) {
      throw new Error(
        `CROSS_BRANCH: revenue source '${rs.id}' belongs to '${rs.branch_id}', not '${input.branch_id}'`,
      );
    }

    const opDate = resolveBranchOperationalDate(ctx.db, input.branch_id, input.operational_date);
    const txId = `ctx_${crypto.randomUUID()}`;
    const txNumber = nextCustodyTxNumber(ctx.db, opDate);
    const nowIso = new Date().toISOString();

    const je = postPluginJournal(ctx, {
      branch_id: input.branch_id,
      entry_date: opDate,
      description: `Revenue ${txNumber} (${rs.name}): ${input.description}`,
      reference_type: 'custody_revenue',
      reference_id: txId,
      idempotencySuffix: `rev_${ctx.idempotencyKey}`,
      lines: [
        {
          account_id: wallet.account_id,
          cost_center_id: input.cost_center_id ?? null,
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `Collected into ${wallet.name} (${rs.name})`,
        },
        {
          account_id: rs.revenue_account_id,
          cost_center_id: input.cost_center_id ?? null,
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: input.description,
        },
      ],
    });

    ctx.db
      .prepare(
        `INSERT INTO custody_transactions (
          id, tx_number, branch_id, tx_type, operational_date, recorded_at,
          wallet_id, target_account_id, revenue_source_id, category_label, sub_category_label,
          amount_piasters, payment_method, ref_no, description, cost_center_id,
          docstatus, journal_entry_id, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, 'revenue_collection', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        txId,
        txNumber,
        input.branch_id,
        opDate,
        nowIso,
        wallet.id,
        rs.revenue_account_id,
        rs.id,
        input.category_label ?? 'إيرادات تشغيل',
        input.sub_category_label ?? rs.default_sub_category ?? rs.name,
        input.amount_piasters,
        input.payment_method,
        input.ref_no ?? null,
        input.description,
        input.cost_center_id ?? null,
        je.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        ctx.actorId ?? 'user_owner_default',
        nowIso,
      );

    const row = ctx.db
      .prepare('SELECT * FROM custody_transactions WHERE id = ?')
      .get(txId) as unknown as CustodyTxDbRow;
    return formatCustodyTxRow(ctx.db, row);
  },
});

// ============================================================
// 8. custody.ownerFinancing.record (2050 Owner Current Account — Owner PIN Gate)
// ============================================================
export const custodyOwnerFinancingRecordAction = defineAction<
  {
    branch_id: string;
    wallet_id: string;
    direction: 'in' | 'out';
    amount_piasters: number;
    operational_date?: string;
    payment_method: string;
    ref_no?: string;
    description: string;
    owner_pin?: string;
    cost_center_id?: string;
  },
  CustodyTransactionOutput
>({
  name: 'custody.ownerFinancing.record',
  module: 'custody',
  permissionCode: 'accounting.journal.post',
  description: 'Record Owner Financing injection or repayment against 2050 Owner Current Account (requires live Owner PIN)',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_transaction',
  validate(raw) {
    const obj = asRecord(raw, 'custody.ownerFinancing.record');
    const dir = requireString(obj, 'direction', 'custody.ownerFinancing.record');
    if (dir !== 'in' && dir !== 'out') {
      throw new Error("direction must be 'in' or 'out'");
    }
    const amount = requireInt(obj, 'amount_piasters', 'custody.ownerFinancing.record');
    if (amount <= 0) {
      throw new Error('custody.ownerFinancing.record.amount_piasters must be > 0');
    }
    const dateRaw = optionalString(obj, 'operational_date');
    return {
      branch_id: requireString(obj, 'branch_id', 'custody.ownerFinancing.record'),
      wallet_id: requireString(obj, 'wallet_id', 'custody.ownerFinancing.record'),
      direction: dir,
      amount_piasters: amount,
      operational_date: dateRaw ? assertIsoDate(dateRaw, 'operational_date') : undefined,
      payment_method: optionalString(obj, 'payment_method') ?? 'cash',
      ref_no: optionalString(obj, 'ref_no'),
      description:
        optionalString(obj, 'description') ??
        (dir === 'in' ? 'تمويل المالك للسيولة' : 'رد تمويل المالك'),
      owner_pin: optionalString(obj, 'owner_pin'),
      cost_center_id: optionalString(obj, 'cost_center_id'),
    };
  },
  getEntityId(_input, output) {
    return output.tx_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.owner.financing', 'custody.ownerFinancing.record');

    if (ctx.actorType === 'user' && !(ctx.dryRun && !input.owner_pin)) {
      if (!input.owner_pin) {
        throw new Error('OWNER_PIN_REQUIRED: 403 Owner PIN is required for owner financing operations');
      }
      const pinUserId = resolvePinVerificationUserId(ctx.db, ctx.actorId, ['erp.owner.financing']);
      verifyDbUserPinWithLockout(ctx.db, {
        userId: pinUserId,
        rawPin: input.owner_pin,
        errorPrefix: 'INVALID_PIN',
      });
    }

    assertBranchExists(ctx.db, input.branch_id);
    const wallet = loadActiveWallet(ctx.db, input.wallet_id, input.branch_id);
    if (input.direction === 'out') {
      assertWalletOutflowAllowed(ctx.db, wallet, input.amount_piasters);
    }

    const ownerAcc = ctx.db
      .prepare("SELECT id FROM accounts WHERE system_role = 'owner_financing_payable' LIMIT 1")
      .get() as { id: string } | undefined;
    if (!ownerAcc) {
      throw new Error('OWNER_FINANCING_ACCOUNT_MISSING: acc_2050 missing');
    }

    const opDate = resolveBranchOperationalDate(ctx.db, input.branch_id, input.operational_date);
    const txId = `ctx_${crypto.randomUUID()}`;
    const txNumber = nextCustodyTxNumber(ctx.db, opDate);
    const nowIso = new Date().toISOString();
    const txType: CustodyTxType =
      input.direction === 'in' ? 'owner_financing_in' : 'owner_financing_out';

    const lines =
      input.direction === 'in'
        ? [
            {
              account_id: wallet.account_id,
              cost_center_id: input.cost_center_id ?? null,
              debit_piasters: input.amount_piasters,
              credit_piasters: 0,
              memo: `Owner financing into ${wallet.name}`,
            },
            {
              account_id: ownerAcc.id,
              cost_center_id: input.cost_center_id ?? null,
              debit_piasters: 0,
              credit_piasters: input.amount_piasters,
              memo: input.description,
            },
          ]
        : [
            {
              account_id: ownerAcc.id,
              cost_center_id: input.cost_center_id ?? null,
              debit_piasters: input.amount_piasters,
              credit_piasters: 0,
              memo: input.description,
            },
            {
              account_id: wallet.account_id,
              cost_center_id: input.cost_center_id ?? null,
              debit_piasters: 0,
              credit_piasters: input.amount_piasters,
              memo: `Owner repayment from ${wallet.name}`,
            },
          ];

    const je = postPluginJournal(ctx, {
      branch_id: input.branch_id,
      entry_date: opDate,
      description: `Owner Financing ${txNumber}: ${input.description}`,
      reference_type: txType,
      reference_id: txId,
      idempotencySuffix: `ofin_${ctx.idempotencyKey}`,
      lines,
    });

    ctx.db
      .prepare(
        `INSERT INTO custody_transactions (
          id, tx_number, branch_id, tx_type, operational_date, recorded_at,
          wallet_id, target_account_id, category_label, sub_category_label,
          amount_piasters, payment_method, ref_no, description, cost_center_id,
          docstatus, journal_entry_id, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'تمويل المالك', ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        txId,
        txNumber,
        input.branch_id,
        txType,
        opDate,
        nowIso,
        wallet.id,
        ownerAcc.id,
        input.direction === 'in' ? 'ضخ تمويل' : 'رد تمويل',
        input.amount_piasters,
        input.payment_method,
        input.ref_no ?? null,
        input.description,
        input.cost_center_id ?? null,
        je.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        ctx.actorId ?? 'user_owner_default',
        nowIso,
      );

    const row = ctx.db
      .prepare('SELECT * FROM custody_transactions WHERE id = ?')
      .get(txId) as unknown as CustodyTxDbRow;
    return formatCustodyTxRow(ctx.db, row);
  },
});

// ============================================================
// 9. custody.transaction.list & custody.transaction.cancel (Reversal Only)
// ============================================================
export const custodyTransactionListAction = defineAction<
  {
    branch_id?: string;
    wallet_id?: string;
    tx_type?: CustodyTxType;
    from_date?: string;
    to_date?: string;
    include_cancelled?: boolean;
    limit: number;
  },
  { transactions: CustodyTransactionOutput[] }
>({
  name: 'custody.transaction.list',
  module: 'custody',
  permissionCode: 'accounting.reports.read',
  description: 'List custody and safe transactions with optional filters',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'custody_transaction',
  validate(raw) {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'custody.transaction.list');
    const branchRaw = optionalString(obj, 'branch_id');
    const fromRaw = optionalString(obj, 'from_date');
    const toRaw = optionalString(obj, 'to_date');
    return {
      branch_id: branchRaw === 'all' ? undefined : branchRaw,
      wallet_id: optionalString(obj, 'wallet_id'),
      tx_type: optionalString(obj, 'tx_type') as CustodyTxType | undefined,
      from_date: fromRaw ? assertIsoDate(fromRaw, 'from_date') : undefined,
      to_date: toRaw ? assertIsoDate(toRaw, 'to_date') : undefined,
      include_cancelled: optionalBoolean(obj, 'include_cancelled') ?? true,
      limit: Math.max(1, Math.min(500, optionalInt(obj, 'limit') ?? 150)),
    };
  },
  getEntityId(input) {
    return input.wallet_id ?? input.branch_id ?? 'all';
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.wallet_id) {
      clauses.push('(wallet_id = ? OR counterparty_wallet_id = ?)');
      params.push(input.wallet_id, input.wallet_id);
    }
    if (input.tx_type) {
      clauses.push('tx_type = ?');
      params.push(input.tx_type);
    }
    if (input.from_date) {
      clauses.push('operational_date >= ?');
      params.push(input.from_date);
    }
    if (input.to_date) {
      clauses.push('operational_date <= ?');
      params.push(input.to_date);
    }
    if (!input.include_cancelled) {
      clauses.push('docstatus = 1');
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = ctx.db
      .prepare(
        `SELECT * FROM custody_transactions
         ${whereSql}
         ORDER BY operational_date DESC, recorded_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params, input.limit) as unknown as CustodyTxDbRow[];
    return {
      transactions: rows.map((r) => formatCustodyTxRow(ctx.db, r)),
    };
  },
});

export const custodyTransactionCancelAction = defineAction<
  { tx_id: string; cancel_reason: string; reversal_date?: string },
  CustodyTransactionOutput
>({
  name: 'custody.transaction.cancel',
  module: 'custody',
  permissionCode: 'accounting.journal.post',
  description: 'Cancel a custody transaction via immutable reversal GL entry without deleting historical rows',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'custody_transaction',
  validate(raw) {
    const obj = asRecord(raw, 'custody.transaction.cancel');
    const revDate = optionalString(obj, 'reversal_date');
    return {
      tx_id: requireString(obj, 'tx_id', 'custody.transaction.cancel'),
      cancel_reason: requireString(obj, 'cancel_reason', 'custody.transaction.cancel'),
      reversal_date: revDate ? assertIsoDate(revDate, 'reversal_date') : undefined,
    };
  },
  getEntityId(input) {
    return input.tx_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertOwnerOrDelegatedCapability(ctx, 'erp.document.cancel', 'custody.transaction.cancel');

    const orig = ctx.db
      .prepare('SELECT * FROM custody_transactions WHERE id = ?')
      .get(input.tx_id) as unknown as CustodyTxDbRow | undefined;
    if (!orig) {
      throw new Error(`CUSTODY_TX_NOT_FOUND: '${input.tx_id}'`);
    }
    if (ctx.branchId && orig.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: custody transaction '${orig.id}' belongs to '${orig.branch_id}', not '${ctx.branchId}'`,
      );
    }
    if (orig.docstatus !== 1) {
      throw new Error(`CUSTODY_TX_NOT_ACTIVE: '${orig.tx_number}' has docstatus=${String(orig.docstatus)}`);
    }

    let reversalJeId: string;
    if (orig.tx_type === 'supplier_payment' && orig.payment_entry_id) {
      const peCancel = executeRegisteredAction(
        'accounting.paymentEntry.cancel',
        {
          payment_entry_id: orig.payment_entry_id,
          cancel_reason: input.cancel_reason,
          reversal_date: input.reversal_date ?? orig.operational_date,
        },
        {
          db: ctx.db,
          actorType: 'system',
          actorId: ctx.actorId ?? 'user_owner_default',
          deviceId: ctx.deviceId,
          // Outer custody.* dryRun owns the enclosing rollback.
          dryRun: false,
          idempotencyKey: `custody_pecan_${ctx.idempotencyKey}`,
          enforcePluginEntitlements: true,
          branchId: orig.branch_id,
        },
      );
      reversalJeId = (peCancel.data as { reversal_journal_entry_id: string }).reversal_journal_entry_id;
    } else {
      if (!orig.journal_entry_id) {
        throw new Error(`CUSTODY_TX_NO_JOURNAL: '${orig.tx_number}'`);
      }
      const origLines = ctx.db
        .prepare(
          `SELECT account_id, cost_center_id, subledger_entity_type, subledger_entity_id,
                  debit_piasters, credit_piasters, memo
           FROM journal_lines
           WHERE journal_entry_id = ?
           ORDER BY rowid ASC`,
        )
        .all(orig.journal_entry_id) as Array<{
        account_id: string;
        cost_center_id: string | null;
        subledger_entity_type: string | null;
        subledger_entity_id: string | null;
        debit_piasters: number;
        credit_piasters: number;
        memo: string | null;
      }>;

      const revRes = postPluginJournal(ctx, {
        branch_id: orig.branch_id,
        entry_date: input.reversal_date ?? orig.operational_date,
        description: `Cancel ${orig.tx_number}: ${input.cancel_reason}`,
        reference_type: 'custody_reversal',
        reference_id: orig.id,
        idempotencySuffix: `can_${ctx.idempotencyKey}`,
        lines: origLines.map((l) => ({
          account_id: l.account_id,
          cost_center_id: l.cost_center_id,
          subledger_entity_type: l.subledger_entity_type,
          subledger_entity_id: l.subledger_entity_id,
          debit_piasters: Number(l.credit_piasters),
          credit_piasters: Number(l.debit_piasters),
          memo: `Reversal (${orig.tx_number}): ${input.cancel_reason}`,
        })),
      });
      reversalJeId = revRes.journal_entry_id;

      if (orig.fixed_asset_id) {
        executeRegisteredAction(
          'accounting.fixedAsset.dispose',
          {
            fixed_asset_id: orig.fixed_asset_id,
            status: 'cancelled',
            notes: input.cancel_reason,
          },
          {
            db: ctx.db,
            actorType: 'system',
            actorId: ctx.actorId ?? 'user_owner_default',
            deviceId: ctx.deviceId,
            // Outer custody.* dryRun owns the enclosing rollback.
            dryRun: false,
            idempotencyKey: `custody_facan_${ctx.idempotencyKey}`,
            enforcePluginEntitlements: true,
            branchId: orig.branch_id,
          },
        );
      }
    }

    const cancelledAt = new Date().toISOString();
    ctx.db
      .prepare(
        `UPDATE custody_transactions
         SET docstatus = 2,
             reversal_journal_entry_id = ?,
             cancel_reason = ?,
             cancelled_by = ?,
             cancelled_at = ?
         WHERE id = ?`,
      )
      .run(
        reversalJeId,
        input.cancel_reason,
        ctx.actorId ?? 'user_owner_default',
        cancelledAt,
        orig.id,
      );

    const updated = ctx.db
      .prepare('SELECT * FROM custody_transactions WHERE id = ?')
      .get(orig.id) as unknown as CustodyTxDbRow;
    return formatCustodyTxRow(ctx.db, updated);
  },
});

// ============================================================
// 10. custody.report.settlement (Custody Settlement Report — 0 Piaster Variance)
// ============================================================
export interface CustodySettlementOutput {
  wallet: CustodyWalletOutput;
  from_date: string;
  to_date: string;
  opening_balance_piasters: number;
  total_inflow_piasters: number;
  total_outflow_piasters: number;
  direct_gl_adjustments_piasters: number;
  closing_balance_piasters: number;
  gl_account_balance_piasters: number;
  variance_piasters: number;
  system_trial_balance_variance_piasters: number;
  inflow_count: number;
  outflow_count: number;
  inflow_by_source: Array<{ label: string; amount_piasters: number; count: number }>;
  outflow_by_category: Array<{ category: string; amount_piasters: number; count: number }>;
  outflow_by_subcategory: Array<{
    category: string;
    sub_category: string;
    amount_piasters: number;
    count: number;
  }>;
  daily_summary: Array<{
    date: string;
    inflow_piasters: number;
    inflow_count: number;
    outflow_piasters: number;
    outflow_count: number;
    net_piasters: number;
  }>;
  ledger_rows: Array<
    CustodyTransactionOutput & {
      direction: 'in' | 'out';
      signed_amount_piasters: number;
      running_balance_piasters: number;
    }
  >;
}

export const custodyReportSettlementAction = defineAction<
  { wallet_id: string; from_date: string; to_date: string },
  CustodySettlementOutput
>({
  name: 'custody.report.settlement',
  module: 'custody',
  permissionCode: 'accounting.reports.read',
  description: 'Generate detailed printable Custody Settlement statement reconciled against GL to 0 piaster variance',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'custody_wallet',
  validate(raw) {
    const obj = asRecord(raw, 'custody.report.settlement');
    const today = todayIsoDate();
    const fromRaw = optionalString(obj, 'from_date') ?? `${today.slice(0, 7)}-01`;
    const toRaw = optionalString(obj, 'to_date') ?? today;
    const fromDate = assertIsoDate(fromRaw, 'from_date');
    const toDate = assertIsoDate(toRaw, 'to_date');
    if (fromDate > toDate) {
      throw new Error('from_date must be <= to_date');
    }
    return {
      wallet_id: requireString(obj, 'wallet_id', 'custody.report.settlement'),
      from_date: fromDate,
      to_date: toDate,
    };
  },
  getEntityId(input) {
    return input.wallet_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    const walletRow = ctx.db
      .prepare('SELECT * FROM custody_wallets WHERE id = ?')
      .get(input.wallet_id) as unknown as CustodyWalletDbRow | undefined;
    if (!walletRow) {
      throw new Error(`CUSTODY_WALLET_NOT_FOUND: '${input.wallet_id}'`);
    }
    if (ctx.branchId && walletRow.branch_id !== ctx.branchId) {
      throw new Error(
        `CROSS_BRANCH: wallet '${walletRow.id}' belongs to '${walletRow.branch_id}', not '${ctx.branchId}'`,
      );
    }

    // 1. Opening balance strictly before from_date from GL
    const openRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_piasters - jl.credit_piasters), 0) AS net_open
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE jl.account_id = ? AND je.entry_date < ?`,
      )
      .get(walletRow.account_id, input.from_date) as { net_open: number } | undefined;
    const openingBalance = Number(openRow?.net_open ?? 0);

    // 2. GL balance as of to_date
    const glAsOf = getAccountGlBalance(ctx.db, walletRow.account_id, input.to_date).net_piasters;

    // 3. Custody transactions affecting this wallet during [from_date, to_date] that remain active as of to_date
    const periodTxs = ctx.db
      .prepare(
        `SELECT ct.*
         FROM custody_transactions ct
         LEFT JOIN journal_entries je_rev ON je_rev.id = ct.reversal_journal_entry_id
         WHERE (ct.wallet_id = ? OR ct.counterparty_wallet_id = ?)
           AND ct.operational_date >= ?
           AND ct.operational_date <= ?
           AND (
             ct.docstatus = 1
             OR (ct.docstatus = 2 AND je_rev.entry_date IS NOT NULL AND je_rev.entry_date > ?)
           )
         ORDER BY ct.operational_date ASC, ct.recorded_at ASC, ct.rowid ASC`,
      )
      .all(
        walletRow.id,
        walletRow.id,
        input.from_date,
        input.to_date,
        input.to_date,
      ) as unknown as CustodyTxDbRow[];

    let totalInflow = 0;
    let totalOutflow = 0;
    let inflowCount = 0;
    let outflowCount = 0;

    const inflowBySourceMap = new Map<string, { amount_piasters: number; count: number }>();
    const outflowByCatMap = new Map<string, { amount_piasters: number; count: number }>();
    const outflowBySubMap = new Map<
      string,
      { category: string; sub_category: string; amount_piasters: number; count: number }
    >();
    const dailyMap = new Map<
      string,
      { inflow_piasters: number; inflow_count: number; outflow_piasters: number; outflow_count: number }
    >();

    let running = openingBalance;
    const custodyJeIds = new Set<string>();
    const ledgerRows: CustodySettlementOutput['ledger_rows'] = [];

    for (const rawTx of periodTxs) {
      if (rawTx.journal_entry_id) {
        custodyJeIds.add(rawTx.journal_entry_id);
      }
      const formatted = formatCustodyTxRow(ctx.db, rawTx);
      const amt = Number(rawTx.amount_piasters);

      // Determine inflow vs outflow relative to this wallet
      let direction: 'in' | 'out';
      if (rawTx.tx_type === 'transfer') {
        direction = rawTx.wallet_id === walletRow.id ? 'in' : 'out';
      } else if (
        rawTx.tx_type === 'revenue_collection' ||
        rawTx.tx_type === 'owner_financing_in' ||
        rawTx.tx_type === 'advance_recovery'
      ) {
        direction = 'in';
      } else {
        direction = 'out';
      }

      const signed = direction === 'in' ? amt : -amt;
      running += signed;

      const dayEntry = dailyMap.get(rawTx.operational_date) ?? {
        inflow_piasters: 0,
        inflow_count: 0,
        outflow_piasters: 0,
        outflow_count: 0,
      };

      if (direction === 'in') {
        totalInflow += amt;
        inflowCount += 1;
        dayEntry.inflow_piasters += amt;
        dayEntry.inflow_count += 1;
        const srcLabel =
          rawTx.tx_type === 'transfer'
            ? formatted.counterparty_wallet_name ?? 'تحويل وارد'
            : rawTx.tx_type === 'revenue_collection'
              ? formatted.revenue_source_name ?? 'إيراد'
              : rawTx.tx_type === 'owner_financing_in'
                ? 'تمويل المالك'
                : rawTx.employee_name ?? 'تحصيل سلفة';
        const prev = inflowBySourceMap.get(srcLabel) ?? { amount_piasters: 0, count: 0 };
        prev.amount_piasters += amt;
        prev.count += 1;
        inflowBySourceMap.set(srcLabel, prev);
      } else {
        totalOutflow += amt;
        outflowCount += 1;
        dayEntry.outflow_piasters += amt;
        dayEntry.outflow_count += 1;
        const cat = formatted.category_label ?? 'أخرى';
        const sub = formatted.sub_category_label ?? formatted.tx_type;
        const prevCat = outflowByCatMap.get(cat) ?? { amount_piasters: 0, count: 0 };
        prevCat.amount_piasters += amt;
        prevCat.count += 1;
        outflowByCatMap.set(cat, prevCat);

        const subKey = `${cat}::${sub}`;
        const prevSub = outflowBySubMap.get(subKey) ?? {
          category: cat,
          sub_category: sub,
          amount_piasters: 0,
          count: 0,
        };
        prevSub.amount_piasters += amt;
        prevSub.count += 1;
        outflowBySubMap.set(subKey, prevSub);
      }

      dailyMap.set(rawTx.operational_date, dayEntry);
      ledgerRows.push({
        ...formatted,
        direction,
        signed_amount_piasters: signed,
        running_balance_piasters: running,
      });
    }

    // 4. Direct GL movements on this wallet account inside [from_date, to_date] that originated outside custody_transactions
    // (e.g. opening balances on from_date, backoffice_expenses, or payment_entries directly from NexBooks)
    const periodGlRows = ctx.db
      .prepare(
        `SELECT je.id AS journal_entry_id, jl.debit_piasters, jl.credit_piasters
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE jl.account_id = ?
           AND je.entry_date >= ?
           AND je.entry_date <= ?`,
      )
      .all(walletRow.account_id, input.from_date, input.to_date) as Array<{
      journal_entry_id: string;
      debit_piasters: number;
      credit_piasters: number;
    }>;

    let directGlAdjustments = 0;
    for (const glr of periodGlRows) {
      if (!custodyJeIds.has(glr.journal_entry_id)) {
        // Also ignore if it is the reversal entry of a cancelled custody tx that was cancelled within [from_date, to_date]
        const cancelledCustodyMatch = ctx.db
          .prepare(
            `SELECT 1 FROM custody_transactions
             WHERE docstatus = 2
               AND (journal_entry_id = ? OR reversal_journal_entry_id = ?)
               AND operational_date >= ? AND operational_date <= ?
             LIMIT 1`,
          )
          .get(glr.journal_entry_id, glr.journal_entry_id, input.from_date, input.to_date);
        if (!cancelledCustodyMatch) {
          directGlAdjustments += Number(glr.debit_piasters) - Number(glr.credit_piasters);
        }
      }
    }

    const closingBalance = openingBalance + totalInflow - totalOutflow + directGlAdjustments;
    const variance = closingBalance - glAsOf;

    const tbRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_piasters), 0) - COALESCE(SUM(jl.credit_piasters), 0) AS diff
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE je.branch_id = ?`,
      )
      .get(walletRow.branch_id) as { diff: number } | undefined;

    return {
      wallet: formatWalletRow(ctx.db, walletRow),
      from_date: input.from_date,
      to_date: input.to_date,
      opening_balance_piasters: openingBalance,
      total_inflow_piasters: totalInflow,
      total_outflow_piasters: totalOutflow,
      direct_gl_adjustments_piasters: directGlAdjustments,
      closing_balance_piasters: closingBalance,
      gl_account_balance_piasters: glAsOf,
      variance_piasters: variance,
      system_trial_balance_variance_piasters: Number(tbRow?.diff ?? 0),
      inflow_count: inflowCount,
      outflow_count: outflowCount,
      inflow_by_source: Array.from(inflowBySourceMap.entries())
        .map(([label, v]) => ({ label, ...v }))
        .sort((a, b) => b.amount_piasters - a.amount_piasters),
      outflow_by_category: Array.from(outflowByCatMap.entries())
        .map(([category, v]) => ({ category, ...v }))
        .sort((a, b) => b.amount_piasters - a.amount_piasters),
      outflow_by_subcategory: Array.from(outflowBySubMap.values()).sort(
        (a, b) => b.amount_piasters - a.amount_piasters,
      ),
      daily_summary: Array.from(dailyMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, d]) => ({
          date,
          ...d,
          net_piasters: d.inflow_piasters - d.outflow_piasters,
        })),
      ledger_rows: ledgerRows,
    };
  },
});

// ============================================================
// 11. custody.summary.read (Liquidity & Adaptive Dashboard KPIs)
// ============================================================
export interface CustodySummaryOutput {
  branch_id: string;
  from_date: string;
  to_date: string;
  total_liquidity_piasters: number;
  safes_liquidity_piasters: number;
  custodies_net_piasters: number;
  month_revenue_piasters: number;
  month_opex_piasters: number;
  month_net_operating_profit_piasters: number;
  supplier_payable_piasters: number;
  owner_financing_balance_piasters: number;
  employee_advances_balance_piasters: number;
  fixed_assets_total_piasters: number;
  trial_balance_variance_piasters: number;
  wallets: CustodyWalletOutput[];
  revenue_by_source: Array<{ source_name: string; amount_piasters: number }>;
  operational_day_cutoff_time: string;
}

export const custodySummaryReadAction = defineAction<
  { branch_id: string; from_date: string; to_date: string },
  CustodySummaryOutput
>({
  name: 'custody.summary.read',
  module: 'custody',
  permissionCode: 'accounting.reports.read',
  description: 'Read live liquidity, custody balances, monthly operating P&L, AP, owner financing, and fixed assets KPIs',
  supportsIdempotency: false,
  supportsDryRun: false,
  isWrite: false,
  entityType: 'branch',
  validate(raw) {
    const obj = asRecord(raw, 'custody.summary.read');
    const today = todayIsoDate();
    const fromRaw = optionalString(obj, 'from_date') ?? `${today.slice(0, 7)}-01`;
    const toRaw = optionalString(obj, 'to_date') ?? today;
    return {
      branch_id: requireString(obj, 'branch_id', 'custody.summary.read'),
      from_date: assertIsoDate(fromRaw, 'from_date'),
      to_date: assertIsoDate(toRaw, 'to_date'),
    };
  },
  getEntityId(input) {
    return input.branch_id;
  },
  handler(ctx, input) {
    ensureV27Schema(ctx.db);
    assertBranchExists(ctx.db, input.branch_id);

    const walletRows = ctx.db
      .prepare('SELECT * FROM custody_wallets WHERE branch_id = ? AND is_active = 1 ORDER BY wallet_kind ASC, code ASC')
      .all(input.branch_id) as unknown as CustodyWalletDbRow[];
    const wallets = walletRows.map((w) => formatWalletRow(ctx.db, w));

    let safesLiquidity = 0;
    let custodiesNet = 0;
    for (const w of wallets) {
      if (w.wallet_kind === 'personal_custody') {
        custodiesNet += w.balance_piasters;
      } else {
        safesLiquidity += w.balance_piasters;
      }
    }

    const pnlRow = ctx.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN a.account_type = 'revenue' THEN jl.credit_piasters - jl.debit_piasters ELSE 0 END), 0) AS rev,
           COALESCE(SUM(CASE WHEN a.account_type = 'expense' THEN jl.debit_piasters - jl.credit_piasters ELSE 0 END), 0) AS exp
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.branch_id = ?
           AND je.entry_date >= ?
           AND je.entry_date <= ?
           AND COALESCE(je.reference_type, '') NOT IN (
             'period_close',
             'period_closing_voucher',
             'period_close_reversal',
             'period_closing_voucher_reversal'
           )`,
      )
      .get(input.branch_id, input.from_date, input.to_date) as
      | { rev: number; exp: number }
      | undefined;

    const monthRevenue = Number(pnlRow?.rev ?? 0);
    const monthOpex = Number(pnlRow?.exp ?? 0);

    const apRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.credit_piasters - jl.debit_piasters), 0) AS bal
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.branch_id = ? AND a.system_role = 'supplier_payable'`,
      )
      .get(input.branch_id) as { bal: number } | undefined;

    const ownerFinRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.credit_piasters - jl.debit_piasters), 0) AS bal
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.branch_id = ? AND a.system_role = 'owner_financing_payable'`,
      )
      .get(input.branch_id) as { bal: number } | undefined;

    const empAdvRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_piasters - jl.credit_piasters), 0) AS bal
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.branch_id = ? AND a.system_role = 'employee_advances'`,
      )
      .get(input.branch_id) as { bal: number } | undefined;

    const faRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(acquisition_cost_piasters), 0) AS total
         FROM fixed_assets
         WHERE branch_id = ? AND status = 'active'`,
      )
      .get(input.branch_id) as { total: number } | undefined;

    const tbRow = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_piasters), 0) - COALESCE(SUM(jl.credit_piasters), 0) AS diff
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE je.branch_id = ?`,
      )
      .get(input.branch_id) as { diff: number } | undefined;

    const revBySource = ctx.db
      .prepare(
        `SELECT crs.name AS source_name, COALESCE(SUM(ct.amount_piasters), 0) AS amount_piasters
         FROM custody_transactions ct
         JOIN custody_revenue_sources crs ON crs.id = ct.revenue_source_id
         WHERE ct.branch_id = ?
           AND ct.tx_type = 'revenue_collection'
           AND ct.docstatus = 1
           AND ct.operational_date >= ?
           AND ct.operational_date <= ?
         GROUP BY crs.id, crs.name
         ORDER BY amount_piasters DESC`,
      )
      .all(input.branch_id, input.from_date, input.to_date) as unknown as Array<{
      source_name: string;
      amount_piasters: number;
    }>;

    const branchRow = ctx.db
      .prepare('SELECT operational_day_cutoff_time FROM branches WHERE id = ?')
      .get(input.branch_id) as { operational_day_cutoff_time: string } | undefined;

    return {
      branch_id: input.branch_id,
      from_date: input.from_date,
      to_date: input.to_date,
      total_liquidity_piasters: safesLiquidity + custodiesNet,
      safes_liquidity_piasters: safesLiquidity,
      custodies_net_piasters: custodiesNet,
      month_revenue_piasters: monthRevenue,
      month_opex_piasters: monthOpex,
      month_net_operating_profit_piasters: monthRevenue - monthOpex,
      supplier_payable_piasters: Number(apRow?.bal ?? 0),
      owner_financing_balance_piasters: Number(ownerFinRow?.bal ?? 0),
      employee_advances_balance_piasters: Number(empAdvRow?.bal ?? 0),
      fixed_assets_total_piasters: Number(faRow?.total ?? 0),
      trial_balance_variance_piasters: Number(tbRow?.diff ?? 0),
      wallets,
      revenue_by_source: revBySource.map((r) => ({
        source_name: r.source_name,
        amount_piasters: Number(r.amount_piasters),
      })),
      operational_day_cutoff_time: branchRow?.operational_day_cutoff_time ?? '00:00',
    };
  },
});

export const nexcustodyPluginActions = [
  custodyWalletCreateAction,
  custodyWalletUpdateAction,
  custodyWalletListAction,
  custodyRevenueSourceCreateAction,
  custodyRevenueSourceUpdateAction,
  custodyRevenueSourceListAction,
  custodyTransferRecordAction,
  custodySpendRecordAction,
  custodyAdvanceRecoverAction,
  custodyRevenueRecordAction,
  custodyOwnerFinancingRecordAction,
  custodyTransactionListAction,
  custodyTransactionCancelAction,
  custodyReportSettlementAction,
  custodySummaryReadAction,
] as const;
