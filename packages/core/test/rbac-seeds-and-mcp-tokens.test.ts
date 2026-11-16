import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  coreAuditListAction,
  coreBranchCreateAction,
  coreMcpTokenIssueAction,
  coreMcpTokenRevokeAction,
  coreUserCreateAction,
  createMcpHttpServer,
  systemPingAction,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p1-t02-'));
  tempDirs.push(dir);
  return path.join(dir, filename);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 1 RBAC Seeds, ai_agent Read-Only Enforcement & MCP Tokens', () => {
  it('P1-T02: seeds all 7 roles, 66 permissions, tax policy, enforces ai_agent read-only, and validates revocable mcp_tokens', async () => {
    const db = openDatabase({ dbPath: createTempDbPath('p1-t02.db') });
    try {
      applySchemaAndSeeds(db);

      const roleCounts = db
        .prepare(
          `SELECT r.code AS role_code, COUNT(rp.permission_code) AS perm_count
           FROM roles r
           LEFT JOIN role_permissions rp ON rp.role_id = r.id
           GROUP BY r.id, r.code`,
        )
        .all() as Array<{ role_code: string; perm_count: number }>;

      expect(roleCounts).toHaveLength(7);
      for (const rc of roleCounts) {
        expect(rc.perm_count).toBeGreaterThan(0);
      }

      const permTotal = db
        .prepare('SELECT COUNT(*) AS cnt FROM permissions')
        .get() as { cnt: number };
      expect(permTotal.cnt).toBe(66);

      const taxPolicy = db
        .prepare(
          'SELECT tax_rate_bps, service_charge_bps FROM branch_tax_policies WHERE id = ?',
        )
        .get('tax_policy_br1_v1') as { tax_rate_bps: number; service_charge_bps: number } | undefined;
      expect(taxPolicy?.tax_rate_bps).toBe(1400);
      expect(taxPolicy?.service_charge_bps).toBe(1200);

      // Create an ai_agent user
      coreUserCreateAction.execute(
        {
          id: 'usr_ai_p1',
          organization_id: 'org_default',
          branch_id: 'branch_br1',
          name: 'Read-Only AI Agent',
          role_id: 'role_ai_agent',
          pin_code: '9090',
        },
        { db, actorType: 'system' },
      );

      // ai_agent CAN invoke read-only actions
      const pingAsAi = systemPingAction.execute(
        { message: 'ai-health-check' },
        { db, actorType: 'ai_agent', actorId: 'usr_ai_p1' },
      );
      expect(pingAsAi.ok).toBe(true);

      const auditReadAsAi = coreAuditListAction.execute(
        {},
        { db, actorType: 'ai_agent', actorId: 'usr_ai_p1' },
      );
      expect(auditReadAsAi.ok).toBe(true);

      // ai_agent MUST be rejected on write actions (via actorType='ai_agent' or user role_ai_agent)
      expect(() => {
        coreBranchCreateAction.execute(
          {
            organization_id: 'org_default',
            code: 'BR_AI_FAIL',
            name: 'Forbidden Branch',
            is_local_server: 0,
          },
          { db, actorType: 'ai_agent', actorId: 'usr_ai_p1' },
        );
      }).toThrow(/RBAC_DENIED/);

      expect(() => {
        coreBranchCreateAction.execute(
          {
            organization_id: 'org_default',
            code: 'BR_AI_FAIL2',
            name: 'Forbidden Branch 2',
            is_local_server: 0,
          },
          { db, actorType: 'user', actorId: 'usr_ai_p1', deviceId: 'device_srv_br1' },
        );
      }).toThrow(/RBAC_DENIED/);

      // Issue and revoke revocable MCP token
      const issued = coreMcpTokenIssueAction.execute(
        { branch_id: 'branch_br1', ttl_hours: 4, issued_by_user_id: 'user_owner_default' },
        { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
      );
      expect(issued.data.token.startsWith('nxm_')).toBe(true);

      const server = createMcpHttpServer({
        host: '127.0.0.1',
        port: 0,
        token: 'static-admin-token',
        db,
      });

      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });

      try {
        const address = server.address();
        if (!address || typeof address === 'string') {
          throw new Error('Expected TCP port');
        }
        const baseUrl = `http://127.0.0.1:${address.port}`;

        const validListRes = await fetch(`${baseUrl}/tools/list`, {
          headers: { Authorization: `Bearer ${issued.data.token}` },
        });
        expect(validListRes.status).toBe(200);

        // Attempt write via MCP call must return 403 RBAC_DENIED
        const writeCallRes = await fetch(`${baseUrl}/tools/call`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${issued.data.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: 'core.branch.create',
            arguments: {
              organization_id: 'org_default',
              code: 'BR_MCP_DENIED',
              name: 'Denied',
              is_local_server: 0,
            },
          }),
        });
        expect(writeCallRes.status).toBe(403);

        // Revoke token and confirm immediate 401
        coreMcpTokenRevokeAction.execute(
          { token_id: issued.data.token_id, reason: 'Security rotation test' },
          { db, actorType: 'user', actorId: 'user_owner_default', deviceId: 'device_srv_br1' },
        );

        const revokedRes = await fetch(`${baseUrl}/tools/list`, {
          headers: { Authorization: `Bearer ${issued.data.token}` },
        });
        expect(revokedRes.status).toBe(401);
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
      }
    } finally {
      db.close();
    }
  });
});
