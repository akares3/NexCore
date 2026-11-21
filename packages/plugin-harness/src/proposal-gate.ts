import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { executeRegisteredAction } from '@nexcore/core';
import type { DryRunProposalRecord, DryRunProposalStatus } from './types.js';

export interface CreateDryRunProposalInput {
  branchId: string;
  actionName: string;
  payload: Record<string, unknown>;
  proposedByAgentId: string;
  summaryAr: string;
  executionIdempotencyKey?: string;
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
}

const PROPOSAL_KEY_PREFIX = 'nexpilot_proposal:';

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

/**
 * NexPilot Safe AI Proposal Gate:
 * Validates and previews a proposed write action via dry-run (rolling back all SQL changes),
 * storing only a human-readable proposal that CANNOT execute without Owner/Manager PIN approval.
 */
export function createDryRunProposal(
  db: DatabaseSync,
  input: CreateDryRunProposalInput,
): DryRunProposalRecord {
  const proposalId = `prop_${crypto.randomUUID()}`;
  const executionIdemKey = input.executionIdempotencyKey ?? `nexpilot_exec_${proposalId}`;

  // Run dry-run validation & preview inside defineAction (automatic ROLLBACK — zero DB mutations)
  const dryRunResult = executeRegisteredAction(input.actionName, input.payload, {
    db,
    actorType: 'system',
    dryRun: true,
    idempotencyKey: `dry_preview_${proposalId}`,
  });

  const nowIso = new Date().toISOString();
  const record: DryRunProposalRecord = {
    proposal_id: proposalId,
    branch_id: input.branchId,
    action_name: input.actionName,
    payload: input.payload,
    summary_ar: input.summaryAr,
    proposed_by_agent_id: input.proposedByAgentId,
    dry_run_preview: dryRunResult.data,
    execution_idempotency_key: executionIdemKey,
    status: 'pending_approval',
    created_at: nowIso,
    decided_at: null,
    decided_by_user_id: null,
    decision_reason: null,
    executed_audit_id: null,
    execution_result: null,
  };

  db.prepare(
    `INSERT INTO settings (key, branch_id, value_json, updated_at)
     VALUES (?, ?, ?, ?)`,
  ).run(`${PROPOSAL_KEY_PREFIX}${proposalId}`, input.branchId, JSON.stringify(record), nowIso);

  return record;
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
      `SELECT u.id, u.is_active, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(input.approverUserId) as unknown as
    | { id: string; is_active: number; role_code: string }
    | undefined;

  if (!approverRow || approverRow.is_active !== 1) {
    throw new Error(`APPROVER_NOT_FOUND_OR_INACTIVE: '${input.approverUserId}'`);
  }
  if (approverRow.role_code !== 'owner' && approverRow.role_code !== 'manager') {
    throw new Error(
      `APPROVER_ROLE_FORBIDDEN: only owner or manager may approve AI proposals (got '${approverRow.role_code}')`,
    );
  }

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
      idempotencyKey: `pin_check_${record.proposal_id}_${Date.now()}`,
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
  });

  const nowIso = new Date().toISOString();
  const updated: DryRunProposalRecord = {
    ...record,
    status: 'executed',
    decided_at: nowIso,
    decided_by_user_id: input.approverUserId,
    decision_reason: input.reason ?? null,
    executed_audit_id: execResult.auditId,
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

  const nowIso = new Date().toISOString();
  const updated: DryRunProposalRecord = {
    ...record,
    status: 'rejected',
    decided_at: nowIso,
    decided_by_user_id: input.reviewerUserId,
    decision_reason: input.reason,
  };

  db.prepare('UPDATE settings SET value_json = ?, updated_at = ? WHERE key = ? AND branch_id = ?').run(
    JSON.stringify(updated),
    nowIso,
    `${PROPOSAL_KEY_PREFIX}${record.proposal_id}`,
    branchId,
  );

  return updated;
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
