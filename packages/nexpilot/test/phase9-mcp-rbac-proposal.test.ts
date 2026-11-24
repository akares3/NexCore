import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  coreMcpTokenIssueAction,
  coreUserCreateAction,
  createMcpHttpServer,
  type JsonRpcResponseObject,
} from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import { approveAndExecuteProposal, listProposals } from '@nexcore/plugin-harness';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 9 / P9-T06: AI Read-Only Enforcement (403) & Dry-Run -> Owner PIN Execution Cycle', () => {
  it('blocks direct ai_agent writes with 403 RBAC_DENIED, creates rolled-back Dry-Run proposals, and executes only after Owner PIN as user actor', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p9-t06-'));
    tempDirs.push(dir);
    const db = openDatabase({ dbPath: path.join(dir, 'mcp-proposal-cycle.sqlite') });

    try {
      applySchemaAndSeeds(db);

      // Seed an owner user with real Argon2id PIN '4321'
      coreUserCreateAction.execute(
        {
          id: 'user_owner_pin_test',
          organization_id: 'org_default',
          branch_id: 'branch_br1',
          name: 'المالك المعتمد',
          role_id: 'role_owner',
          pin_code: '4321',
        },
        { db, actorType: 'system' },
      );

      // Issue branch-scoped MCP token
      const issued = coreMcpTokenIssueAction.execute(
        {
          branch_id: 'branch_br1',
          ttl_hours: 4,
          issued_by_user_id: 'user_owner_pin_test',
        },
        { db, actorType: 'user', actorId: 'user_owner_pin_test', deviceId: 'device_srv_br1' },
      );

      const server = createMcpHttpServer({
        host: '127.0.0.1',
        port: 0,
        token: 'static-unused',
        db,
      });

      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });

      try {
        const addr = server.address();
        if (!addr || typeof addr === 'string') throw new Error('Expected port');
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        // 1. Direct write over REST /tools/call MUST fail with 403 RBAC_DENIED
        const restWriteRes = await fetch(`${baseUrl}/tools/call`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${issued.data.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: 'core.branch.create',
            arguments: {
              organization_id: 'org_default',
              code: 'BR_HACK_REST',
              name: 'فرع غير مصرح',
              is_local_server: 0,
            },
          }),
        });
        expect(restWriteRes.status).toBe(403);
        const restErr = (await restWriteRes.json()) as { error: string };
        expect(restErr.error).toContain('RBAC_DENIED');

        // 2. Direct write over JSON-RPC 2.0 /mcp MUST fail with -32003 / 403 RBAC_DENIED
        const rpcWriteRes = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${issued.data.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'w1',
            method: 'tools/call',
            params: {
              name: 'core.branch.create',
              arguments: {
                organization_id: 'org_default',
                code: 'BR_HACK_RPC',
                name: 'فرع غير مصرح عبر JSON-RPC',
                is_local_server: 0,
              },
            },
          }),
        });
        expect(rpcWriteRes.status).toBe(200);
        const rpcWriteJson = (await rpcWriteRes.json()) as JsonRpcResponseObject;
        expect(rpcWriteJson.error?.code).toBe(-32003);
        expect(rpcWriteJson.error?.message).toContain('RBAC_DENIED');
        expect((rpcWriteJson.error?.data as { httpStatus: number })?.httpStatus).toBe(403);

        // Verify NO unauthorized branch exists in SQLite
        const beforeBranches = db
          .prepare("SELECT COUNT(*) AS cnt FROM branches WHERE code LIKE 'BR_HACK_%'")
          .get() as { cnt: number };
        expect(beforeBranches.cnt).toBe(0);

        // 2b. Attempting to propose Developer-PIN-gated plugin/module toggle over MCP MUST fail
        for (const gatedAction of ['core.plugin.toggle', 'core.module.toggle'] as const) {
          const gatedRes = await fetch(`${baseUrl}/mcp`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${issued.data.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: `gated_${gatedAction}`,
              method: 'tools/call',
              params: {
                name: 'nexpilot.proposal.create',
                arguments: {
                  branch_id: 'branch_br1',
                  action_name: gatedAction,
                  summary_ar: 'محاولة تفعيل إضافة بدون PIN المطور',
                  payload: { branch_id: 'branch_br1', is_enabled: 1 },
                },
              },
            }),
          });
          expect(gatedRes.status).toBe(200);
          const gatedJson = (await gatedRes.json()) as JsonRpcResponseObject;
          expect(gatedJson.error?.code).toBe(-32003);
          expect(gatedJson.error?.message).toContain('DEVELOPER_PIN_REQUIRED');
        }

        // 3. Propose write cleanly via nexpilot.proposal.propose (Dry-Run + ROLLBACK)
        const proposeRes = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${issued.data.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'p1',
            method: 'tools/call',
            params: {
              name: 'nexpilot.proposal.propose',
              arguments: {
                branch_id: 'branch_br1',
                action_name: 'core.branch.create',
                summary_ar: 'اقتراح فتح فرع جديد بالتجمع الخامس',
                payload: {
                  organization_id: 'org_default',
                  code: 'BR_TAGAMMOA',
                  name: 'فرع التجمع الخامس',
                  is_local_server: 0,
                },
              },
            },
          }),
        });
        expect(proposeRes.status).toBe(200);
        const proposeJson = (await proposeRes.json()) as JsonRpcResponseObject;
        expect(proposeJson.error).toBeUndefined();
        const proposal = (
          proposeJson.result as { structuredContent: { proposal_id: string; status: string } }
        ).structuredContent;
        expect(proposal.proposal_id).toMatch(/^prop_/);
        expect(proposal.status).toBe('pending_approval');

        // Proposal dry-run MUST have rolled back -> branch BR_TAGAMMOA does NOT exist yet!
        const duringPending = db
          .prepare("SELECT id FROM branches WHERE code = 'BR_TAGAMMOA'")
          .get();
        expect(duringPending).toBeUndefined();

        const pendingList = listProposals(db, { branchId: 'branch_br1', status: 'pending_approval' });
        expect(pendingList.some((p) => p.proposal_id === proposal.proposal_id)).toBe(true);

        // 4. Attempting approval with WRONG Owner PIN must fail cleanly
        expect(() => {
          approveAndExecuteProposal(db, {
            proposalId: proposal.proposal_id,
            approverUserId: 'user_owner_pin_test',
            approverPin: '9999',
            deviceId: 'device_srv_br1',
          });
        }).toThrow(/APPROVER_PIN_INVALID/);

        // 5. Approve with VALID Owner PIN -> executes real write as actor_type = 'user'!
        const approved = approveAndExecuteProposal(db, {
          proposalId: proposal.proposal_id,
          approverUserId: 'user_owner_pin_test',
          approverPin: '4321',
          deviceId: 'device_srv_br1',
          reason: 'موافق عليه من المالك',
        });
        expect(approved.status).toBe('executed');
        expect(approved.executed_audit_id).toBeTruthy();

        // Branch now exists in DB
        const createdBranch = db
          .prepare("SELECT id, name FROM branches WHERE code = 'BR_TAGAMMOA'")
          .get() as { id: string; name: string } | undefined;
        expect(createdBranch?.name).toBe('فرع التجمع الخامس');

        // Critical audit check: executed action MUST carry actor_type = 'user', NOT 'ai_agent'!
        const auditRow = db
          .prepare('SELECT actor_type, actor_id, action_name FROM audit_logs WHERE id = ?')
          .get(approved.executed_audit_id as string) as {
          actor_type: string;
          actor_id: string;
          action_name: string;
        };
        expect(auditRow.actor_type).toBe('user');
        expect(auditRow.actor_id).toBe('user_owner_pin_test');
        expect(auditRow.action_name).toBe('core.branch.create');
      } finally {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }
    } finally {
      db.close();
    }
  });
});
