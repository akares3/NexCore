import type { DatabaseSync } from 'node:sqlite';
import {
  registerActionPluginGuard,
  registerActionVisibilityFilter,
  type ActionPluginGuardContext,
  type ActionVisibilityFilterFn,
} from '@nexcore/core';
import { BUILTIN_NEXCORE_PLUGINS, NexCorePluginHarness } from './plugin-registry.js';

const KERNEL_ALWAYS_ALLOWED_ACTIONS: ReadonlySet<string> = new Set([
  'system.ping',
  'inventory.branch.setup',
]);

const NEXKITCHEN_EXPLICIT_ACTIONS: ReadonlySet<string> = new Set([
  'pos.order.fireItems',
  'pos.order.refirePrep',
  'pos.order.transferTable',
  'pos.order.mergeTables',
  'pos.item.set86',
  'pos.item.openOrdersImpact',
]);

const BRAND_BY_PLUGIN_ID: ReadonlyMap<string, string> = new Map(
  BUILTIN_NEXCORE_PLUGINS.map((m) => [m.id, m.brand_name]),
);

const DEFAULT_ENABLED_BY_PLUGIN_ID: ReadonlyMap<string, boolean> = new Map(
  BUILTIN_NEXCORE_PLUGINS.map((m) => [m.id, m.default_enabled]),
);

/**
 * Exhaustive, deterministic mapping from any registered action name to its owning official plugin ID.
 * Returns `null` for Core Kernel actions (always allowed regardless of plugin toggles).
 *
 * Critically preserves Business OS decoupling:
 * - `crm.*` belongs strictly to `nexcore.plugin.nexcrm` (never `nexcash`)
 * - `inventory.branch.setup` & `core.*` & `system.*` remain in Core Kernel
 */
export function resolvePluginIdForAction(actionName: string): string | null {
  const normalized = actionName.trim();
  if (!normalized || KERNEL_ALWAYS_ALLOWED_ACTIONS.has(normalized)) {
    return null;
  }
  if (normalized.startsWith('core.') || normalized.startsWith('system.')) {
    return null;
  }
  if (normalized.startsWith('crm.')) {
    return 'nexcore.plugin.nexcrm';
  }
  if (normalized.startsWith('nexpilot.')) {
    return 'nexcore.plugin.nexpilot';
  }
  if (normalized.startsWith('pulse.')) {
    return 'nexcore.plugin.nexpulse';
  }
  if (normalized.startsWith('reports.')) {
    return 'nexcore.plugin.nexreports';
  }
  if (
    normalized.startsWith('kds.') ||
    normalized.startsWith('pos.delivery.') ||
    normalized.startsWith('pos.aggregator.') ||
    normalized.startsWith('pos.table.') ||
    NEXKITCHEN_EXPLICIT_ACTIONS.has(normalized)
  ) {
    return 'nexcore.plugin.nexkitchen';
  }
  if (normalized.startsWith('pos.')) {
    return 'nexcore.plugin.nexcash';
  }
  if (normalized.startsWith('inventory.')) {
    return 'nexcore.plugin.nexstock';
  }
  if (normalized.startsWith('accounting.')) {
    return 'nexcore.plugin.nexbooks';
  }
  return null;
}

function asOptionalString(obj: Record<string, unknown>, key: string): string | null {
  const raw = obj[key];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

function resolveBranchIdForActionInput(
  db: DatabaseSync,
  rawInput: unknown,
  explicitBranchId?: string | null,
): string | null {
  if (explicitBranchId && explicitBranchId.trim().length > 0) {
    return explicitBranchId.trim();
  }
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    return null;
  }
  const obj = rawInput as Record<string, unknown>;
  const direct = asOptionalString(obj, 'branch_id');
  if (direct) {
    return direct;
  }

  const warehouseId =
    asOptionalString(obj, 'warehouse_id') ??
    asOptionalString(obj, 'from_warehouse_id') ??
    asOptionalString(obj, 'to_warehouse_id');
  if (warehouseId) {
    const wh = db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(warehouseId) as
      | { branch_id: string }
      | undefined;
    if (wh?.branch_id) return wh.branch_id;
  }

  const shiftId = asOptionalString(obj, 'shift_id');
  if (shiftId) {
    const sh = db.prepare('SELECT branch_id FROM shifts WHERE id = ?').get(shiftId) as
      | { branch_id: string }
      | undefined;
    if (sh?.branch_id) return sh.branch_id;
  }

  const orderId = asOptionalString(obj, 'order_id');
  if (orderId) {
    const ord = db.prepare('SELECT branch_id FROM orders WHERE id = ?').get(orderId) as
      | { branch_id: string }
      | undefined;
    if (ord?.branch_id) return ord.branch_id;
  }

  const ticketId = asOptionalString(obj, 'ticket_id');
  if (ticketId) {
    const ticket = db
      .prepare('SELECT o.branch_id FROM kds_tickets k JOIN orders o ON o.id = k.order_id WHERE k.id = ?')
      .get(ticketId) as { branch_id: string } | undefined;
    if (ticket?.branch_id) return ticket.branch_id;
  }

  const transferId = asOptionalString(obj, 'transfer_id');
  if (transferId) {
    const row = db
      .prepare('SELECT branch_id FROM settings WHERE key = ?')
      .get(`stock_transfer:${transferId}`) as { branch_id: string } | undefined;
    if (row?.branch_id && row.branch_id !== 'GLOBAL') return row.branch_id;
  }

  const purchaseInvoiceId = asOptionalString(obj, 'purchase_invoice_id');
  if (purchaseInvoiceId) {
    const inv = db
      .prepare('SELECT branch_id FROM purchase_invoices WHERE id = ?')
      .get(purchaseInvoiceId) as { branch_id: string } | undefined;
    if (inv?.branch_id) return inv.branch_id;
  }

  return null;
}

function parsePluginStateFlag(valueJson: string): boolean | null {
  try {
    const parsed = JSON.parse(valueJson) as { is_enabled?: boolean; enabled?: boolean };
    if (typeof parsed.is_enabled === 'boolean') {
      return parsed.is_enabled;
    }
    if (typeof parsed.enabled === 'boolean') {
      return parsed.enabled;
    }
  } catch {
    // ignore invalid JSON
  }
  return null;
}

function hasExplicitPluginDisableRow(
  db: DatabaseSync,
  branchId: string,
  pluginId: string,
): boolean {
  for (const key of [`plugin_state:${pluginId}`, `plugin_enabled:${pluginId}`]) {
    const row = db
      .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
      .get(key, branchId) as { value_json: string } | undefined;
    if (!row) continue;
    const state = parsePluginStateFlag(row.value_json);
    if (state !== null) {
      return !state;
    }
  }
  return false;
}

const sharedEntitlementRegistry = new NexCorePluginHarness();

export function createActionPluginEntitlementGuard(
  registry: NexCorePluginHarness = sharedEntitlementRegistry,
): (ctx: ActionPluginGuardContext) => void {
  return (ctx: ActionPluginGuardContext): void => {
    const pluginId = resolvePluginIdForAction(ctx.actionName);
    if (!pluginId) {
      return;
    }

    const brand = BRAND_BY_PLUGIN_ID.get(pluginId) ?? pluginId;
    let branchId = resolveBranchIdForActionInput(ctx.db, ctx.rawInput, ctx.branchId);

    if (!branchId) {
      const activeBranches = ctx.db
        .prepare('SELECT id FROM branches WHERE is_active = 1 ORDER BY rowid ASC')
        .all() as Array<{ id: string }>;

      if (ctx.mode === 'explicit_only') {
        if (activeBranches.length === 0) {
          return;
        }
        if (activeBranches.length === 1) {
          const singleBranchId = activeBranches[0]!.id;
          if (hasExplicitPluginDisableRow(ctx.db, singleBranchId, pluginId)) {
            throw new Error(
              `PLUGIN_DISABLED: plugin '${brand}' (${pluginId}) is disabled for branch '${singleBranchId}'`,
            );
          }
          return;
        }
        const allDisabled = activeBranches.every((b) =>
          hasExplicitPluginDisableRow(ctx.db, b.id, pluginId),
        );
        if (allDisabled) {
          throw new Error(
            `PLUGIN_DISABLED: plugin '${brand}' (${pluginId}) is disabled across all active branches`,
          );
        }
        return;
      }

      if (activeBranches.length === 1) {
        branchId = activeBranches[0]!.id;
      } else {
        throw new Error(
          `PLUGIN_DISABLED: branch_id is required to verify '${brand}' (${pluginId}) entitlement`,
        );
      }
    }

    if (ctx.mode === 'explicit_only') {
      if (hasExplicitPluginDisableRow(ctx.db, branchId, pluginId)) {
        throw new Error(
          `PLUGIN_DISABLED: plugin '${brand}' (${pluginId}) is disabled for branch '${branchId}'`,
        );
      }
      return;
    }

    const enabled = registry.isPluginEnabled(ctx.db, branchId, pluginId);
    if (!enabled) {
      const defaultEnabled = DEFAULT_ENABLED_BY_PLUGIN_ID.get(pluginId) ?? false;
      throw new Error(
        `PLUGIN_DISABLED: plugin '${brand}' (${pluginId}) is disabled for branch '${branchId}' (default_enabled=${String(defaultEnabled)})`,
      );
    }
  };
}

export function createActionVisibilityFilter(
  registry: NexCorePluginHarness = sharedEntitlementRegistry,
): ActionVisibilityFilterFn {
  return (db: DatabaseSync, actionName: string, branchId: string): boolean => {
    const pluginId = resolvePluginIdForAction(actionName);
    if (!pluginId) {
      return true;
    }
    return registry.isPluginEnabled(db, branchId, pluginId);
  };
}

export function installActionPluginEntitlementGuard(
  registry: NexCorePluginHarness = sharedEntitlementRegistry,
): void {
  registerActionPluginGuard(createActionPluginEntitlementGuard(registry));
  registerActionVisibilityFilter(createActionVisibilityFilter(registry));
}

// Auto-register the authoritative plugin entitlement guard and visibility filter whenever @nexcore/plugin-harness is loaded.
installActionPluginEntitlementGuard(sharedEntitlementRegistry);
