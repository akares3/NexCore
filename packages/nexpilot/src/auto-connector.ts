import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { executeRegisteredAction } from '@nexcore/core';
import type { LocalCliAgentId } from './provider-adapter.js';

export type ConnectableAgentId = Exclude<LocalCliAgentId, 'ollama'>;

export interface AgentConnectionRecord {
  agent_id: ConnectableAgentId;
  token_id: string;
  branch_id: string;
  all_branches: boolean;
  deployment_mode: 'hub' | 'terminal';
  hub_base_url?: string | null;
  db_path?: string | null;
  config_path: string;
  skill_dir: string;
  backup_path: string | null;
  legacy_backup_path?: string | null;
  connected_at: string;
}

export interface AutoConnectorOptions {
  homeDir?: string;
  appDataDir?: string;
  backupsDir?: string;
  skillsSourceDir?: string;
  nexcoreCliPath?: string;
  nodeExecutable?: string;
  nexcoreDbPath?: string;
}

export interface ConnectAgentInput {
  agentId: ConnectableAgentId;
  branchId: string;
  allBranches?: boolean;
  issuerUserId: string;
  delegatedByOwnerUserId?: string;
  authSessionId?: string;
  deviceId: string;
  ttlHours?: number;
  nexcoreDbPath?: string;
  deploymentMode?: 'hub' | 'terminal';
  hubBaseUrl?: string;
}

export interface DisconnectAgentInput {
  agentId: ConnectableAgentId;
  actorUserId: string;
  deviceId: string;
  reason?: string;
}

const CONN_SETTINGS_PREFIX = 'nexpilot_agent_conn:';
const NEXCORE_TOML_BEGIN = '# BEGIN nexcore-erp MCP';
const NEXCORE_TOML_END = '# END nexcore-erp MCP';

function resolveDefaultSkillsSourceDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidateA = path.resolve(currentDir, 'skills/nexcore-erp');
  if (fs.existsSync(candidateA)) {
    return candidateA;
  }
  const candidateB = path.resolve(currentDir, '../src/skills/nexcore-erp');
  return candidateB;
}

function resolveDefaultCliEntryPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const distCli = path.resolve(currentDir, '../../core/dist/cli.js');
  if (fs.existsSync(distCli)) {
    return distCli;
  }
  return path.resolve(currentDir, '../../core/src/cli.ts');
}

function getAgentPaths(
  agentId: ConnectableAgentId,
  homeDir: string,
): { configPath: string; skillDir: string; format: 'json' | 'toml'; mcpKey: 'mcpServers' | 'mcp' } {
  switch (agentId) {
    case 'claude':
      return {
        configPath: path.join(homeDir, '.claude.json'),
        skillDir: path.join(homeDir, '.claude', 'skills', 'nexcore-erp'),
        format: 'json',
        mcpKey: 'mcpServers',
      };
    case 'gemini':
      return {
        configPath: path.join(homeDir, '.gemini', 'settings.json'),
        skillDir: path.join(homeDir, '.gemini', 'skills', 'nexcore-erp'),
        format: 'json',
        mcpKey: 'mcpServers',
      };
    case 'agy':
      return {
        configPath: path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
        skillDir: path.join(homeDir, '.gemini', 'config', 'skills', 'nexcore-erp'),
        format: 'json',
        mcpKey: 'mcpServers',
      };
    case 'opencode':
      return {
        configPath: path.join(homeDir, '.config', 'opencode', 'opencode.json'),
        skillDir: path.join(homeDir, '.config', 'opencode', 'skills', 'nexcore-erp'),
        format: 'json',
        mcpKey: 'mcp',
      };
    case 'codex':
      return {
        configPath: path.join(homeDir, '.codex', 'config.toml'),
        skillDir: path.join(homeDir, '.codex', 'skills', 'nexcore-erp'),
        format: 'toml',
        mcpKey: 'mcpServers',
      };
  }
}

function backupExistingFile(filePath: string, backupsDir: string, agentId: string): string | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  fs.mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupsDir, `${agentId}-${stamp}.bak`);
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

function upsertJsonMcpConfig(params: {
  configPath: string;
  mcpKey: 'mcpServers' | 'mcp';
  format: 'opencode' | 'standard';
  command: string;
  args: readonly string[];
  branchId: string;
  token: string;
  nexcoreDbPath?: string;
  nexcoreHubUrl?: string;
}): void {
  let root: Record<string, unknown> = {};
  if (fs.existsSync(params.configPath)) {
    const raw = fs.readFileSync(params.configPath, 'utf8').trim();
    if (raw) {
      root = JSON.parse(raw) as Record<string, unknown>;
    }
  } else {
    fs.mkdirSync(path.dirname(params.configPath), { recursive: true });
  }

  const existingServers =
    typeof root[params.mcpKey] === 'object' &&
    root[params.mcpKey] !== null &&
    !Array.isArray(root[params.mcpKey])
      ? { ...(root[params.mcpKey] as Record<string, unknown>) }
      : {};

  const envBlock: Record<string, string> = {
    NEXCORE_BRANCH_ID: params.branchId,
    NEXCORE_MCP_TOKEN: params.token,
  };
  if (params.nexcoreHubUrl) {
    envBlock['NEXCORE_HUB_URL'] = params.nexcoreHubUrl;
  }
  if (params.nexcoreDbPath) {
    envBlock['NEXCORE_DB'] = params.nexcoreDbPath;
  }

  if (params.format === 'opencode') {
    existingServers['nexcore-erp'] = {
      type: 'local',
      command: [params.command, ...params.args],
      environment: envBlock,
      enabled: true,
    };
  } else {
    existingServers['nexcore-erp'] = {
      command: params.command,
      args: [...params.args],
      env: envBlock,
    };
  }

  root[params.mcpKey] = existingServers;
  fs.writeFileSync(params.configPath, `${JSON.stringify(root, null, 2)}\n`, 'utf8');
}

function cleanupLegacyAgyConfig(
  homeDir: string,
  backupsDir: string,
): { legacyBackupPath: string | null } {
  const legacyConfigPath = path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json');
  const legacySkillDir = path.join(homeDir, '.gemini', 'antigravity', 'skills', 'nexcore-erp');
  let legacyBackupPath: string | null = null;

  if (fs.existsSync(legacyConfigPath)) {
    try {
      const raw = fs.readFileSync(legacyConfigPath, 'utf8').trim();
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const servers =
          typeof parsed['mcpServers'] === 'object' &&
          parsed['mcpServers'] !== null &&
          !Array.isArray(parsed['mcpServers'])
            ? (parsed['mcpServers'] as Record<string, unknown>)
            : null;
        if (servers && 'nexcore-erp' in servers) {
          legacyBackupPath = backupExistingFile(legacyConfigPath, backupsDir, 'agy-legacy');
          removeJsonMcpConfig(legacyConfigPath, 'mcpServers');
        }
      }
    } catch {
      // Preserve unreadable legacy file safely without crashing connect/disconnect
    }
  }

  if (fs.existsSync(legacySkillDir)) {
    fs.rmSync(legacySkillDir, { recursive: true, force: true });
  }

  return { legacyBackupPath };
}

function removeJsonMcpConfig(configPath: string, mcpKey: 'mcpServers' | 'mcp'): void {
  if (!fs.existsSync(configPath)) return;
  const raw = fs.readFileSync(configPath, 'utf8').trim();
  if (!raw) return;
  const root = JSON.parse(raw) as Record<string, unknown>;
  const existingServers =
    typeof root[mcpKey] === 'object' && root[mcpKey] !== null && !Array.isArray(root[mcpKey])
      ? { ...(root[mcpKey] as Record<string, unknown>) }
      : null;
  if (existingServers && 'nexcore-erp' in existingServers) {
    delete existingServers['nexcore-erp'];
    root[mcpKey] = existingServers;
    fs.writeFileSync(configPath, `${JSON.stringify(root, null, 2)}\n`, 'utf8');
  }
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function stripCodexTomlBlock(content: string): string {
  const beginIdx = content.indexOf(NEXCORE_TOML_BEGIN);
  const endIdx = content.indexOf(NEXCORE_TOML_END);
  if (beginIdx !== -1 && endIdx !== -1 && endIdx >= beginIdx) {
    const before = content.slice(0, beginIdx).trimEnd();
    const after = content.slice(endIdx + NEXCORE_TOML_END.length).trimStart();
    if (!before && !after) return '';
    if (!before) return `${after}\n`;
    if (!after) return `${before}\n`;
    return `${before}\n\n${after}\n`;
  }
  return content;
}

function upsertCodexTomlConfig(params: {
  configPath: string;
  command: string;
  args: readonly string[];
  branchId: string;
  token: string;
  nexcoreDbPath?: string;
  nexcoreHubUrl?: string;
}): void {
  fs.mkdirSync(path.dirname(params.configPath), { recursive: true });
  const existing = fs.existsSync(params.configPath)
    ? stripCodexTomlBlock(fs.readFileSync(params.configPath, 'utf8'))
    : '';
  const argsToml = params.args.map((a) => `"${escapeTomlString(a)}"`).join(', ');
  const envLines = [
    `NEXCORE_BRANCH_ID = "${escapeTomlString(params.branchId)}"`,
    `NEXCORE_MCP_TOKEN = "${escapeTomlString(params.token)}"`,
  ];
  if (params.nexcoreHubUrl) {
    envLines.push(`NEXCORE_HUB_URL = "${escapeTomlString(params.nexcoreHubUrl)}"`);
  }
  if (params.nexcoreDbPath) {
    envLines.push(`NEXCORE_DB = "${escapeTomlString(params.nexcoreDbPath)}"`);
  }
  const block = [
    NEXCORE_TOML_BEGIN,
    '[mcp_servers.nexcore_erp]',
    `command = "${escapeTomlString(params.command)}"`,
    `args = [${argsToml}]`,
    '',
    '[mcp_servers.nexcore_erp.env]',
    ...envLines,
    NEXCORE_TOML_END,
  ].join('\n');

  const prefix = existing.trimEnd();
  const next = prefix ? `${prefix}\n\n${block}\n` : `${block}\n`;
  fs.writeFileSync(params.configPath, next, 'utf8');
}

/**
 * 1-Click Auto-Connector installing `nexcore-erp` skills + branch-scoped MCP config
 * with mandatory timestamped backups and clean disconnect/token revocation.
 *
 * Clean-room TypeScript implementation inspired by ponytail & codegraph (MIT).
 */
export class AgentAutoConnector {
  private readonly homeDir: string;
  private readonly backupsDir: string;
  private readonly skillsSourceDir: string;
  private readonly nexcoreCliPath: string;
  private readonly nodeExecutable: string;
  private readonly nexcoreDbPath?: string;

  public constructor(options?: AutoConnectorOptions) {
    this.homeDir = options?.homeDir ? path.resolve(options.homeDir) : os.homedir();
    this.backupsDir = options?.backupsDir
      ? path.resolve(options.backupsDir)
      : path.join(this.homeDir, '.nexcore', 'agent-backups');
    this.skillsSourceDir = options?.skillsSourceDir
      ? path.resolve(options.skillsSourceDir)
      : resolveDefaultSkillsSourceDir();
    this.nexcoreCliPath = options?.nexcoreCliPath
      ? path.resolve(options.nexcoreCliPath)
      : resolveDefaultCliEntryPath();
    this.nodeExecutable = options?.nodeExecutable ?? process.execPath;
    const rawDbPath = options?.nexcoreDbPath;
    this.nexcoreDbPath =
      rawDbPath && rawDbPath.trim() && rawDbPath.trim() !== ':memory:'
        ? path.resolve(rawDbPath.trim())
        : undefined;
  }

  public connectAgent(db: DatabaseSync, input: ConnectAgentInput): AgentConnectionRecord {
    const hasDirectMcpManage = Boolean(
      db
        .prepare(
          `SELECT 1
           FROM users u
           JOIN role_permissions rp ON rp.role_id = u.role_id
           WHERE u.id = ? AND u.is_active = 1 AND rp.permission_code = 'core.mcp.manage'
           LIMIT 1`,
        )
        .get(input.issuerUserId),
    );
    const useOwnerDelegationSystemActor = !hasDirectMcpManage && Boolean(input.delegatedByOwnerUserId);

    const existingConn = this.getConnection(db, input.agentId);
    if (existingConn) {
      // Cleanly revoke any prior token before issuing a fresh one
      try {
        executeRegisteredAction(
          'core.mcpToken.revoke',
          { token_id: existingConn.token_id, reason: 'nexpilot_reconnect_rotated' },
          {
            db,
            actorType: useOwnerDelegationSystemActor ? 'system' : 'user',
            actorId: useOwnerDelegationSystemActor ? null : input.issuerUserId,
            deviceId: input.deviceId,
            idempotencyKey: `mcp_revoke_rot_${input.agentId}_${crypto.randomUUID()}`,
          },
        );
      } catch {
        // Ignore if prior token row was already purged
      }
    }

    const deploymentMode: 'hub' | 'terminal' = input.deploymentMode ?? 'hub';
    const issued = executeRegisteredAction(
      'core.mcpToken.issue',
      {
        branch_id: input.branchId,
        ttl_hours: input.ttlHours ?? 24 * 30,
        issued_by_user_id: useOwnerDelegationSystemActor
          ? (input.delegatedByOwnerUserId ?? input.issuerUserId)
          : input.issuerUserId,
        subject_user_id: input.issuerUserId,
        ...(input.authSessionId ? { auth_session_id: input.authSessionId } : {}),
        deployment_mode: deploymentMode,
        all_branches: Boolean(input.allBranches),
        label: `nexpilot:${input.agentId}`,
      },
      {
        db,
        actorType: useOwnerDelegationSystemActor ? 'system' : 'user',
        actorId: useOwnerDelegationSystemActor ? null : input.issuerUserId,
        deviceId: input.deviceId,
        idempotencyKey: `mcp_issue_${input.agentId}_${crypto.randomUUID()}`,
        reason: useOwnerDelegationSystemActor ? 'owner_delegated_cli_agent_connect' : undefined,
      },
    ).data as { token_id: string; token: string };

    const targets = getAgentPaths(input.agentId, this.homeDir);
    const backupPath = backupExistingFile(targets.configPath, this.backupsDir, input.agentId);
    const legacyCleanup =
      input.agentId === 'agy'
        ? cleanupLegacyAgyConfig(this.homeDir, this.backupsDir)
        : { legacyBackupPath: null };

    const rawEffectiveDb =
      deploymentMode === 'terminal'
        ? undefined
        : (input.nexcoreDbPath ?? this.nexcoreDbPath ?? process.env['NEXCORE_DB']);
    const effectiveDbPath =
      rawEffectiveDb && rawEffectiveDb.trim() && rawEffectiveDb.trim() !== ':memory:'
        ? path.resolve(rawEffectiveDb.trim())
        : undefined;
    const hubBaseUrl =
      deploymentMode === 'terminal'
        ? (input.hubBaseUrl?.trim() || process.env['NEXCORE_HUB_URL']?.trim() || 'http://127.0.0.1:4310')
        : undefined;

    const mcpArgs = [
      this.nexcoreCliPath,
      'mcp',
      deploymentMode === 'terminal' ? 'http-bridge' : 'stdio',
      `--branch-id=${input.branchId}`,
    ];

    if (targets.format === 'toml') {
      upsertCodexTomlConfig({
        configPath: targets.configPath,
        command: this.nodeExecutable,
        args: mcpArgs,
        branchId: input.branchId,
        token: issued.token,
        nexcoreDbPath: effectiveDbPath,
        nexcoreHubUrl: hubBaseUrl,
      });
    } else {
      upsertJsonMcpConfig({
        configPath: targets.configPath,
        mcpKey: targets.mcpKey,
        format: input.agentId === 'opencode' ? 'opencode' : 'standard',
        command: this.nodeExecutable,
        args: mcpArgs,
        branchId: input.branchId,
        token: issued.token,
        nexcoreDbPath: effectiveDbPath,
        nexcoreHubUrl: hubBaseUrl,
      });
    }

    // Install nexcore-erp SKILL.md + playbooks cleanly into native skills directory
    if (fs.existsSync(this.skillsSourceDir)) {
      fs.mkdirSync(path.dirname(targets.skillDir), { recursive: true });
      fs.cpSync(this.skillsSourceDir, targets.skillDir, { recursive: true, force: true });
    }

    const record: AgentConnectionRecord = {
      agent_id: input.agentId,
      token_id: issued.token_id,
      branch_id: input.branchId,
      all_branches: Boolean(input.allBranches),
      deployment_mode: deploymentMode,
      hub_base_url: hubBaseUrl ?? null,
      db_path: effectiveDbPath ?? null,
      config_path: targets.configPath,
      skill_dir: targets.skillDir,
      backup_path: backupPath,
      legacy_backup_path: legacyCleanup.legacyBackupPath,
      connected_at: new Date().toISOString(),
    };

    db.prepare('DELETE FROM settings WHERE key = ?').run(`${CONN_SETTINGS_PREFIX}${input.agentId}`);
    db.prepare(
      `INSERT INTO settings (key, branch_id, value_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    ).run(
      `${CONN_SETTINGS_PREFIX}${input.agentId}`,
      input.branchId,
      JSON.stringify(record),
      record.connected_at,
    );

    return record;
  }

  public disconnectAgent(
    db: DatabaseSync,
    input: DisconnectAgentInput,
  ): { disconnected: true; revoked_token_id: string | null; backup_path: string | null } {
    const conn = this.getConnection(db, input.agentId);
    const targets = getAgentPaths(input.agentId, this.homeDir);
    const backupPath = backupExistingFile(targets.configPath, this.backupsDir, `${input.agentId}-disc`);

    if (targets.format === 'toml') {
      if (fs.existsSync(targets.configPath)) {
        const stripped = stripCodexTomlBlock(fs.readFileSync(targets.configPath, 'utf8'));
        fs.writeFileSync(targets.configPath, stripped, 'utf8');
      }
    } else {
      removeJsonMcpConfig(targets.configPath, targets.mcpKey);
    }

    if (fs.existsSync(targets.skillDir)) {
      fs.rmSync(targets.skillDir, { recursive: true, force: true });
    }

    if (input.agentId === 'agy') {
      cleanupLegacyAgyConfig(this.homeDir, this.backupsDir);
    }

    let revokedTokenId: string | null = null;
    if (conn?.token_id) {
      revokedTokenId = conn.token_id;
      try {
        executeRegisteredAction(
          'core.mcpToken.revoke',
          {
            token_id: conn.token_id,
            reason: input.reason ?? 'nexpilot_user_disconnect',
          },
          {
            db,
            actorType: 'user',
            actorId: input.actorUserId,
            deviceId: input.deviceId,
            idempotencyKey: `mcp_revoke_${input.agentId}_${crypto.randomUUID()}`,
          },
        );
      } catch {
        // Ignore if already revoked
      }
    }

    db.prepare('DELETE FROM settings WHERE key = ?').run(`${CONN_SETTINGS_PREFIX}${input.agentId}`);

    return {
      disconnected: true,
      revoked_token_id: revokedTokenId,
      backup_path: backupPath,
    };
  }

  public getConnection(
    db: DatabaseSync,
    agentId: ConnectableAgentId,
  ): AgentConnectionRecord | null {
    const row = db
      .prepare('SELECT value_json FROM settings WHERE key = ? LIMIT 1')
      .get(`${CONN_SETTINGS_PREFIX}${agentId}`) as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as AgentConnectionRecord;
    } catch {
      return null;
    }
  }

  public listConnections(db: DatabaseSync): AgentConnectionRecord[] {
    const rows = db
      .prepare("SELECT value_json FROM settings WHERE key LIKE 'nexpilot_agent_conn:%'")
      .all() as Array<{ value_json: string }>;
    const list: AgentConnectionRecord[] = [];
    for (const r of rows) {
      try {
        list.push(JSON.parse(r.value_json) as AgentConnectionRecord);
      } catch {
        // ignore invalid row
      }
    }
    return list;
  }
}
