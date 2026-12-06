import { postBalancedJournalEntry, verifyAccountingChartIntegrity } from '@nexcore/accounting';
import { defineAction, readBranchShiftControls } from '@nexcore/core';
import {
  asRecord,
  newId,
  optionalInt,
  optionalString,
  parseArrayInput,
  requireInt,
  requireManagerOrOwner,
  requireString,
  todayIsoDate,
  verifyUserPin,
} from '../helpers.js';
import { checkCloseBlindGuards, computeShiftExpectedTotals } from '../shift-math.js';

interface ShiftRow {
  id: string;
  branch_id: string;
  device_id: string;
  cashier_user_id: string;
  handover_group_id: string | null;
  tax_policy_id: string;
  status: 'open' | 'pending_manager_approval' | 'closed';
  opening_float_piasters: number;
  counted_cash_piasters: number | null;
  counted_card_piasters: number | null;
  counted_wallet_piasters: number | null;
  counted_instapay_piasters: number | null;
  expected_cash_piasters: number | null;
  expected_card_piasters: number | null;
  expected_wallet_piasters: number | null;
  expected_instapay_piasters: number | null;
  variance_cash_piasters: number | null;
  variance_card_piasters: number | null;
  variance_wallet_piasters: number | null;
  variance_instapay_piasters: number | null;
}

function getShiftOrThrow(db: Parameters<typeof computeShiftExpectedTotals>[0], shiftId: string): ShiftRow {
  const row = db
    .prepare(
      `SELECT id, branch_id, device_id, cashier_user_id, handover_group_id, tax_policy_id,
              status, opening_float_piasters, counted_cash_piasters, counted_card_piasters,
              counted_wallet_piasters, counted_instapay_piasters, expected_cash_piasters,
              expected_card_piasters, expected_wallet_piasters, expected_instapay_piasters,
              variance_cash_piasters, variance_card_piasters, variance_wallet_piasters,
              variance_instapay_piasters
       FROM shifts
       WHERE id = ?`,
    )
    .get(shiftId) as ShiftRow | undefined;

  if (!row) {
    throw new Error(`SHIFT_NOT_FOUND: '${shiftId}'`);
  }
  return row;
}

function postDiscrepancyVarianceJournal(
  db: Parameters<typeof computeShiftExpectedTotals>[0],
  params: {
    branchId: string;
    shiftId: string;
    varianceCash: number;
    varianceCard: number;
    varianceWallet: number;
    varianceInstapay: number;
    resolution: 'auto_within_tolerance' | 'write_off_to_shop' | 'write_on_to_shop' | 'charge_to_cashier';
    cashierUserId: string;
    idempotencyKey: string;
    createdBy: string;
  },
): string | null {
  const lines: Array<{
    system_role: string;
    subledger_entity_type?: 'employee' | null;
    subledger_entity_id?: string | null;
    debit_piasters: number;
    credit_piasters: number;
    memo: string;
  }> = [];

  const applyChannel = (
    variance: number,
    assetRole: string,
    shortageExpenseRole: string,
  ): void => {
    if (variance === 0) return;
    if (variance < 0) {
      // Shortage: expected > counted -> CR asset, DR shortage/employee receivable
      const absVar = Math.abs(variance);
      if (params.resolution === 'charge_to_cashier') {
        lines.push({
          system_role: 'employee_shortage_receivable',
          subledger_entity_type: 'employee',
          subledger_entity_id: params.cashierUserId,
          debit_piasters: absVar,
          credit_piasters: 0,
          memo: `Cashier shortage receivable (${assetRole})`,
        });
      } else {
        lines.push({
          system_role: shortageExpenseRole,
          debit_piasters: absVar,
          credit_piasters: 0,
          memo: `Shift shortage (${assetRole})`,
        });
      }
      lines.push({
        system_role: assetRole,
        debit_piasters: 0,
        credit_piasters: absVar,
        memo: `Shift close asset adjustment (${assetRole})`,
      });
    } else {
      // Overage: counted > expected -> DR asset, CR shift_over_short or variance_*
      const overageRole =
        params.resolution === 'write_on_to_shop' ? 'shift_over_short' : shortageExpenseRole;
      lines.push({
        system_role: assetRole,
        debit_piasters: variance,
        credit_piasters: 0,
        memo: `Shift overage (${assetRole})`,
      });
      lines.push({
        system_role: overageRole,
        debit_piasters: 0,
        credit_piasters: variance,
        memo: `Shift close overage (${assetRole})`,
      });
    }
  };

  applyChannel(params.varianceCash, 'cash_drawer', 'variance_cash');
  applyChannel(params.varianceCard, 'bank_card_pos', 'variance_electronic');
  applyChannel(params.varianceWallet, 'mobile_wallet', 'variance_electronic');
  applyChannel(params.varianceInstapay, 'instapay', 'variance_electronic');

  if (lines.length === 0) {
    return null;
  }

  const je = postBalancedJournalEntry(db, {
    branchId: params.branchId,
    entryDate: todayIsoDate(),
    description: `Shift discrepancy (${params.resolution}) for ${params.shiftId}`,
    referenceType: 'shift_discrepancy',
    referenceId: params.shiftId,
    idempotencyKey: params.idempotencyKey,
    createdBy: params.createdBy,
    lines,
  });

  return je.journal_entry_id;
}

function recordCountedDenominationsIfJson(
  db: Parameters<typeof computeShiftExpectedTotals>[0],
  shiftId: string,
  denominationsJson: string | null,
  createdAt: string,
  countedCashPiasters?: number,
  strict = false,
): void {
  if (!denominationsJson) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(denominationsJson);
  } catch {
    throw new Error('INVALID_DENOMINATIONS_JSON: counted_denominations_json must be valid JSON');
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      'INVALID_DENOMINATIONS_JSON: counted_denominations_json must be a JSON array of { denomination_piasters, count }',
    );
  }
  const stmt = db.prepare(
    `INSERT INTO cash_drawer_denominations (
      id, shift_id, denomination_piasters, count, movement, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const entries: unknown[] = parsed;
  let totalSum = 0;
  for (let idx = 0; idx < entries.length; idx += 1) {
    const item = entries[idx];
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      if (strict) {
        throw new Error(`INVALID_DENOMINATIONS_JSON: entry [${idx}] must be an object`);
      }
      continue;
    }
    const rec = item as Record<string, unknown>;
    const denom = rec['denomination_piasters'];
    const count = rec['count'];
    const movement = rec['movement'] === 'in' ? 'in' : 'out';
    if (
      typeof denom === 'number' &&
      Number.isInteger(denom) &&
      denom > 0 &&
      typeof count === 'number' &&
      Number.isInteger(count) &&
      count >= 0
    ) {
      totalSum += denom * count;
      stmt.run(newId('denom'), shiftId, denom, count, movement, createdAt);
    } else if (strict) {
      throw new Error(
        `INVALID_DENOMINATIONS_JSON: entry [${idx}] requires integer denomination_piasters > 0 and count >= 0`,
      );
    }
  }
  if (strict && countedCashPiasters !== undefined && totalSum !== countedCashPiasters) {
    throw new Error(
      `DENOMINATIONS_SUM_MISMATCH: counted_denominations_json sum (${totalSum}) !== counted_cash_piasters (${countedCashPiasters})`,
    );
  }
}

function performBlindCloseEvaluation(
  db: Parameters<typeof computeShiftExpectedTotals>[0],
  params: {
    shift: ShiftRow;
    countedCash: number;
    countedDenominationsJson: string | null;
    countedCardInput?: number;
    countedWalletInput?: number;
    countedInstapayInput?: number;
    strictDenominations?: boolean;
    allowElectronicExpectedFallback?: boolean;
    actorId: string;
    idempotencyKey: string;
  },
): {
  status: 'closed' | 'pending_manager_approval';
  expectedCash: number;
  expectedCard: number;
  expectedWallet: number;
  expectedInstapay: number;
  varianceCash: number;
  varianceCard: number;
  varianceWallet: number;
  varianceInstapay: number;
  zReportMatched: number;
  zReportMismatch: number;
  journalEntryId: string | null;
  discrepancyResolution: 'auto_within_tolerance' | null;
} {
  const expected = computeShiftExpectedTotals(db, params.shift.id);

  const zReport = db
    .prepare(
      `SELECT total_card_piasters, total_wallet_piasters, total_instapay_piasters
       FROM device_z_reports
       WHERE device_id = ? AND shift_id = ?`,
    )
    .get(params.shift.device_id, params.shift.id) as
    | {
        total_card_piasters: number;
        total_wallet_piasters: number;
        total_instapay_piasters: number;
      }
    | undefined;

  const allowFallback = params.allowElectronicExpectedFallback !== false;
  const countedCard =
    params.countedCardInput ??
    zReport?.total_card_piasters ??
    (allowFallback ? expected.expected_card_piasters : 0);
  const countedWallet =
    params.countedWalletInput ??
    zReport?.total_wallet_piasters ??
    (allowFallback ? expected.expected_wallet_piasters : 0);
  const countedInstapay =
    params.countedInstapayInput ??
    zReport?.total_instapay_piasters ??
    (allowFallback ? expected.expected_instapay_piasters : 0);

  const varianceCash = params.countedCash - expected.expected_cash_piasters;
  const varianceCard = countedCard - expected.expected_card_piasters;
  const varianceWallet = countedWallet - expected.expected_wallet_piasters;
  const varianceInstapay = countedInstapay - expected.expected_instapay_piasters;

  const zReportMismatch = zReport
    ? Math.abs(zReport.total_card_piasters - expected.expected_card_piasters) +
      Math.abs(zReport.total_wallet_piasters - expected.expected_wallet_piasters) +
      Math.abs(zReport.total_instapay_piasters - expected.expected_instapay_piasters)
    : 0;
  const zReportMatched = zReport ? (zReportMismatch === 0 ? 1 : 0) : 1;

  const withinCashTol = Math.abs(varianceCash) <= expected.cash_tolerance_piasters;
  const withinElecTol =
    Math.abs(varianceCard) <= expected.electronic_tolerance_piasters &&
    Math.abs(varianceWallet) <= expected.electronic_tolerance_piasters &&
    Math.abs(varianceInstapay) <= expected.electronic_tolerance_piasters;
  const withinTolerance = withinCashTol && withinElecTol;

  const nowIso = new Date().toISOString();
  recordCountedDenominationsIfJson(
    db,
    params.shift.id,
    params.countedDenominationsJson,
    nowIso,
    params.countedCash,
    params.strictDenominations === true,
  );

  if (withinTolerance) {
    const jeId = postDiscrepancyVarianceJournal(db, {
      branchId: params.shift.branch_id,
      shiftId: params.shift.id,
      varianceCash,
      varianceCard,
      varianceWallet,
      varianceInstapay,
      resolution: 'auto_within_tolerance',
      cashierUserId: params.shift.cashier_user_id,
      idempotencyKey: params.idempotencyKey,
      createdBy: params.actorId,
    });

    db.prepare(
      `UPDATE shifts
       SET status = 'closed',
           closed_at = ?,
           counted_denominations_json = ?,
           counted_cash_piasters = ?,
           counted_card_piasters = ?,
           counted_wallet_piasters = ?,
           counted_instapay_piasters = ?,
           expected_cash_piasters = ?,
           expected_card_piasters = ?,
           expected_wallet_piasters = ?,
           expected_instapay_piasters = ?,
           variance_cash_piasters = ?,
           variance_card_piasters = ?,
           variance_wallet_piasters = ?,
           variance_instapay_piasters = ?,
           z_report_matched = ?,
           z_report_mismatch_piasters = ?,
           variance_pending_approval = 0,
           discrepancy_resolution = 'auto_within_tolerance',
           closed_by_user_id = ?
       WHERE id = ?`,
    ).run(
      nowIso,
      params.countedDenominationsJson,
      params.countedCash,
      countedCard,
      countedWallet,
      countedInstapay,
      expected.expected_cash_piasters,
      expected.expected_card_piasters,
      expected.expected_wallet_piasters,
      expected.expected_instapay_piasters,
      varianceCash,
      varianceCard,
      varianceWallet,
      varianceInstapay,
      zReportMatched,
      zReportMismatch,
      params.actorId,
      params.shift.id,
    );

    db.prepare(
      `INSERT INTO shift_events (
        id, shift_id, event_type, amount_piasters, notes, created_by, created_at
      ) VALUES (?, ?, 'close', ?, ?, ?, ?)`,
    ).run(
      newId('sev'),
      params.shift.id,
      params.countedCash,
      'Blind close completed within tolerance',
      params.actorId,
      nowIso,
    );

    return {
      status: 'closed',
      expectedCash: expected.expected_cash_piasters,
      expectedCard: expected.expected_card_piasters,
      expectedWallet: expected.expected_wallet_piasters,
      expectedInstapay: expected.expected_instapay_piasters,
      varianceCash,
      varianceCard,
      varianceWallet,
      varianceInstapay,
      zReportMatched,
      zReportMismatch,
      journalEntryId: jeId,
      discrepancyResolution: 'auto_within_tolerance',
    };
  }

  db.prepare(
    `UPDATE shifts
     SET status = 'pending_manager_approval',
         counted_denominations_json = ?,
         counted_cash_piasters = ?,
         counted_card_piasters = ?,
         counted_wallet_piasters = ?,
         counted_instapay_piasters = ?,
         expected_cash_piasters = ?,
         expected_card_piasters = ?,
         expected_wallet_piasters = ?,
         expected_instapay_piasters = ?,
         variance_cash_piasters = ?,
         variance_card_piasters = ?,
         variance_wallet_piasters = ?,
         variance_instapay_piasters = ?,
         z_report_matched = ?,
         z_report_mismatch_piasters = ?,
         variance_pending_approval = 1,
         approval_requested_at = ?
     WHERE id = ?`,
  ).run(
    params.countedDenominationsJson,
    params.countedCash,
    countedCard,
    countedWallet,
    countedInstapay,
    expected.expected_cash_piasters,
    expected.expected_card_piasters,
    expected.expected_wallet_piasters,
    expected.expected_instapay_piasters,
    varianceCash,
    varianceCard,
    varianceWallet,
    varianceInstapay,
    zReportMatched,
    zReportMismatch,
    nowIso,
    params.shift.id,
  );

  return {
    status: 'pending_manager_approval',
    expectedCash: expected.expected_cash_piasters,
    expectedCard: expected.expected_card_piasters,
    expectedWallet: expected.expected_wallet_piasters,
    expectedInstapay: expected.expected_instapay_piasters,
    varianceCash,
    varianceCard,
    varianceWallet,
    varianceInstapay,
    zReportMatched,
    zReportMismatch,
    journalEntryId: null,
    discrepancyResolution: null,
  };
}

// ============================================================
// #42 pos.shift.open
// ============================================================
export interface ShiftOpenInput {
  branch_id: string;
  device_id: string;
  cashier_user_id: string;
  tax_policy_id: string;
  opening_float_piasters: number;
}

export interface ShiftOpenOutput {
  shift_id: string;
  branch_id: string;
  device_id: string;
  cashier_user_id: string;
  tax_policy_id: string;
  opening_float_piasters: number;
  status: 'open';
  opened_at: string;
}

export const posShiftOpenAction = defineAction<ShiftOpenInput, ShiftOpenOutput>({
  name: 'pos.shift.open',
  module: 'pos',
  permissionCode: 'pos.shift.open',
  description: 'Open a POS cashier shift after verifying 35-account boot guard integrity',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'shift',
  validate(raw) {
    const obj = asRecord(raw, 'pos.shift.open');
    const openingFloat = requireInt(obj, 'opening_float_piasters', 'pos.shift.open');
    if (openingFloat < 0) {
      throw new Error('pos.shift.open.opening_float_piasters must be >= 0');
    }
    return {
      branch_id: requireString(obj, 'branch_id', 'pos.shift.open'),
      device_id: requireString(obj, 'device_id', 'pos.shift.open'),
      cashier_user_id: requireString(obj, 'cashier_user_id', 'pos.shift.open'),
      tax_policy_id: requireString(obj, 'tax_policy_id', 'pos.shift.open'),
      opening_float_piasters: openingFloat,
    };
  },
  getEntityId(_input, output) {
    return output.shift_id;
  },
  handler(ctx, input) {
    verifyAccountingChartIntegrity(ctx.db);

    const existingOpen = ctx.db
      .prepare(
        `SELECT id FROM shifts
         WHERE device_id = ? AND status IN ('open', 'pending_manager_approval')
         LIMIT 1`,
      )
      .get(input.device_id) as { id: string } | undefined;
    if (existingOpen) {
      throw new Error(
        `DEVICE_SHIFT_ALREADY_OPEN: device '${input.device_id}' already has active shift '${existingOpen.id}'`,
      );
    }

    const existingCashierShift = ctx.db
      .prepare(
        `SELECT id, device_id FROM shifts
         WHERE cashier_user_id = ? AND status IN ('open', 'pending_manager_approval')
         LIMIT 1`,
      )
      .get(input.cashier_user_id) as { id: string; device_id: string } | undefined;
    if (existingCashierShift) {
      throw new Error(
        `CASHIER_ALREADY_HAS_OPEN_SHIFT: cashier '${input.cashier_user_id}' already has active shift '${existingCashierShift.id}' on device '${existingCashierShift.device_id}'`,
      );
    }

    const policyRow = ctx.db
      .prepare('SELECT id, branch_id FROM branch_tax_policies WHERE id = ?')
      .get(input.tax_policy_id) as { id: string; branch_id: string } | undefined;
    if (!policyRow || policyRow.branch_id !== input.branch_id) {
      throw new Error(`TAX_POLICY_NOT_FOUND_FOR_BRANCH: '${input.tax_policy_id}'`);
    }

    const cashierRow = ctx.db
      .prepare('SELECT id, is_active FROM users WHERE id = ?')
      .get(input.cashier_user_id) as { id: string; is_active: number } | undefined;
    if (!cashierRow || cashierRow.is_active !== 1) {
      throw new Error(`USER_NOT_FOUND_OR_INACTIVE: '${input.cashier_user_id}'`);
    }

    const shiftId = newId('shift');
    const openedAt = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO shifts (
          id, branch_id, device_id, cashier_user_id, tax_policy_id,
          status, opened_at, opening_float_piasters
        ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
      )
      .run(
        shiftId,
        input.branch_id,
        input.device_id,
        input.cashier_user_id,
        input.tax_policy_id,
        openedAt,
        input.opening_float_piasters,
      );

    ctx.db
      .prepare(
        `INSERT INTO shift_events (
          id, shift_id, event_type, amount_piasters, created_by, created_at
        ) VALUES (?, ?, 'open', ?, ?, ?)`,
      )
      .run(
        newId('sev'),
        shiftId,
        input.opening_float_piasters,
        ctx.actorId ?? input.cashier_user_id,
        openedAt,
      );

    return {
      shift_id: shiftId,
      branch_id: input.branch_id,
      device_id: input.device_id,
      cashier_user_id: input.cashier_user_id,
      tax_policy_id: input.tax_policy_id,
      opening_float_piasters: input.opening_float_piasters,
      status: 'open',
      opened_at: openedAt,
    };
  },
});

// ============================================================
// #43 pos.shift.handover
// ============================================================
export interface ShiftHandoverInput {
  shift_id: string;
  counted_cash_piasters: number;
  outgoing_pin: string;
  incoming_user_id: string;
  incoming_pin: string;
  counted_denominations_json?: string;
}

export interface ShiftHandoverOutput {
  outgoing_shift_id: string;
  outgoing_status: 'closed' | 'pending_manager_approval';
  incoming_shift_id: string;
  handover_group_id: string;
  opening_float_piasters: number;
  transferred_custody_count: number;
}

export const posShiftHandoverAction = defineAction<ShiftHandoverInput, ShiftHandoverOutput>({
  name: 'pos.shift.handover',
  module: 'pos',
  permissionCode: 'pos.shift.handover',
  description:
    'Dual-PIN blind shift handover that closes outgoing shift, opens incoming shift, and carries in-transit COD custody forward',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'shift',
  validate(raw) {
    const obj = asRecord(raw, 'pos.shift.handover');
    const countedCash = requireInt(obj, 'counted_cash_piasters', 'pos.shift.handover');
    if (countedCash < 0) {
      throw new Error('pos.shift.handover.counted_cash_piasters must be >= 0');
    }
    return {
      shift_id: requireString(obj, 'shift_id', 'pos.shift.handover'),
      counted_cash_piasters: countedCash,
      outgoing_pin: requireString(obj, 'outgoing_pin', 'pos.shift.handover'),
      incoming_user_id: requireString(obj, 'incoming_user_id', 'pos.shift.handover'),
      incoming_pin: requireString(obj, 'incoming_pin', 'pos.shift.handover'),
      counted_denominations_json: optionalString(obj, 'counted_denominations_json'),
    };
  },
  getEntityId(_input, output) {
    return output.outgoing_shift_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.shift_closed',
      aggregateType: 'shift',
      aggregateId: output.outgoing_shift_id,
      shiftId: output.outgoing_shift_id,
      payload: {
        shift_id: output.outgoing_shift_id,
        status: output.outgoing_status,
        incoming_shift_id: output.incoming_shift_id,
        handover_group_id: output.handover_group_id,
      },
    };
  },
  handler(ctx, input) {
    const shift = getShiftOrThrow(ctx.db, input.shift_id);
    if (shift.status !== 'open') {
      throw new Error(`SHIFT_NOT_OPEN: '${shift.id}' has status '${shift.status}'`);
    }

    verifyUserPin(ctx.db, shift.cashier_user_id, input.outgoing_pin);
    verifyUserPin(ctx.db, input.incoming_user_id, input.incoming_pin);

    checkCloseBlindGuards(ctx.db, shift.id);

    const handoverGroupId = shift.handover_group_id ?? newId('hg');
    const actorId = ctx.actorId ?? shift.cashier_user_id;

    const closeEval = performBlindCloseEvaluation(ctx.db, {
      shift,
      countedCash: input.counted_cash_piasters,
      countedDenominationsJson: input.counted_denominations_json ?? null,
      actorId,
      idempotencyKey: ctx.dryRun ? `dry_ho_${ctx.idempotencyKey}` : `ho_${ctx.idempotencyKey}`,
    });

    ctx.db
      .prepare('UPDATE shifts SET handover_group_id = ? WHERE id = ?')
      .run(handoverGroupId, shift.id);

    const incomingShiftId = newId('shift');
    const nowIso = new Date().toISOString();

    ctx.db
      .prepare(
        `INSERT INTO shifts (
          id, branch_id, device_id, cashier_user_id, handover_group_id,
          tax_policy_id, status, opened_at, opening_float_piasters
        ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      )
      .run(
        incomingShiftId,
        shift.branch_id,
        shift.device_id,
        input.incoming_user_id,
        handoverGroupId,
        shift.tax_policy_id,
        nowIso,
        input.counted_cash_piasters,
      );

    ctx.db
      .prepare(
        `INSERT INTO shift_events (
          id, shift_id, event_type, amount_piasters, to_user_id, notes, created_by, created_at
        ) VALUES (?, ?, 'handover', ?, ?, ?, ?, ?)`,
      )
      .run(
        newId('sev'),
        shift.id,
        input.counted_cash_piasters,
        input.incoming_user_id,
        `Handed over to shift ${incomingShiftId}`,
        actorId,
        nowIso,
      );

    const custodyTransfer = ctx.db
      .prepare(
        `UPDATE driver_custody
         SET handover_shift_id = ?
         WHERE shift_id = ? AND handed_over_at IS NULL`,
      )
      .run(incomingShiftId, shift.id);

    return {
      outgoing_shift_id: shift.id,
      outgoing_status: closeEval.status,
      incoming_shift_id: incomingShiftId,
      handover_group_id: handoverGroupId,
      opening_float_piasters: input.counted_cash_piasters,
      transferred_custody_count: Number(custodyTransfer.changes),
    };
  },
});

// ============================================================
// #44 pos.shift.deposit
// ============================================================
export interface ShiftDepositInput {
  shift_id: string;
  to_account_role: 'main_safe' | 'bank_card_pos';
  amount_piasters: number;
  notes?: string;
}

export interface ShiftDepositOutput {
  deposit_id: string;
  shift_id: string;
  to_account_role: 'main_safe' | 'bank_card_pos';
  amount_piasters: number;
  journal_entry_id: string;
  drawer_balance_after_piasters: number;
  drawer_cash_alert_piasters: number;
  drawer_alert_triggered: boolean;
}

export const posShiftDepositAction = defineAction<ShiftDepositInput, ShiftDepositOutput>({
  name: 'pos.shift.deposit',
  module: 'pos',
  permissionCode: 'pos.shift.deposit',
  description: 'Deposit cash from drawer to main safe or bank POS settlement account',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'shift_deposit',
  validate(raw) {
    const obj = asRecord(raw, 'pos.shift.deposit');
    const role = requireString(obj, 'to_account_role', 'pos.shift.deposit');
    if (role !== 'main_safe' && role !== 'bank_card_pos') {
      throw new Error(`pos.shift.deposit.to_account_role must be main_safe or bank_card_pos`);
    }
    const amount = requireInt(obj, 'amount_piasters', 'pos.shift.deposit');
    if (amount <= 0) {
      throw new Error('pos.shift.deposit.amount_piasters must be > 0');
    }
    return {
      shift_id: requireString(obj, 'shift_id', 'pos.shift.deposit'),
      to_account_role: role,
      amount_piasters: amount,
      notes: optionalString(obj, 'notes'),
    };
  },
  getEntityId(_input, output) {
    return output.deposit_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.shift_deposit_created',
      aggregateType: 'shift_deposit',
      aggregateId: output.deposit_id,
      shiftId: output.shift_id,
      payload: {
        deposit_id: output.deposit_id,
        shift_id: output.shift_id,
        to_account_role: output.to_account_role,
        amount_piasters: output.amount_piasters,
      },
    };
  },
  handler(ctx, input) {
    const shift = getShiftOrThrow(ctx.db, input.shift_id);
    if (shift.status !== 'open') {
      throw new Error(`SHIFT_NOT_OPEN: '${shift.id}'`);
    }

    const expected = computeShiftExpectedTotals(ctx.db, shift.id);
    if (input.amount_piasters > expected.expected_cash_piasters) {
      throw new Error(
        `DEPOSIT_EXCEEDS_DRAWER_BALANCE: requested ${input.amount_piasters} exceeds expected drawer cash ${expected.expected_cash_piasters}`,
      );
    }
    const controls = readBranchShiftControls(ctx.db, shift.branch_id);
    const remainingCash = expected.expected_cash_piasters - input.amount_piasters;
    const alertTriggered = remainingCash >= controls.drawer_cash_alert_piasters;

    const depositId = newId('dep');
    const createdBy = ctx.actorId ?? shift.cashier_user_id;
    const je = postBalancedJournalEntry(ctx.db, {
      branchId: shift.branch_id,
      entryDate: todayIsoDate(),
      description: `Shift deposit from cash_drawer to ${input.to_account_role}`,
      referenceType: 'shift_deposit',
      referenceId: depositId,
      idempotencyKey: ctx.dryRun
        ? `dry_je_${ctx.idempotencyKey}`
        : `je_dep_${ctx.idempotencyKey}`,
      createdBy,
      lines: [
        {
          system_role: input.to_account_role,
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `Shift deposit in (${shift.id})`,
        },
        {
          system_role: 'cash_drawer',
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: `Shift deposit out (${shift.id})`,
        },
      ],
    });

    const nowIso = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO shift_deposits (
          id, shift_id, to_account_role, amount_piasters, status,
          journal_entry_id, accounting_status, idempotency_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, 'posted', ?, 'posted', ?, ?, ?)`,
      )
      .run(
        depositId,
        shift.id,
        input.to_account_role,
        input.amount_piasters,
        je.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        createdBy,
        nowIso,
      );

    ctx.db
      .prepare(
        `INSERT INTO shift_events (
          id, shift_id, event_type, amount_piasters, to_account_role, notes, created_by, created_at
        ) VALUES (?, ?, 'deposit', ?, ?, ?, ?, ?)`,
      )
      .run(
        newId('sev'),
        shift.id,
        input.amount_piasters,
        input.to_account_role,
        input.notes ?? null,
        createdBy,
        nowIso,
      );

    return {
      deposit_id: depositId,
      shift_id: shift.id,
      to_account_role: input.to_account_role,
      amount_piasters: input.amount_piasters,
      journal_entry_id: je.journal_entry_id,
      drawer_balance_after_piasters: remainingCash,
      drawer_cash_alert_piasters: controls.drawer_cash_alert_piasters,
      drawer_alert_triggered: alertTriggered,
    };
  },
});

// ============================================================
// #45 pos.shift.reverseDeposit
// ============================================================
export interface ShiftReverseDepositInput {
  deposit_id: string;
  reason: string;
  manager_user_id: string;
}

export interface ShiftReverseDepositOutput {
  deposit_id: string;
  shift_id: string;
  status: 'reversed';
  reversal_entry_id: string;
}

export const posShiftReverseDepositAction = defineAction<
  ShiftReverseDepositInput,
  ShiftReverseDepositOutput
>({
  name: 'pos.shift.reverseDeposit',
  module: 'pos',
  permissionCode: 'pos.shift.reverse_deposit',
  description: 'Reverse a posted shift deposit with manager approval and compensating journal entry',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'shift_deposit',
  validate(raw) {
    const obj = asRecord(raw, 'pos.shift.reverseDeposit');
    return {
      deposit_id: requireString(obj, 'deposit_id', 'pos.shift.reverseDeposit'),
      reason: requireString(obj, 'reason', 'pos.shift.reverseDeposit'),
      manager_user_id: requireString(obj, 'manager_user_id', 'pos.shift.reverseDeposit'),
    };
  },
  getEntityId(_input, output) {
    return output.deposit_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.shift_deposit_reversed',
      aggregateType: 'shift_deposit',
      aggregateId: output.deposit_id,
      shiftId: output.shift_id,
      payload: {
        deposit_id: output.deposit_id,
        shift_id: output.shift_id,
        reversal_entry_id: output.reversal_entry_id,
      },
    };
  },
  handler(ctx, input) {
    requireManagerOrOwner(ctx.db, input.manager_user_id, 'pos.shift.reverseDeposit');

    const deposit = ctx.db
      .prepare(
        `SELECT d.id, d.shift_id, d.to_account_role, d.amount_piasters, d.status, d.journal_entry_id,
                s.branch_id
         FROM shift_deposits d
         JOIN shifts s ON s.id = d.shift_id
         WHERE d.id = ?`,
      )
      .get(input.deposit_id) as
      | {
          id: string;
          shift_id: string;
          to_account_role: 'main_safe' | 'bank_card_pos';
          amount_piasters: number;
          status: 'posted' | 'reversed';
          journal_entry_id: string | null;
          branch_id: string;
        }
      | undefined;

    if (!deposit) {
      throw new Error(`DEPOSIT_NOT_FOUND: '${input.deposit_id}'`);
    }
    if (deposit.status === 'reversed') {
      throw new Error(`DEPOSIT_ALREADY_REVERSED: '${deposit.id}'`);
    }

    const je = postBalancedJournalEntry(ctx.db, {
      branchId: deposit.branch_id,
      entryDate: todayIsoDate(),
      description: `Reversal of deposit ${deposit.id}: ${input.reason}`,
      referenceType: 'shift_deposit_reversal',
      referenceId: deposit.id,
      reversalOfEntryId: deposit.journal_entry_id,
      idempotencyKey: ctx.dryRun
        ? `dry_je_${ctx.idempotencyKey}`
        : `je_revdep_${ctx.idempotencyKey}`,
      createdBy: input.manager_user_id,
      lines: [
        {
          system_role: 'cash_drawer',
          debit_piasters: deposit.amount_piasters,
          credit_piasters: 0,
          memo: `Deposit reversal to drawer (${deposit.id})`,
        },
        {
          system_role: deposit.to_account_role,
          debit_piasters: 0,
          credit_piasters: deposit.amount_piasters,
          memo: `Deposit reversal out (${deposit.to_account_role})`,
        },
      ],
    });

    ctx.db
      .prepare(
        `UPDATE shift_deposits
         SET status = 'reversed', reversal_entry_id = ?
         WHERE id = ?`,
      )
      .run(je.journal_entry_id, deposit.id);

    return {
      deposit_id: deposit.id,
      shift_id: deposit.shift_id,
      status: 'reversed',
      reversal_entry_id: je.journal_entry_id,
    };
  },
});

// ============================================================
// #46 pos.shift.tipPayout
// ============================================================
export interface ShiftTipPayoutInput {
  shift_id: string;
  paid_from_account_role: 'cash_drawer' | 'main_safe';
  payment_method: 'cash' | 'card' | 'wallet' | 'instapay';
  amount_piasters: number;
  approved_by_user_id: string;
  recipient_notes?: string;
}

export interface ShiftTipPayoutOutput {
  tip_payout_id: string;
  shift_id: string;
  paid_from_account_role: 'cash_drawer' | 'main_safe';
  amount_piasters: number;
  journal_entry_id: string;
}

export const posShiftTipPayoutAction = defineAction<ShiftTipPayoutInput, ShiftTipPayoutOutput>({
  name: 'pos.shift.tipPayout',
  module: 'pos',
  permissionCode: 'pos.shift.tip_payout',
  description: 'Disburse staff tips from tips_payable funded via cash drawer or main safe',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'tip_payout',
  validate(raw) {
    const obj = asRecord(raw, 'pos.shift.tipPayout');
    const role = requireString(obj, 'paid_from_account_role', 'pos.shift.tipPayout');
    if (role !== 'cash_drawer' && role !== 'main_safe') {
      throw new Error('pos.shift.tipPayout.paid_from_account_role must be cash_drawer or main_safe');
    }
    const method = requireString(obj, 'payment_method', 'pos.shift.tipPayout');
    if (method !== 'cash' && method !== 'card' && method !== 'wallet' && method !== 'instapay') {
      throw new Error('Invalid payment_method for tipPayout');
    }
    const amount = requireInt(obj, 'amount_piasters', 'pos.shift.tipPayout');
    if (amount <= 0) {
      throw new Error('pos.shift.tipPayout.amount_piasters must be > 0');
    }
    return {
      shift_id: requireString(obj, 'shift_id', 'pos.shift.tipPayout'),
      paid_from_account_role: role,
      payment_method: method,
      amount_piasters: amount,
      approved_by_user_id: requireString(obj, 'approved_by_user_id', 'pos.shift.tipPayout'),
      recipient_notes: optionalString(obj, 'recipient_notes'),
    };
  },
  getEntityId(_input, output) {
    return output.tip_payout_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.tip_paid_out',
      aggregateType: 'tip_payout',
      aggregateId: output.tip_payout_id,
      shiftId: output.shift_id,
      payload: {
        tip_payout_id: output.tip_payout_id,
        shift_id: output.shift_id,
        amount_piasters: output.amount_piasters,
      },
    };
  },
  handler(ctx, input) {
    const shift = getShiftOrThrow(ctx.db, input.shift_id);
    requireManagerOrOwner(ctx.db, input.approved_by_user_id, 'pos.shift.tipPayout');

    const tipPayoutId = newId('tip');
    const createdBy = ctx.actorId ?? input.approved_by_user_id;
    const je = postBalancedJournalEntry(ctx.db, {
      branchId: shift.branch_id,
      entryDate: todayIsoDate(),
      description: `Tip payout (${input.paid_from_account_role})`,
      referenceType: 'tip_payout',
      referenceId: tipPayoutId,
      idempotencyKey: ctx.dryRun
        ? `dry_je_${ctx.idempotencyKey}`
        : `je_tip_${ctx.idempotencyKey}`,
      createdBy,
      lines: [
        {
          system_role: 'tips_payable',
          debit_piasters: input.amount_piasters,
          credit_piasters: 0,
          memo: `Tip payout debit (${shift.id})`,
        },
        {
          system_role: input.paid_from_account_role,
          debit_piasters: 0,
          credit_piasters: input.amount_piasters,
          memo: `Paid from ${input.paid_from_account_role}`,
        },
      ],
    });

    const nowIso = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO tip_payouts (
          id, shift_id, paid_from_account_role, payment_method, amount_piasters,
          recipient_notes, approved_by_user_id, journal_entry_id, accounting_status,
          idempotency_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?)`,
      )
      .run(
        tipPayoutId,
        shift.id,
        input.paid_from_account_role,
        input.payment_method,
        input.amount_piasters,
        input.recipient_notes ?? null,
        input.approved_by_user_id,
        je.journal_entry_id,
        ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
        nowIso,
      );

    ctx.db
      .prepare(
        `INSERT INTO shift_events (
          id, shift_id, event_type, amount_piasters, notes, created_by, created_at
        ) VALUES (?, ?, 'tip_payout', ?, ?, ?, ?)`,
      )
      .run(
        newId('sev'),
        shift.id,
        input.amount_piasters,
        input.recipient_notes ?? null,
        createdBy,
        nowIso,
      );

    return {
      tip_payout_id: tipPayoutId,
      shift_id: shift.id,
      paid_from_account_role: input.paid_from_account_role,
      amount_piasters: input.amount_piasters,
      journal_entry_id: je.journal_entry_id,
    };
  },
});

// ============================================================
// #47 pos.zreport.record
// ============================================================
export interface ZReportRecordInput {
  device_id: string;
  shift_id: string;
  report_date: string;
  total_card_piasters: number;
  total_wallet_piasters: number;
  total_instapay_piasters: number;
  reference: string;
}

export interface ZReportRecordOutput {
  zreport_id: string;
  device_id: string;
  shift_id: string;
  report_date: string;
  total_card_piasters: number;
  total_wallet_piasters: number;
  total_instapay_piasters: number;
  reference: string;
}

export const posZReportRecordAction = defineAction<ZReportRecordInput, ZReportRecordOutput>({
  name: 'pos.zreport.record',
  module: 'pos',
  permissionCode: 'pos.zreport.record',
  description: 'Record electronic payment terminal Z-Report totals for a shift',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'device_z_report',
  validate(raw) {
    const obj = asRecord(raw, 'pos.zreport.record');
    const card = requireInt(obj, 'total_card_piasters', 'pos.zreport.record');
    const wallet = requireInt(obj, 'total_wallet_piasters', 'pos.zreport.record');
    const instapay = requireInt(obj, 'total_instapay_piasters', 'pos.zreport.record');
    if (card < 0 || wallet < 0 || instapay < 0) {
      throw new Error('Z-report electronic totals must be >= 0');
    }
    return {
      device_id: requireString(obj, 'device_id', 'pos.zreport.record'),
      shift_id: requireString(obj, 'shift_id', 'pos.zreport.record'),
      report_date: requireString(obj, 'report_date', 'pos.zreport.record'),
      total_card_piasters: card,
      total_wallet_piasters: wallet,
      total_instapay_piasters: instapay,
      reference: requireString(obj, 'reference', 'pos.zreport.record'),
    };
  },
  getEntityId(_input, output) {
    return output.zreport_id;
  },
  handler(ctx, input) {
    const shift = getShiftOrThrow(ctx.db, input.shift_id);
    if (shift.device_id !== input.device_id) {
      throw new Error(
        `ZREPORT_DEVICE_MISMATCH: shift '${shift.id}' belongs to device '${shift.device_id}'`,
      );
    }

    const zreportId = newId('zrep');
    const createdAt = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO device_z_reports (
          id, device_id, shift_id, report_date,
          total_card_piasters, total_wallet_piasters, total_instapay_piasters,
          reference, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        zreportId,
        input.device_id,
        input.shift_id,
        input.report_date,
        input.total_card_piasters,
        input.total_wallet_piasters,
        input.total_instapay_piasters,
        input.reference,
        ctx.actorId ?? shift.cashier_user_id,
        createdAt,
      );

    return {
      zreport_id: zreportId,
      device_id: input.device_id,
      shift_id: input.shift_id,
      report_date: input.report_date,
      total_card_piasters: input.total_card_piasters,
      total_wallet_piasters: input.total_wallet_piasters,
      total_instapay_piasters: input.total_instapay_piasters,
      reference: input.reference,
    };
  },
});

// ============================================================
// #48 pos.zreport.correct
// ============================================================
export interface ZReportCorrectInput {
  zreport_id: string;
  total_card_piasters: number;
  total_wallet_piasters: number;
  total_instapay_piasters: number;
  reason: string;
  manager_user_id: string;
}

export interface ZReportCorrectOutput {
  zreport_id: string;
  total_card_piasters: number;
  total_wallet_piasters: number;
  total_instapay_piasters: number;
  corrected_by_user_id: string;
}

export const posZReportCorrectAction = defineAction<ZReportCorrectInput, ZReportCorrectOutput>({
  name: 'pos.zreport.correct',
  module: 'pos',
  permissionCode: 'pos.zreport.correct',
  description: 'Correct a recorded device Z-Report with manager approval',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'device_z_report',
  validate(raw) {
    const obj = asRecord(raw, 'pos.zreport.correct');
    const card = requireInt(obj, 'total_card_piasters', 'pos.zreport.correct');
    const wallet = requireInt(obj, 'total_wallet_piasters', 'pos.zreport.correct');
    const instapay = requireInt(obj, 'total_instapay_piasters', 'pos.zreport.correct');
    if (card < 0 || wallet < 0 || instapay < 0) {
      throw new Error('Z-report totals must be >= 0');
    }
    return {
      zreport_id: requireString(obj, 'zreport_id', 'pos.zreport.correct'),
      total_card_piasters: card,
      total_wallet_piasters: wallet,
      total_instapay_piasters: instapay,
      reason: requireString(obj, 'reason', 'pos.zreport.correct'),
      manager_user_id: requireString(obj, 'manager_user_id', 'pos.zreport.correct'),
    };
  },
  getEntityId(_input, output) {
    return output.zreport_id;
  },
  handler(ctx, input) {
    requireManagerOrOwner(ctx.db, input.manager_user_id, 'pos.zreport.correct');
    const existing = ctx.db
      .prepare('SELECT id FROM device_z_reports WHERE id = ?')
      .get(input.zreport_id) as { id: string } | undefined;
    if (!existing) {
      throw new Error(`ZREPORT_NOT_FOUND: '${input.zreport_id}'`);
    }

    ctx.db
      .prepare(
        `UPDATE device_z_reports
         SET total_card_piasters = ?,
             total_wallet_piasters = ?,
             total_instapay_piasters = ?,
             correction_reason = ?,
             corrected_by_user_id = ?
         WHERE id = ?`,
      )
      .run(
        input.total_card_piasters,
        input.total_wallet_piasters,
        input.total_instapay_piasters,
        input.reason,
        input.manager_user_id,
        input.zreport_id,
      );

    return {
      zreport_id: input.zreport_id,
      total_card_piasters: input.total_card_piasters,
      total_wallet_piasters: input.total_wallet_piasters,
      total_instapay_piasters: input.total_instapay_piasters,
      corrected_by_user_id: input.manager_user_id,
    };
  },
});

// ============================================================
// #49 pos.shift.closeBlind
// ============================================================
export interface ShiftCloseBlindInput {
  shift_id: string;
  counted_cash_piasters: number;
  counted_denominations_json: string;
  counted_card_piasters?: number;
  counted_wallet_piasters?: number;
  counted_instapay_piasters?: number;
}

export interface ShiftCloseBlindOutput {
  shift_id: string;
  status: 'closed' | 'pending_manager_approval';
  expected_cash_piasters: number | null;
  expected_card_piasters: number | null;
  expected_wallet_piasters: number | null;
  expected_instapay_piasters: number | null;
  counted_cash_piasters: number;
  variance_cash_piasters: number | null;
  variance_card_piasters: number | null;
  variance_wallet_piasters: number | null;
  variance_instapay_piasters: number | null;
  z_report_matched: number;
  z_report_mismatch_piasters: number;
  journal_entry_id: string | null;
}

export const posShiftCloseBlindAction = defineAction<ShiftCloseBlindInput, ShiftCloseBlindOutput>({
  name: 'pos.shift.closeBlind',
  module: 'pos',
  permissionCode: 'pos.shift.close',
  description:
    'Perform blind shift close enforcing delivered-COD and financial-outbox guards and relative cash/electronic tolerances',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'shift',
  validate(raw) {
    const obj = asRecord(raw, 'pos.shift.closeBlind');
    const countedCash = requireInt(obj, 'counted_cash_piasters', 'pos.shift.closeBlind');
    if (countedCash < 0) {
      throw new Error('pos.shift.closeBlind.counted_cash_piasters must be >= 0');
    }
    const rawDenom = obj['counted_denominations_json'];
    const denomStr =
      typeof rawDenom === 'string'
        ? rawDenom
        : Array.isArray(rawDenom)
          ? JSON.stringify(rawDenom)
          : (() => {
              throw new Error('pos.shift.closeBlind.counted_denominations_json is required');
            })();

    return {
      shift_id: requireString(obj, 'shift_id', 'pos.shift.closeBlind'),
      counted_cash_piasters: countedCash,
      counted_denominations_json: denomStr,
      counted_card_piasters: optionalInt(obj, 'counted_card_piasters'),
      counted_wallet_piasters: optionalInt(obj, 'counted_wallet_piasters'),
      counted_instapay_piasters: optionalInt(obj, 'counted_instapay_piasters'),
    };
  },
  getEntityId(_input, output) {
    return output.shift_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.shift_closed',
      aggregateType: 'shift',
      aggregateId: output.shift_id,
      shiftId: output.shift_id,
      payload: {
        shift_id: output.shift_id,
        status: output.status,
        variance_cash_piasters: output.variance_cash_piasters,
      },
    };
  },
  handler(ctx, input) {
    const shift = getShiftOrThrow(ctx.db, input.shift_id);
    if (shift.status !== 'open') {
      throw new Error(`SHIFT_NOT_OPEN: '${shift.id}' has status '${shift.status}'`);
    }

    checkCloseBlindGuards(ctx.db, shift.id);

    const res = performBlindCloseEvaluation(ctx.db, {
      shift,
      countedCash: input.counted_cash_piasters,
      countedDenominationsJson: input.counted_denominations_json,
      countedCardInput: input.counted_card_piasters,
      countedWalletInput: input.counted_wallet_piasters,
      countedInstapayInput: input.counted_instapay_piasters,
      strictDenominations: true,
      allowElectronicExpectedFallback: false,
      actorId: ctx.actorId ?? shift.cashier_user_id,
      idempotencyKey: ctx.dryRun ? `dry_cb_${ctx.idempotencyKey}` : `cb_${ctx.idempotencyKey}`,
    });

    if (ctx.dryRun) {
      return {
        shift_id: shift.id,
        status: res.status,
        expected_cash_piasters: null,
        expected_card_piasters: null,
        expected_wallet_piasters: null,
        expected_instapay_piasters: null,
        counted_cash_piasters: input.counted_cash_piasters,
        variance_cash_piasters: null,
        variance_card_piasters: null,
        variance_wallet_piasters: null,
        variance_instapay_piasters: null,
        z_report_matched: res.zReportMatched,
        z_report_mismatch_piasters: res.zReportMismatch,
        journal_entry_id: res.journalEntryId,
      };
    }

    return {
      shift_id: shift.id,
      status: res.status,
      expected_cash_piasters: res.expectedCash,
      expected_card_piasters: res.expectedCard,
      expected_wallet_piasters: res.expectedWallet,
      expected_instapay_piasters: res.expectedInstapay,
      counted_cash_piasters: input.counted_cash_piasters,
      variance_cash_piasters: res.varianceCash,
      variance_card_piasters: res.varianceCard,
      variance_wallet_piasters: res.varianceWallet,
      variance_instapay_piasters: res.varianceInstapay,
      z_report_matched: res.zReportMatched,
      z_report_mismatch_piasters: res.zReportMismatch,
      journal_entry_id: res.journalEntryId,
    };
  },
});

// ============================================================
// #50 pos.shift.closeWithExceptions
// ============================================================
export interface ShiftCloseWithExceptionsInput {
  shift_id: string;
  event_ids: string[];
  reason: string;
  manager_user_id: string;
  counted_cash_piasters: number;
}

export interface ShiftCloseWithExceptionsOutput {
  shift_id: string;
  escalated_event_ids: string[];
  status: 'closed' | 'pending_manager_approval';
}

export const posShiftCloseWithExceptionsAction = defineAction<
  ShiftCloseWithExceptionsInput,
  ShiftCloseWithExceptionsOutput
>({
  name: 'pos.shift.closeWithExceptions',
  module: 'pos',
  permissionCode: 'pos.shift.close_exceptions',
  description:
    'Manager escape hatch to escalate poisoned financial outbox events and execute shift close',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'shift',
  validate(raw) {
    const obj = asRecord(raw, 'pos.shift.closeWithExceptions');
    const rawIds = parseArrayInput(obj['event_ids'], 'event_ids', 'pos.shift.closeWithExceptions');
    const eventIds = rawIds.map((val, idx) => {
      if (typeof val !== 'string' || val.trim() === '') {
        throw new Error(`event_ids[${idx}] must be a non-empty string`);
      }
      return val.trim();
    });
    const rawCounted = obj['counted_cash_piasters'];
    if (rawCounted === undefined || rawCounted === null) {
      throw new Error(
        'COUNTED_CASH_REQUIRED: pos.shift.closeWithExceptions requires explicit counted_cash_piasters',
      );
    }
    const countedCash = requireInt(obj, 'counted_cash_piasters', 'pos.shift.closeWithExceptions');
    if (countedCash < 0) {
      throw new Error('pos.shift.closeWithExceptions.counted_cash_piasters must be >= 0');
    }
    return {
      shift_id: requireString(obj, 'shift_id', 'pos.shift.closeWithExceptions'),
      event_ids: eventIds,
      reason: requireString(obj, 'reason', 'pos.shift.closeWithExceptions'),
      manager_user_id: requireString(obj, 'manager_user_id', 'pos.shift.closeWithExceptions'),
      counted_cash_piasters: countedCash,
    };
  },
  getEntityId(_input, output) {
    return output.shift_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.shift_closed',
      aggregateType: 'shift',
      aggregateId: output.shift_id,
      shiftId: output.shift_id,
      payload: {
        shift_id: output.shift_id,
        escalated_event_ids: output.escalated_event_ids,
        status: output.status,
      },
    };
  },
  handler(ctx, input) {
    const shift = getShiftOrThrow(ctx.db, input.shift_id);
    if (shift.status !== 'open') {
      throw new Error(`SHIFT_NOT_OPEN: '${shift.id}' has status '${shift.status}'`);
    }
    requireManagerOrOwner(ctx.db, input.manager_user_id, 'pos.shift.closeWithExceptions');

    const escStmt = ctx.db.prepare(
      `UPDATE event_outbox
       SET status = 'escalated',
           error = COALESCE(error || '; ', '') || ?
       WHERE id = ? AND shift_id = ?`,
    );

    const escalationNote = `Escalated by ${input.manager_user_id}: ${input.reason}`;
    for (const eventId of input.event_ids) {
      escStmt.run(escalationNote, eventId, shift.id);
    }

    // Re-check both delivered COD guard AND any non-escalated financial outbox blockers
    checkCloseBlindGuards(ctx.db, shift.id);

    const countedCash = input.counted_cash_piasters;

    const closeEval = performBlindCloseEvaluation(ctx.db, {
      shift,
      countedCash,
      countedDenominationsJson: null,
      allowElectronicExpectedFallback: true,
      actorId: input.manager_user_id,
      idempotencyKey: ctx.dryRun ? `dry_cwe_${ctx.idempotencyKey}` : `cwe_${ctx.idempotencyKey}`,
    });

    return {
      shift_id: shift.id,
      escalated_event_ids: input.event_ids,
      status: closeEval.status,
    };
  },
});

// ============================================================
// #51 pos.shift.resolveDiscrepancy
// ============================================================
export type DiscrepancyResolutionChoice =
  | 'write_off_to_shop'
  | 'write_on_to_shop'
  | 'charge_to_cashier'
  | 'recount_requested';

export interface ShiftResolveDiscrepancyInput {
  shift_id: string;
  resolution: DiscrepancyResolutionChoice;
  approver_user_id: string;
  reason?: string;
  attachment_path?: string;
  approver_pin?: string;
}

export interface ShiftResolveDiscrepancyOutput {
  shift_id: string;
  resolution: DiscrepancyResolutionChoice;
  status: 'open' | 'closed';
  journal_entry_id: string | null;
}

export const posShiftResolveDiscrepancyAction = defineAction<
  ShiftResolveDiscrepancyInput,
  ShiftResolveDiscrepancyOutput
>({
  name: 'pos.shift.resolveDiscrepancy',
  module: 'pos',
  permissionCode: 'pos.shift.resolve_discrepancy',
  description:
    'Resolve a pending_manager_approval shift discrepancy by posting variance or reopening for recount',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'shift',
  validate(raw) {
    const obj = asRecord(raw, 'pos.shift.resolveDiscrepancy');
    const resolution = requireString(obj, 'resolution', 'pos.shift.resolveDiscrepancy');
    if (
      resolution !== 'write_off_to_shop' &&
      resolution !== 'write_on_to_shop' &&
      resolution !== 'charge_to_cashier' &&
      resolution !== 'recount_requested'
    ) {
      throw new Error(`Invalid discrepancy resolution: '${resolution}'`);
    }
    return {
      shift_id: requireString(obj, 'shift_id', 'pos.shift.resolveDiscrepancy'),
      resolution,
      approver_user_id: requireString(obj, 'approver_user_id', 'pos.shift.resolveDiscrepancy'),
      reason: optionalString(obj, 'reason'),
      attachment_path: optionalString(obj, 'attachment_path'),
      approver_pin: optionalString(obj, 'approver_pin'),
    };
  },
  getEntityId(_input, output) {
    return output.shift_id;
  },
  buildOutboxEvent(_input, output) {
    return {
      eventType: 'pos.shift_discrepancy_resolved',
      aggregateType: 'shift',
      aggregateId: output.shift_id,
      shiftId: output.shift_id,
      payload: {
        shift_id: output.shift_id,
        resolution: output.resolution,
        status: output.status,
      },
    };
  },
  handler(ctx, input) {
    const shift = getShiftOrThrow(ctx.db, input.shift_id);
    if (shift.status !== 'pending_manager_approval') {
      throw new Error(
        `SHIFT_NOT_PENDING_APPROVAL: '${shift.id}' has status '${shift.status}'`,
      );
    }

    requireManagerOrOwner(ctx.db, input.approver_user_id, 'pos.shift.resolveDiscrepancy');
    const approverMeta = ctx.db
      .prepare(
        `SELECT r.code AS role_code, u.pin_code_hash
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1`,
      )
      .get(input.approver_user_id) as { role_code: string; pin_code_hash: string } | undefined;
    if (!approverMeta) {
      throw new Error(`RBAC_DENIED: invalid approver '${input.approver_user_id}'`);
    }

    const isSelfApprove =
      input.approver_user_id === shift.cashier_user_id ||
      (ctx.actorId === shift.cashier_user_id && approverMeta.role_code !== 'owner');
    if (isSelfApprove) {
      if (approverMeta.role_code !== 'owner') {
        throw new Error(
          `SELF_APPROVAL_FORBIDDEN: approver '${input.approver_user_id}' cannot resolve their own shift '${shift.id}'`,
        );
      }
      if (approverMeta.pin_code_hash !== 'seeded_unprovisioned_pin_hash') {
        if (!input.reason) {
          throw new Error(
            'OWNER_SELF_RESOLVE_REQUIRES_REASON: owner resolving own shift must supply a reason',
          );
        }
        verifyUserPin(ctx.db, input.approver_user_id, input.approver_pin ?? '');
      }
    }

    const controls = readBranchShiftControls(ctx.db, shift.branch_id);
    const absCashVariance = Math.abs(shift.variance_cash_piasters ?? 0);
    if (
      input.resolution === 'write_off_to_shop' &&
      absCashVariance > controls.write_off_approval_cap_piasters
    ) {
      if (approverMeta.role_code !== 'owner' || !input.reason || !input.attachment_path) {
        throw new Error(
          `WRITE_OFF_EXCEEDS_CAP_REQUIRES_OWNER_ATTACHMENT: variance (${absCashVariance}) exceeds branch cap (${controls.write_off_approval_cap_piasters}); require owner approval, reason, and attachment_path or use charge_to_cashier`,
        );
      }
      if (approverMeta.pin_code_hash !== 'seeded_unprovisioned_pin_hash') {
        verifyUserPin(ctx.db, input.approver_user_id, input.approver_pin ?? '');
      }
    }

    const nowIso = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(
        `shift_resolution_meta:${shift.id}`,
        shift.branch_id,
        JSON.stringify({
          resolution: input.resolution,
          approver_user_id: input.approver_user_id,
          reason: input.reason ?? null,
          attachment_path: input.attachment_path ?? null,
          decided_at: nowIso,
        }),
        nowIso,
      );

    if (input.resolution === 'recount_requested') {
      ctx.db
        .prepare(
          `UPDATE shifts
           SET status = 'open',
               variance_pending_approval = 0,
               discrepancy_resolution = 'recount_requested',
               approver_user_id = ?
           WHERE id = ?`,
        )
        .run(input.approver_user_id, shift.id);

      return {
        shift_id: shift.id,
        resolution: 'recount_requested',
        status: 'open',
        journal_entry_id: null,
      };
    }

    const jeId = postDiscrepancyVarianceJournal(ctx.db, {
      branchId: shift.branch_id,
      shiftId: shift.id,
      varianceCash: shift.variance_cash_piasters ?? 0,
      varianceCard: shift.variance_card_piasters ?? 0,
      varianceWallet: shift.variance_wallet_piasters ?? 0,
      varianceInstapay: shift.variance_instapay_piasters ?? 0,
      resolution: input.resolution,
      cashierUserId: shift.cashier_user_id,
      idempotencyKey: ctx.dryRun ? `dry_res_${ctx.idempotencyKey}` : `res_${ctx.idempotencyKey}`,
      createdBy: input.approver_user_id,
    });

    ctx.db
      .prepare(
        `UPDATE shifts
         SET status = 'closed',
             closed_at = ?,
             variance_pending_approval = 0,
             discrepancy_resolution = ?,
             approver_user_id = ?,
             closed_by_user_id = ?
         WHERE id = ?`,
      )
      .run(nowIso, input.resolution, input.approver_user_id, input.approver_user_id, shift.id);

    return {
      shift_id: shift.id,
      resolution: input.resolution,
      status: 'closed',
      journal_entry_id: jeId,
    };
  },
});

export interface ShiftListInput {
  branch_id?: string;
  status?: 'open' | 'closed' | 'all';
  limit: number;
  offset: number;
}

export interface ShiftListOutput {
  total_count: number;
  limit: number;
  offset: number;
  open_shift: Record<string, unknown> | null;
  shifts: Array<Record<string, unknown>>;
}

export const posShiftListAction = defineAction<ShiftListInput, ShiftListOutput>({
  name: 'pos.shift.list',
  module: 'pos',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['accounting.reports.read'],
  description:
    'Lists branch-scoped POS shifts and active open shift status while strictly preserving Blind Shift Close privacy.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'shifts',
  validate(raw) {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'pos.shift.list');
    const rawStatus = optionalString(obj, 'status') ?? 'all';
    if (rawStatus !== 'all' && rawStatus !== 'open' && rawStatus !== 'closed') {
      throw new Error('pos.shift.list.status must be all, open, or closed');
    }
    const rawLimit = optionalInt(obj, 'limit') ?? 30;
    const rawOffset = optionalInt(obj, 'offset') ?? 0;
    return {
      branch_id: optionalString(obj, 'branch_id'),
      status: rawStatus,
      limit: Math.max(1, Math.min(200, rawLimit)),
      offset: Math.max(0, rawOffset),
    };
  },
  getEntityId: (input) => input.branch_id ?? 'shifts_list',
  handler(ctx, input) {
    let isCashierActor = false;
    if (ctx.actorType === 'user' && ctx.actorId) {
      const roleRow = ctx.db
        .prepare(
          `SELECT r.code AS role_code
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ?`,
        )
        .get(ctx.actorId) as { role_code: string } | undefined;
      isCashierActor = roleRow?.role_code === 'cashier';
    }

    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.branch_id) {
      clauses.push('s.branch_id = ?');
      params.push(input.branch_id);
    }
    if (input.status === 'open') {
      clauses.push("s.status = 'open'");
    } else if (input.status === 'closed') {
      clauses.push("s.status <> 'open'");
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = ctx.db
      .prepare(`SELECT COUNT(*) AS cnt FROM shifts s ${whereSql}`)
      .get(...params) as { cnt: number } | undefined;
    const totalCount = Number(countRow?.cnt ?? 0);

    const rawShifts = ctx.db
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
         ${whereSql}
         ORDER BY s.opened_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, input.limit, input.offset) as unknown as Array<Record<string, unknown>>;

    const maskShift = (s: Record<string, unknown>): Record<string, unknown> => {
      if (s['status'] === 'open' || isCashierActor) {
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
    };

    const shifts = rawShifts.map(maskShift);
    const openShiftRow = shifts.find((s) => s['status'] === 'open') ?? null;

    return {
      total_count: totalCount,
      limit: input.limit,
      offset: input.offset,
      open_shift: openShiftRow,
      shifts,
    };
  },
});
