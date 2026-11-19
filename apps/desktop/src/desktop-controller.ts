import type { DatabaseSync } from 'node:sqlite';
import '@nexcore/inventory';
import '@nexcore/accounting';
import '@nexcore/pos';
import { executeRegisteredAction, type ActionExecutionResult } from '@nexcore/core';

export interface DesktopActorContext {
  db: DatabaseSync;
  actorId: string;
  deviceId: string;
}

export interface DesktopPayMethodAllocation {
  payment_method: 'cash' | 'card' | 'wallet' | 'instapay' | 'cod' | 'aggregator_app';
  amount_piasters: number;
}

/**
 * Thin Desktop Cashier orchestration facade.
 * Holds zero domain business logic: every operation dispatches strictly through `executeRegisteredAction`.
 */
export class DesktopCashierController {
  private readonly ctx: DesktopActorContext;

  constructor(ctx: DesktopActorContext) {
    this.ctx = ctx;
  }

  public execute<TData = unknown>(
    actionName: string,
    payload: Record<string, unknown>,
    options?: {
      idempotencyKey?: string;
      dryRun?: boolean;
      overrideByUserId?: string;
      reason?: string;
    },
  ): ActionExecutionResult<TData> {
    return executeRegisteredAction(actionName, payload, {
      db: this.ctx.db,
      actorType: 'user',
      actorId: this.ctx.actorId,
      deviceId: this.ctx.deviceId,
      idempotencyKey: options?.idempotencyKey,
      dryRun: options?.dryRun,
      overrideByUserId: options?.overrideByUserId,
      reason: options?.reason,
    }) as ActionExecutionResult<TData>;
  }

  public openShift(params: {
    branchId: string;
    cashierUserId: string;
    taxPolicyId: string;
    openingFloatPiasters: number;
    idempotencyKey?: string;
  }): ActionExecutionResult<{ shift_id: string; status: string }> {
    return this.execute(
      'pos.shift.open',
      {
        branch_id: params.branchId,
        device_id: this.ctx.deviceId,
        cashier_user_id: params.cashierUserId,
        tax_policy_id: params.taxPolicyId,
        opening_float_piasters: params.openingFloatPiasters,
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  public createOrder(params: {
    branchId: string;
    shiftId: string;
    orderType: 'dine_in' | 'takeaway' | 'delivery' | 'aggregator';
    tableId?: string;
    idempotencyKey?: string;
  }): ActionExecutionResult<{ order_id: string; order_number: string }> {
    return this.execute(
      'pos.order.create',
      {
        branch_id: params.branchId,
        shift_id: params.shiftId,
        order_type: params.orderType,
        table_id: params.tableId,
        device_id: this.ctx.deviceId,
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  public addOrderItems(params: {
    orderId: string;
    items: Array<{ item_id: string; quantity: number; variant_id?: string; modifier_ids?: string[] }>;
    idempotencyKey?: string;
  }): ActionExecutionResult<{ added_order_item_ids: string[]; total_piasters: number }> {
    return this.execute(
      'pos.order.addItems',
      {
        order_id: params.orderId,
        items: params.items,
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  public fireOrderItems(params: {
    orderId: string;
    orderItemIds: string[];
    idempotencyKey?: string;
  }): ActionExecutionResult<{ ticket_ids: string[]; round_number: number; print_job_id: string }> {
    return this.execute(
      'pos.order.fireItems',
      {
        order_id: params.orderId,
        order_item_ids: params.orderItemIds,
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  public payAndComplete(params: {
    orderId: string;
    payments: DesktopPayMethodAllocation[];
    tipPiasters?: number;
    applyCashRounding?: boolean;
    idempotencyKey?: string;
  }): ActionExecutionResult<{ order_id: string; status: string; total_piasters: number }> {
    return this.execute(
      'pos.order.payAndComplete',
      {
        order_id: params.orderId,
        payments: params.payments,
        tip_piasters: params.tipPiasters ?? 0,
        apply_cash_rounding: params.applyCashRounding ?? false,
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  public closeShiftBlind(params: {
    shiftId: string;
    countedCashPiasters: number;
    countedDenominationsJson: string;
    idempotencyKey?: string;
  }): ActionExecutionResult<{
    shift_id: string;
    status: string;
    expected_cash_piasters: number;
    variance_cash_piasters: number;
  }> {
    return this.execute(
      'pos.shift.closeBlind',
      {
        shift_id: params.shiftId,
        counted_cash_piasters: params.countedCashPiasters,
        counted_denominations_json: params.countedDenominationsJson,
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  public listKdsTickets(params: {
    branchId: string;
    station?: 'bar' | 'kitchen';
  }): ActionExecutionResult<{ tickets: unknown[] }> {
    return this.execute('kds.ticket.list', {
      branch_id: params.branchId,
      station: params.station,
    });
  }
}
