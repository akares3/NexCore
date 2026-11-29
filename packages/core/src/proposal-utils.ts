import crypto from 'node:crypto';

interface StableIdSpec {
  field: string;
  prefix: string;
}

const STABLE_ID_ACTION_SPECS: Readonly<Record<string, StableIdSpec>> = {
  'inventory.item.create': { field: 'id', prefix: 'itm_' },
  'inventory.supplier.create': { field: 'id', prefix: 'sup_' },
  'inventory.category.create': { field: 'id', prefix: 'cat_' },
  'inventory.warehouse.create': { field: 'id', prefix: 'wh_' },
  'inventory.stock.recordPurchase': { field: 'id', prefix: 'pinv_' },
  'inventory.purchase.recordWithGl': { field: 'id', prefix: 'pinv_' },
  'inventory.transfer.dispatch': { field: 'transfer_id', prefix: 'trf_' },
  'accounting.expenseCategory.create': { field: 'id', prefix: 'expcat_' },
};

export interface PreparedProposalPayload {
  payload: Record<string, unknown>;
  previewIdsAreEphemeral: boolean;
  previewIdNote: string;
  stabilizedIdField: string | null;
  stabilizedIdValue: string | null;
}

/**
 * Prepares a NexPilot proposal payload for dry-run preview:
 * - For actions that safely accept caller-provided entity IDs, pre-assigns a fresh UUID once
 *   so dry-run preview and post-PIN execution share the exact same ID (still safe under ROLLBACK + idempotency_key).
 * - For actions that generate internal IDs (e.g. stock_movements, journal_entries, upsert matches),
 *   marks preview IDs explicitly as ephemeral so agents read `confirmed_entity_id` after PIN approval.
 */
export function prepareProposalPayloadWithStableId(
  actionName: string,
  rawPayload: Record<string, unknown>,
): PreparedProposalPayload {
  const spec = STABLE_ID_ACTION_SPECS[actionName];
  if (spec) {
    const existingRaw = rawPayload[spec.field];
    const existing =
      typeof existingRaw === 'string' && existingRaw.trim().length > 0 ? existingRaw.trim() : null;
    const stableId = existing ?? `${spec.prefix}${crypto.randomUUID()}`;
    return {
      payload: existing ? { ...rawPayload } : { ...rawPayload, [spec.field]: stableId },
      previewIdsAreEphemeral: false,
      previewIdNote:
        'Primary record ID is pre-assigned and preserved upon PIN approval; secondary ledger/audit IDs remain temporary until execution.',
      stabilizedIdField: spec.field,
      stabilizedIdValue: stableId,
    };
  }

  return {
    payload: { ...rawPayload },
    previewIdsAreEphemeral: true,
    previewIdNote:
      'IDs shown in dry_run_preview are temporary preview values rolled back before approval; always read confirmed_entity_id from execution_result after PIN approval.',
    stabilizedIdField: null,
    stabilizedIdValue: null,
  };
}

const ENTITY_ID_CANDIDATE_KEYS: readonly string[] = [
  'id',
  'movement_id',
  'purchase_invoice_id',
  'transfer_id',
  'stock_count_id',
  'journal_entry_id',
  'expense_id',
  'order_id',
  'shift_id',
  'period_id',
  'customer_id',
  'plugin_id',
];

export function extractConfirmedEntityId(executionData: unknown): string | null {
  if (typeof executionData !== 'object' || executionData === null || Array.isArray(executionData)) {
    return null;
  }
  const rec = executionData as Record<string, unknown>;
  for (const key of ENTITY_ID_CANDIDATE_KEYS) {
    const val = rec[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}
