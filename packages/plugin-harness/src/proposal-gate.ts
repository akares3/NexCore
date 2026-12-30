import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  defineAction,
  executeRegisteredAction,
  extractConfirmedEntityId,
  hasDelegatedCapability,
  prepareProposalPayloadWithStableId,
  resolveBranchDeviceId,
  type Phase13DelegatableCapability,
} from '@nexcore/core';
import type { DryRunProposalRecord, DryRunProposalStatus } from './types.js';
import { resolveUserNexPilotPolicy } from './nexpilot-policy.js';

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
const OWNER_OR_DELEGATED_PROPOSAL_ACTIONS: Readonly<Record<string, Phase13DelegatableCapability>> = {
  'accounting.openingBalance.set': 'erp.opening.balance',
  'custody.ownerFinancing.record': 'erp.owner.financing',
};
const BLOCKED_PROPOSAL_ACTIONS: ReadonlySet<string> = new Set([
  'pos.shift.closeBlind',
  'pos.shift.closeWithExceptions',
]);
const OWNER_APPROVAL_FINANCIAL_ACTIONS: Readonly<Record<string, Phase13DelegatableCapability>> = {
  'accounting.journal.post': 'erp.fiscal.manage',
  'accounting.safe.transfer': 'erp.payment.entry',
};

function resolvePreviewHumanActorId(db: DatabaseSync, preferredActorId?: string | null): string {
  if (preferredActorId && preferredActorId.trim().length > 0) {
    return preferredActorId.trim();
  }
  const ownerRow = db
    .prepare(
      `SELECT u.id
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE r.code = 'owner' AND u.is_active = 1
       ORDER BY u.rowid ASC
       LIMIT 1`,
    )
    .get() as { id: string } | undefined;
  return ownerRow?.id ?? 'user_owner_default';
}

const SENSITIVE_PIN_FIELDS: ReadonlySet<string> = new Set([
  'owner_pin',
  'approver_pin',
  'pin_code',
  'developer_pin',
  'password',
]);

function assertNoPlaintextPinInPayload(value: unknown, pathLabel = 'payload'): void {
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoPlaintextPinInPayload(value[i], `${pathLabel}[${String(i)}]`);
    }
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const [key, val] of Object.entries(obj)) {
    const hasCredentialValue =
      typeof val === 'string'
        ? val.trim().length > 0
        : typeof val === 'number' || typeof val === 'boolean' || (val !== undefined && val !== null);
    if (SENSITIVE_PIN_FIELDS.has(key.toLowerCase()) && hasCredentialValue) {
      throw new Error(
        `OWNER_PIN_REQUIRED: plaintext credential field '${key}' is forbidden inside proposal ${pathLabel}; enter PIN only at approval time`,
      );
    }
    assertNoPlaintextPinInPayload(val, `${pathLabel}.${key}`);
  }
}

function assertProposalActionAllowed(
  db: DatabaseSync,
  actionName: string,
  roleCode: string | null,
  phase: 'propose' | 'approve',
  actorUserId: string | null,
  payload?: Record<string, unknown>,
): void {
  const trimmed = actionName.trim();
  if (DEVELOPER_GATED_ACTIONS.has(trimmed)) {
    throw new Error(
      'DEVELOPER_PIN_REQUIRED: plugin and module entitlement changes cannot be proposed or executed via Owner PIN proposals',
    );
  }
  if (trimmed === 'custody.wallet.create' && payload) {
    const rawOpening = payload['opening_balance_piasters'];
    const parsedOpening =
      typeof rawOpening === 'number'
        ? rawOpening
        : typeof rawOpening === 'string' && rawOpening.trim().length > 0
          ? Number(rawOpening)
          : 0;
    if (Number.isFinite(parsedOpening) && parsedOpening !== 0) {
      if (roleCode === 'owner') {
        return;
      }
      const hasOpeningDelegation =
        actorUserId !== null &&
        (hasDelegatedCapability(db, actorUserId, 'erp.opening.balance') ||
          hasDelegatedCapability(db, actorUserId, 'erp.fiscal.manage'));
      const hasApproveEligibility =
        phase !== 'approve' ||
        roleCode === 'manager' ||
        (actorUserId !== null && hasDelegatedCapability(db, actorUserId, 'nexpilot.proposal.approve'));
      if (hasOpeningDelegation && hasApproveEligibility) {
        return;
      }
      throw new Error(
        `OWNER_PIN_REQUIRED: RBAC_DENIED (OPENING_BALANCE_DIRECT_ONLY) — '${trimmed}' with opening balance requires owner role or explicit owner delegation 'erp.opening.balance'`,
      );
    }
  }
  const ownerDelegatedCap = OWNER_OR_DELEGATED_PROPOSAL_ACTIONS[trimmed];
  if (ownerDelegatedCap) {
    if (roleCode === 'owner') {
      return;
    }
    const hasActionDelegation =
      actorUserId !== null && hasDelegatedCapability(db, actorUserId, ownerDelegatedCap);
    const hasApproveEligibility =
      phase !== 'approve' ||
      roleCode === 'manager' ||
      (actorUserId !== null && hasDelegatedCapability(db, actorUserId, 'nexpilot.proposal.approve'));
    if (hasActionDelegation && hasApproveEligibility) {
      return;
    }
    throw new Error(
      `OWNER_PIN_REQUIRED: RBAC_DENIED (OPENING_BALANCE_DIRECT_ONLY) — '${trimmed}' requires owner role or explicit owner delegation '${ownerDelegatedCap}'`,
    );
  }
  if (BLOCKED_PROPOSAL_ACTIONS.has(trimmed)) {
    throw new Error(
      `PROPOSAL_ACTION_FORBIDDEN: '${trimmed}' requires direct human cashier/manager verification and cannot be proposed by AI`,
    );
  }
  const financialCap = OWNER_APPROVAL_FINANCIAL_ACTIONS[trimmed];
  if (financialCap) {
    const hasFinancialDelegation =
      actorUserId !== null && hasDelegatedCapability(db, actorUserId, financialCap);
    if (
      phase === 'propose' &&
      roleCode !== null &&
      roleCode !== 'owner' &&
      roleCode !== 'accountant' &&
      !hasFinancialDelegation
    ) {
      throw new Error(
        `RBAC_DENIED: role '${roleCode}' cannot propose sensitive accounting action '${trimmed}'`,
      );
    }
    const canApproveFinancial =
      roleCode === 'owner' ||
      (hasFinancialDelegation &&
        (roleCode === 'manager' ||
          (actorUserId !== null &&
            hasDelegatedCapability(db, actorUserId, 'nexpilot.proposal.approve'))));
    if (phase === 'approve' && !canApproveFinancial) {
      throw new Error(
        `APPROVER_ROLE_FORBIDDEN: only owner or delegated user may approve sensitive accounting action '${trimmed}' (got '${roleCode ?? 'unknown'}')`,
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
  additionalPermissionCodes: ['nexpilot.proposal.approve'],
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
    let callerRole: string | null = null;
    if (ctx.actorType === 'user' && ctx.actorId) {
      const row = ctx.db
        .prepare(
          `SELECT r.code AS role_code
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ? AND u.is_active = 1`,
        )
        .get(ctx.actorId) as { role_code: string } | undefined;
      callerRole = row?.role_code ?? 'unknown';
    }
    const proposalSubjectId = ctx.subjectUserId ?? (ctx.actorType === 'user' ? ctx.actorId : null);
    if (proposalSubjectId) {
      try {
        const policy = resolveUserNexPilotPolicy(ctx.db, proposalSubjectId);
        if (policy.role_code !== 'owner' && policy.access_level !== 'read_and_propose') {
          throw new Error(
            `RBAC_DENIED: NEXPILOT_PROPOSAL_ACCESS_DENIED — user '${proposalSubjectId}' is restricted to read_only NexPilot access`,
          );
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.message.includes('NEXPILOT_PROPOSAL_ACCESS_DENIED')) {
          throw err;
        }
      }
    }
    assertNoPlaintextPinInPayload(input.record.payload);
    assertProposalActionAllowed(
      ctx.db,
      targetAction,
      callerRole,
      'propose',
      ctx.actorType === 'user' ? ctx.actorId : null,
      input.record.payload,
    );
    if (input.record.dry_run_preview === undefined) {
      throw new Error('DRY_RUN_REQUIRED: proposal record must contain dry_run_preview');
    }
    if (!ctx.dryRun) {
      const previewActorId = resolvePreviewHumanActorId(
        ctx.db,
        ctx.subjectUserId ?? (ctx.actorType === 'user' ? ctx.actorId : null),
      );
      executeRegisteredAction(targetAction, input.record.payload, {
        db: ctx.db,
        actorType: 'user',
        actorId: previewActorId,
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
  additionalPermissionCodes: ['nexpilot.proposal.approve'],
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
  if (input.actorId) {
    try {
      const policy = resolveUserNexPilotPolicy(db, input.actorId);
      if (policy.role_code !== 'owner' && policy.access_level !== 'read_and_propose') {
        throw new Error(
          `RBAC_DENIED: NEXPILOT_PROPOSAL_ACCESS_DENIED — user '${input.actorId}' is restricted to read_only NexPilot access`,
        );
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes('NEXPILOT_PROPOSAL_ACCESS_DENIED')) {
        throw err;
      }
    }
  }
  assertNoPlaintextPinInPayload(input.payload);
  assertProposalActionAllowed(
    db,
    input.actionName,
    callerRole,
    'propose',
    input.actorType === 'user' ? (input.actorId ?? null) : null,
    input.payload,
  );
  const proposalId = `prop_${crypto.randomUUID()}`;
  const executionIdemKey = input.executionIdempotencyKey ?? `nexpilot_exec_${proposalId}`;

  const previewHumanId = resolvePreviewHumanActorId(db, input.actorId);
  const previewActorType = input.actorType === 'ai_agent' ? 'ai_agent' : 'user';
  const resolvedDeviceId = input.deviceId ?? (resolveBranchDeviceId(db, input.branchId, '') || null);
  const prepared = prepareProposalPayloadWithStableId(input.actionName, input.payload);

  // Run dry-run validation & preview inside defineAction (never actorType: 'system')
  const dryRunResult = executeRegisteredAction(input.actionName, prepared.payload, {
    db,
    actorType: previewActorType,
    actorId: input.actorId ?? previewHumanId,
    subjectUserId: previewActorType === 'ai_agent' ? previewHumanId : undefined,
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
  const canApproveProposal =
    approverRow.role_code === 'owner' ||
    approverRow.role_code === 'manager' ||
    hasDelegatedCapability(db, approverRow.id, 'nexpilot.proposal.approve');
  if (!canApproveProposal) {
    throw new Error(
      `APPROVER_ROLE_FORBIDDEN: only owner, manager, or delegated user may approve AI proposals (got '${approverRow.role_code}')`,
    );
  }
  if (
    approverRow.role_code !== 'owner' &&
    approverRow.branch_id &&
    approverRow.branch_id !== branchId
  ) {
    throw new Error(
      `CROSS_BRANCH_DENIED: user '${approverRow.id}' cannot approve proposal for branch '${branchId}'`,
    );
  }
  assertProposalActionAllowed(
    db,
    record.action_name,
    approverRow.role_code,
    'approve',
    approverRow.id,
    record.payload,
  );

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

  // Inject live verified PIN only in memory for actions that enforce live PIN checks (never persisted).
  const executionPayload =
    record.action_name === 'custody.ownerFinancing.record' ||
    record.action_name === 'custody.wallet.create'
      ? { ...record.payload, owner_pin: input.approverPin }
      : record.payload;

  // Execute the real write action strictly as the human approver
  const execResult = executeRegisteredAction(record.action_name, executionPayload, {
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
      `SELECT u.id, u.is_active, u.branch_id, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(input.reviewerUserId) as unknown as
    | { id: string; is_active: number; branch_id: string | null; role_code: string }
    | undefined;

  if (!reviewerRow || reviewerRow.is_active !== 1) {
    throw new Error(`REVIEWER_NOT_FOUND_OR_INACTIVE: '${input.reviewerUserId}'`);
  }
  const canReviewProposal =
    reviewerRow.role_code === 'owner' ||
    reviewerRow.role_code === 'manager' ||
    hasDelegatedCapability(db, reviewerRow.id, 'nexpilot.proposal.approve');
  if (!canReviewProposal) {
    throw new Error(
      `REVIEWER_ROLE_FORBIDDEN: only owner, manager, or delegated user may reject AI proposals (got '${reviewerRow.role_code}')`,
    );
  }
  if (
    reviewerRow.role_code !== 'owner' &&
    reviewerRow.branch_id &&
    reviewerRow.branch_id !== branchId
  ) {
    throw new Error(
      `CROSS_BRANCH_DENIED: user '${reviewerRow.id}' cannot reject proposal for branch '${branchId}'`,
    );
  }

  const resolvedDeviceId = input.deviceId ?? (resolveBranchDeviceId(db, branchId, '') || null);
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

export const nexpilotProposalProposeAction = defineAction<
  {
    branch_id: string;
    action_name: string;
    payload: Record<string, unknown>;
    summary_ar: string;
    proposed_by_agent_id?: string;
  },
  DryRunProposalRecord
>({
  name: 'nexpilot.proposal.propose',
  module: 'pilot',
  permissionCode: 'core.rbac.override',
  additionalPermissionCodes: ['accounting.reports.read', 'core.audit.read'],
  description:
    'Creates a dry-run validated AI proposal awaiting human Owner/Manager PIN confirmation.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'nexpilot_proposal',
  inputSchema: {
    type: 'object',
    properties: {
      branch_id: { type: 'string', description: 'Branch ID for proposal scope.' },
      action_name: { type: 'string', description: 'Target registered action name to preview and propose.' },
      payload: { type: 'object', description: 'Action input payload object.' },
      summary_ar: { type: 'string', description: 'Concise Arabic summary for the human approver.' },
      proposed_by_agent_id: { type: 'string', description: 'Optional proposing agent identifier.' },
    },
    required: ['branch_id', 'action_name', 'payload', 'summary_ar'],
    additionalProperties: false,
  },
  validate(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('nexpilot.proposal.propose input must be an object');
    }
    const obj = raw as Record<string, unknown>;
    const branchId = typeof obj['branch_id'] === 'string' ? obj['branch_id'].trim() : '';
    const actionName = typeof obj['action_name'] === 'string' ? obj['action_name'].trim() : '';
    const summaryAr = typeof obj['summary_ar'] === 'string' ? obj['summary_ar'].trim() : '';
    const payload = obj['payload'];
    if (
      !branchId ||
      !actionName ||
      !summaryAr ||
      typeof payload !== 'object' ||
      payload === null ||
      Array.isArray(payload)
    ) {
      throw new Error(
        'nexpilot.proposal.propose requires branch_id, action_name, summary_ar, and object payload',
      );
    }
    const agentId =
      typeof obj['proposed_by_agent_id'] === 'string' && obj['proposed_by_agent_id'].trim()
        ? obj['proposed_by_agent_id'].trim()
        : 'nexpilot_agent';
    return {
      branch_id: branchId,
      action_name: actionName,
      payload: payload as Record<string, unknown>,
      summary_ar: summaryAr,
      proposed_by_agent_id: agentId,
    };
  },
  getEntityId(input) {
    return `${input.branch_id}:${input.action_name}`;
  },
  handler(ctx, input) {
    const actorUserId =
      ctx.actorType === 'user'
        ? (ctx.actorId ?? resolvePreviewHumanActorId(ctx.db, null))
        : (ctx.subjectUserId ?? ctx.actorId ?? resolvePreviewHumanActorId(ctx.db, null));
    if (ctx.dryRun) {
      const res = executeRegisteredAction(input.action_name, input.payload, {
        db: ctx.db,
        actorType: 'user',
        actorId: actorUserId,
        deviceId: ctx.deviceId,
        dryRun: true,
        enforcePluginEntitlements: true,
        branchId: input.branch_id,
      });
      return {
        proposal_id: `prop_dry_${crypto.randomUUID()}`,
        branch_id: input.branch_id,
        action_name: input.action_name,
        payload: input.payload,
        summary_ar: input.summary_ar,
        proposed_by_agent_id: input.proposed_by_agent_id ?? 'nexpilot_agent',
        dry_run_preview: res.data,
        preview_ids_are_ephemeral: false,
        execution_idempotency_key: `dry_${ctx.idempotencyKey}`,
        status: 'pending_approval',
        created_at: new Date().toISOString(),
        decided_at: null,
        decided_by_user_id: null,
        decision_reason: null,
        executed_audit_id: null,
        confirmed_entity_id: null,
        execution_result: null,
      };
    }
    return createDryRunProposal(ctx.db, {
      branchId: input.branch_id,
      actionName: input.action_name,
      payload: input.payload,
      proposedByAgentId: input.proposed_by_agent_id ?? 'nexpilot_agent',
      summaryAr: input.summary_ar,
      actorType: ctx.actorType,
      actorId: actorUserId,
      deviceId: ctx.deviceId ?? undefined,
    });
  },
});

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
