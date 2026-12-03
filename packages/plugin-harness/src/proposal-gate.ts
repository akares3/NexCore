import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  defineAction,
  executeRegisteredAction,
  extractConfirmedEntityId,
  prepareProposalPayloadWithStableId,
} from '@nexcore/core';
import type { DryRunProposalRecord, DryRunProposalStatus } from './types.js';

export interface CreateDryRunProposalInput {
  branchId: string;
  actionName: string;
  payload: Record<string, unknown>;
  proposedByAgentId: string;
  summaryAr: string;
  executionIdempotencyKey?: string;
  actorType?: 'user' | 'ai_agent' | 'system';
  actorId?: string;
  deviceId?: string;
}

export interface ApproveProposalInput {
  proposalId: string;
  approverUserId: string;
  approverPin: string;
  deviceId: string;
  reason?: string;
}

export interface RejectProposalInput {
  proposalId: string;
  reviewerUserId: string;
  reason: string;
  deviceId?: string;
}

const PROPOSAL_KEY_PREFIX = 'nexpilot_proposal:';
const DEVELOPER_GATED_ACTIONS: ReadonlySet<string> = new Set([
  'core.plugin.toggle',
  'core.module.toggle',
]);
const OWNER_PIN_DIRECT_ONLY_ACTIONS: ReadonlySet<string> = new Set([
  'accounting.openingBalance.set',
]);
const OWNER_APPROVAL_FINANCIAL_ACTIONS: ReadonlySet<string> = new Set([
  'accounting.journal.post',
  'accounting.safe.transfer',
]);

function assertProposalActionAllowed(
  db: DatabaseSync,
  actionName: string,
  roleCode: string | null,
  phase: 'propose' | 'approve',
): void {
  const trimmed = actionName.trim();
  if (DEVELOPER_GATED_ACTIONS.has(trimmed)) {
    throw new Error(
      'DEVELOPER_PIN_REQUIRED: plugin and module entitlement changes cannot be proposed or executed via Owner PIN proposals',
    );
  }
  if (OWNER_PIN_DIRECT_ONLY_ACTIONS.has(trimmed)) {
    throw new Error(
      'OWNER_PIN_REQUIRED: accounting.openingBalance.set requires direct Owner PIN entry and cannot be executed via AI proposals',
    );
  }
  if (OWNER_APPROVAL_FINANCIAL_ACTIONS.has(trimmed)) {
    if (phase === 'propose' && roleCode !== null && roleCode !== 'owner' && roleCode !== 'accountant') {
      throw new Error(
        `RBAC_DENIED: role '${roleCode}' cannot propose sensitive accounting action '${trimmed}'`,
      );
    }
    if (phase === 'approve' && roleCode !== 'owner') {
      throw new Error(
        `APPROVER_ROLE_FORBIDDEN: only owner may approve sensitive accounting action '${trimmed}' (got '${roleCode ?? 'unknown'}')`,
      );
    }
  }
}

function loadProposalOrThrow(
  db: DatabaseSync,
  proposalId: string,
): { branch_id: string; record: DryRunProposalRecord } {
  const row = db
    .prepare('SELECT branch_id, value_json FROM settings WHERE key = ?')
    .get(`${PROPOSAL_KEY_PREFIX}${proposalId}`) as unknown as
    | { branch_id: string; value_json: string }
    | undefined;
  if (!row) {
    throw new Error(`PROPOSAL_NOT_FOUND: '${proposalId}'`);
  }
  return {
    branch_id: row.branch_id,
    record: JSON.parse(row.value_json) as DryRunProposalRecord,
  };
}

function resolveDeviceIdForBranch(db: DatabaseSync, branchId: string): string | null {
  const branchDevice = db
    .prepare('SELECT id FROM devices WHERE branch_id = ? AND is_active = 1 ORDER BY rowid ASC LIMIT 1')
    .get(branchId) as unknown as { id: string } | undefined;
  if (branchDevice) {
    return branchDevice.id;
  }
  const anyDevice = db
    .prepare('SELECT id FROM devices WHERE is_active = 1 ORDER BY rowid ASC LIMIT 1')
    .get() as unknown as { id: string } | undefined;
  return anyDevice?.id ?? null;
}

interface ProposalCreateActionInput {
  branch_id: string;
  record: DryRunProposalRecord;
}

interface ProposalRejectActionInput {
  branch_id: string;
  proposal_id: string;
  reviewer_user_id: string;
  reason: string;
}

export const nexpilotProposalCreateAction = defineAction<
  ProposalCreateActionInput,
  DryRunProposalRecord
>({
  name: 'nexpilot.proposal.create',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  description: 'Persists a dry-run validated NexPilot proposal with full audit trail.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_proposal',
  validate(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('nexpilot.proposal.create input must be an object');
    }
    const obj = raw as Record<string, unknown>;
    const branchId = typeof obj['branch_id'] === 'string' ? obj['branch_id'].trim() : '';
    const record = obj['record'] as DryRunProposalRecord | undefined;
    if (
      !branchId ||
      !record ||
      typeof record.proposal_id !== 'string' ||
      typeof record.action_name !== 'string' ||
      record.action_name.trim().length === 0 ||
      typeof record.payload !== 'object' ||
      record.payload === null ||
      Array.isArray(record.payload)
    ) {
      throw new Error('nexpilot.proposal.create requires valid branch_id and record');
    }
    return {
      branch_id: branchId,
      record,
    };
  },
  getEntityId(input) {
    return input.record.proposal_id;
  },
  handler(ctx, input) {
    const targetAction = input.record.action_name.trim();
    if (DEVELOPER_GATED_ACTIONS.has(targetAction)) {
      throw new Error(
        'DEVELOPER_PIN_REQUIRED: plugin and module entitlement changes cannot be proposed or executed via Owner PIN proposals',
      );
    }
    if (input.record.dry_run_preview === undefined) {
      throw new Error('DRY_RUN_REQUIRED: proposal record must contain dry_run_preview');
    }
    if (!ctx.dryRun) {
      executeRegisteredAction(targetAction, input.record.payload, {
        db: ctx.db,
        actorType: 'system',
        dryRun: true,
        enforcePluginEntitlements: true,
        branchId: input.branch_id,
      });
    }
    ctx.db
      .prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        `${PROPOSAL_KEY_PREFIX}${input.record.proposal_id}`,
        input.branch_id,
        JSON.stringify(input.record),
        input.record.created_at,
      );
    return input.record;
  },
});

export const nexpilotProposalRejectAction = defineAction<
  ProposalRejectActionInput,
  DryRunProposalRecord
>({
  name: 'nexpilot.proposal.reject',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  description: 'Rejects a pending NexPilot proposal with reviewer RBAC validation and audit log.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_proposal',
  validate(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('nexpilot.proposal.reject input must be an object');
    }
    const obj = raw as Record<string, unknown>;
    const branchId = typeof obj['branch_id'] === 'string' ? obj['branch_id'].trim() : '';
    const proposalId = typeof obj['proposal_id'] === 'string' ? obj['proposal_id'].trim() : '';
    const reviewerUserId =
      typeof obj['reviewer_user_id'] === 'string' ? obj['reviewer_user_id'].trim() : '';
    const reason = typeof obj['reason'] === 'string' ? obj['reason'].trim() : '';
    if (!branchId || !proposalId || !reviewerUserId || !reason) {
      throw new Error(
        'nexpilot.proposal.reject requires non-empty branch_id, proposal_id, reviewer_user_id, and reason',
      );
    }
    return {
      branch_id: branchId,
      proposal_id: proposalId,
      reviewer_user_id: reviewerUserId,
      reason,
    };
  },
  getEntityId(input) {
    return input.proposal_id;
  },
  handler(ctx, input) {
    const { branch_id: branchId, record } = loadProposalOrThrow(ctx.db, input.proposal_id);
    if (record.status !== 'pending_approval') {
      throw new Error(
        `PROPOSAL_NOT_PENDING: '${record.proposal_id}' already has status '${record.status}'`,
      );
    }

    const nowIso = new Date().toISOString();
    const updated: DryRunProposalRecord = {
      ...record,
      status: 'rejected',
      decided_at: nowIso,
      decided_by_user_id: input.reviewer_user_id,
      decision_reason: input.reason,
    };

    ctx.db
      .prepare('UPDATE settings SET value_json = ?, updated_at = ? WHERE key = ? AND branch_id = ?')
      .run(
        JSON.stringify(updated),
        nowIso,
        `${PROPOSAL_KEY_PREFIX}${record.proposal_id}`,
        branchId,
      );

    return updated;
  },
});

/**
 * NexPilot Safe AI Proposal Gate:
 * Validates and previews a proposed write action via dry-run (rolling back all SQL changes),
 * storing only a human-readable proposal that CANNOT execute without Owner/Manager PIN approval.
 */
export function createDryRunProposal(
  db: DatabaseSync,
  input: CreateDryRunProposalInput,
): DryRunProposalRecord {
  let callerRole: string | null = null;
  if (input.actorType === 'user' && input.actorId) {
    const row = db
      .prepare(
        `SELECT r.code AS role_code
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ? AND u.is_active = 1`,
      )
      .get(input.actorId) as { role_code: string } | undefined;
    callerRole = row?.role_code ?? 'unknown';
  }
  assertProposalActionAllowed(db, input.actionName, callerRole, 'propose');
  const proposalId = `prop_${crypto.randomUUID()}`;
  const executionIdemKey = input.executionIdempotencyKey ?? `nexpilot_exec_${proposalId}`;

  const previewActorType = input.actorId ? (input.actorType ?? 'user') : (input.actorType ?? 'system');
  const resolvedDeviceId = input.deviceId ?? resolveDeviceIdForBranch(db, input.branchId);
  const prepared = prepareProposalPayloadWithStableId(input.actionName, input.payload);

  // Run dry-run validation & preview inside defineAction (automatic ROLLBACK — zero DB mutations)
  const dryRunResult = executeRegisteredAction(input.actionName, prepared.payload, {
    db,
    actorType: previewActorType,
    actorId: input.actorId ?? null,
    deviceId: resolvedDeviceId,
    dryRun: true,
    idempotencyKey: `dry_preview_${proposalId}`,
    enforcePluginEntitlements: true,
    branchId: input.branchId,
  });

  const nowIso = new Date().toISOString();
  const record: DryRunProposalRecord = {
    proposal_id: proposalId,
    branch_id: input.branchId,
    action_name: input.actionName,
    payload: prepared.payload,
    summary_ar: input.summaryAr,
    proposed_by_agent_id: input.proposedByAgentId,
    dry_run_preview: dryRunResult.data,
    preview_ids_are_ephemeral: prepared.previewIdsAreEphemeral,
    preview_id_note: prepared.previewIdNote,
    stabilized_id_field: prepared.stabilizedIdField,
    stabilized_id_value: prepared.stabilizedIdValue,
    execution_idempotency_key: executionIdemKey,
    status: 'pending_approval',
    created_at: nowIso,
    decided_at: null,
    decided_by_user_id: null,
    decision_reason: null,
    executed_audit_id: null,
    confirmed_entity_id: null,
    execution_result: null,
  };

  const canAuditAsUser = Boolean(input.actorId && resolvedDeviceId);
  const created = executeRegisteredAction(
    'nexpilot.proposal.create',
    {
      branch_id: input.branchId,
      record,
    },
    {
      db,
      actorType: canAuditAsUser ? 'user' : 'system',
      actorId: input.actorId ?? null,
      deviceId: canAuditAsUser ? resolvedDeviceId : null,
      idempotencyKey: `prop_create_${proposalId}`,
      reason: `NexPilot dry-run proposal created by ${input.proposedByAgentId}`,
      enforcePluginEntitlements: false,
      branchId: input.branchId,
    },
  );

  return created.data as DryRunProposalRecord;
}

/**
 * Approves a pending NexPilot proposal after verifying Owner/Manager role AND Argon2id PIN,
 * then executes the real write action attributed to the human approver in audit_logs.
 */
export function approveAndExecuteProposal(
  db: DatabaseSync,
  input: ApproveProposalInput,
): DryRunProposalRecord {
  const { branch_id: branchId, record } = loadProposalOrThrow(db, input.proposalId);
  if (record.status !== 'pending_approval') {
    throw new Error(
      `PROPOSAL_NOT_PENDING: '${record.proposal_id}' already has status '${record.status}'`,
    );
  }

  const approverRow = db
    .prepare(
      `SELECT u.id, u.is_active, u.branch_id, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(input.approverUserId) as unknown as
    | { id: string; is_active: number; branch_id: string | null; role_code: string }
    | undefined;

  if (!approverRow || approverRow.is_active !== 1) {
    throw new Error(`APPROVER_NOT_FOUND_OR_INACTIVE: '${input.approverUserId}'`);
  }
  if (approverRow.role_code !== 'owner' && approverRow.role_code !== 'manager') {
    throw new Error(
      `APPROVER_ROLE_FORBIDDEN: only owner or manager may approve AI proposals (got '${approverRow.role_code}')`,
    );
  }
  if (
    approverRow.role_code === 'manager' &&
    approverRow.branch_id &&
    approverRow.branch_id !== branchId
  ) {
    throw new Error(
      `CROSS_BRANCH_DENIED: manager '${approverRow.id}' cannot approve proposal for branch '${branchId}'`,
    );
  }
  assertProposalActionAllowed(db, record.action_name, approverRow.role_code, 'approve');

  // Enforce real Argon2id PIN + progressive lockout through Kernel auth action
  const pinCheck = executeRegisteredAction(
    'core.auth.verifyPin',
    {
      user_id: input.approverUserId,
      pin_code: input.approverPin,
      device_id: input.deviceId,
    },
    {
      db,
      actorType: 'system',
      deviceId: input.deviceId,
      idempotencyKey: `pin_check_${record.proposal_id}_${crypto.randomUUID()}`,
    },
  );
  const pinData = pinCheck.data as { authenticated: boolean; locked_until?: string | null };
  if (!pinData.authenticated) {
    throw new Error('APPROVER_PIN_INVALID: proposal execution denied due to wrong PIN');
  }

  // Execute the real write action strictly as the human approver
  const execResult = executeRegisteredAction(record.action_name, record.payload, {
    db,
    actorType: 'user',
    actorId: input.approverUserId,
    deviceId: input.deviceId,
    idempotencyKey: record.execution_idempotency_key,
    reason: input.reason ?? `Approved NexPilot proposal ${record.proposal_id}`,
    enforcePluginEntitlements: true,
    branchId,
  });

  const nowIso = new Date().toISOString();
  const confirmedEntityId = extractConfirmedEntityId(execResult.data);
  const updated: DryRunProposalRecord = {
    ...record,
    status: 'executed',
    decided_at: nowIso,
    decided_by_user_id: input.approverUserId,
    decision_reason: input.reason ?? null,
    executed_audit_id: execResult.auditId,
    confirmed_entity_id: confirmedEntityId,
    execution_result: execResult.data,
  };

  db.prepare('UPDATE settings SET value_json = ?, updated_at = ? WHERE key = ? AND branch_id = ?').run(
    JSON.stringify(updated),
    nowIso,
    `${PROPOSAL_KEY_PREFIX}${record.proposal_id}`,
    branchId,
  );

  return updated;
}

/**
 * Rejects a pending NexPilot proposal after verifying Owner/Manager role,
 * recording the rejection in audit_logs via defineAction.
 */
export function rejectProposal(
  db: DatabaseSync,
  input: RejectProposalInput,
): DryRunProposalRecord {
  const { branch_id: branchId, record } = loadProposalOrThrow(db, input.proposalId);
  if (record.status !== 'pending_approval') {
    throw new Error(
      `PROPOSAL_NOT_PENDING: '${record.proposal_id}' already has status '${record.status}'`,
    );
  }

  const reviewerRow = db
    .prepare(
      `SELECT u.id, u.is_active, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(input.reviewerUserId) as unknown as
    | { id: string; is_active: number; role_code: string }
    | undefined;

  if (!reviewerRow || reviewerRow.is_active !== 1) {
    throw new Error(`REVIEWER_NOT_FOUND_OR_INACTIVE: '${input.reviewerUserId}'`);
  }
  if (reviewerRow.role_code !== 'owner' && reviewerRow.role_code !== 'manager') {
    throw new Error(
      `REVIEWER_ROLE_FORBIDDEN: only owner or manager may reject AI proposals (got '${reviewerRow.role_code}')`,
    );
  }

  const resolvedDeviceId = input.deviceId ?? resolveDeviceIdForBranch(db, branchId);
  const res = executeRegisteredAction(
    'nexpilot.proposal.reject',
    {
      branch_id: branchId,
      proposal_id: input.proposalId,
      reviewer_user_id: input.reviewerUserId,
      reason: input.reason,
    },
    {
      db,
      actorType: resolvedDeviceId ? 'user' : 'system',
      actorId: input.reviewerUserId,
      deviceId: resolvedDeviceId,
      idempotencyKey: `prop_reject_${input.proposalId}_${crypto.randomUUID()}`,
      reason: input.reason,
      enforcePluginEntitlements: false,
      branchId,
    },
  );

  return res.data as DryRunProposalRecord;
}

export function listProposals(
  db: DatabaseSync,
  options?: { branchId?: string; status?: DryRunProposalStatus },
): DryRunProposalRecord[] {
  const rows = options?.branchId
    ? (db
        .prepare(
          `SELECT value_json FROM settings
           WHERE branch_id = ? AND key LIKE 'nexpilot_proposal:%'
           ORDER BY updated_at DESC`,
        )
        .all(options.branchId) as unknown as Array<{ value_json: string }>)
    : (db
        .prepare(
          `SELECT value_json FROM settings
           WHERE key LIKE 'nexpilot_proposal:%'
           ORDER BY updated_at DESC`,
        )
        .all() as unknown as Array<{ value_json: string }>);

  const parsed = rows.map((r) => JSON.parse(r.value_json) as DryRunProposalRecord);
  return options?.status ? parsed.filter((p) => p.status === options.status) : parsed;
}
