import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applySchemaAndSeeds, openDatabase, verifyBootGuard } from '@nexcore/database';
import { executeRegisteredAction } from './define-action.js';
import { startMcpServer, startMcpStdioServer } from './mcp-server.js';
import './actions/system-ping.js';
import './actions/core-actions.js';

interface ParsedCliArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

const CONTROL_FLAGS = new Set([
  'json',
  'dry-run',
  'idempotency-key',
  'actor-type',
  'actor-id',
  'device-id',
  'reason',
  'override-by-user-id',
]);

function parseCliArgs(argv: string[]): ParsedCliArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        const val = arg.slice(eqIdx + 1);
        flags[key] = val;
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }

  return { positional, flags };
}

function buildActionPayload(flags: Record<string, string | boolean>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flags)) {
    if (CONTROL_FLAGS.has(key)) {
      continue;
    }
    const snakeKey = key.replace(/-/g, '_');
    payload[snakeKey] = value;
  }
  return payload;
}

function resolveActorType(raw: string | boolean | undefined): 'user' | 'ai_agent' | 'system' {
  if (raw === 'user' || raw === 'ai_agent' || raw === 'system') {
    return raw;
  }
  return 'system';
}

function ensureInitializedDatabase() {
  const db = openDatabase();
  const versionRow = db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
  const userVersion = versionRow ? versionRow.user_version : 0;
  if (userVersion < 2) {
    applySchemaAndSeeds(db);
  } else {
    verifyBootGuard(db);
  }
  return db;
}

async function loadInstalledModules(): Promise<void> {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const moduleEntrypoints = [
    path.resolve(currentDir, '../../../modules/inventory/dist/index.js'),
    path.resolve(currentDir, '../../../modules/accounting/dist/index.js'),
    path.resolve(currentDir, '../../../modules/pos/dist/index.js'),
    path.resolve(currentDir, '../../../packages/plugin-harness/dist/index.js'),
  ];
  for (const entryPath of moduleEntrypoints) {
    if (fs.existsSync(entryPath)) {
      await import(pathToFileURL(entryPath).href);
    }
  }
}

export async function runCli(argv: string[]): Promise<number> {
  await loadInstalledModules();
  const { positional, flags } = parseCliArgs(argv);
  const command = positional[0];

  if (command === 'mcp' && positional[1] === 'serve') {
    const host = typeof flags['host'] === 'string' ? flags['host'] : '127.0.0.1';
    const portRaw = typeof flags['port'] === 'string' ? flags['port'] : '3100';
    const port = Number.parseInt(portRaw, 10);
    const token =
      typeof flags['token'] === 'string' ? flags['token'] : (process.env['NEXCORE_MCP_TOKEN'] ?? '');

    if (!Number.isInteger(port) || port <= 0) {
      console.error(`Invalid --port: ${portRaw}`);
      return 1;
    }
    if (!token) {
      console.error('Missing --token for mcp serve');
      return 1;
    }

    const db = ensureInitializedDatabase();
    const server = await startMcpServer({
      host,
      port,
      token,
      db,
      watchParentPid: true,
    });

    const shutdown = () => {
      server.closeAllConnections?.();
      server.close(() => {
        db.close();
        process.exit(0);
      });
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return 0;
  }

  if (command === 'mcp' && positional[1] === 'stdio') {
    const token =
      typeof flags['token'] === 'string'
        ? flags['token']
        : (process.env['NEXCORE_MCP_TOKEN'] ?? undefined);
    const branchId =
      typeof flags['branch-id'] === 'string'
        ? flags['branch-id']
        : (process.env['NEXCORE_BRANCH_ID'] ?? undefined);

    const db = ensureInitializedDatabase();
    const transport = startMcpStdioServer({
      db,
      token,
      branchId,
      watchParentPid: true,
      onExit: (code) => {
        db.close();
        process.exit(code);
      },
    });

    const shutdown = () => {
      transport.close();
      db.close();
      process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return 0;
  }

  if (!command) {
    console.error(
      'Usage: nexcore <action> [--json] [--dry-run] [--idempotency-key=<key>] | nexcore mcp <serve|stdio>',
    );
    return 1;
  }

  const db = ensureInitializedDatabase();
  try {
    const dryRun = flags['dry-run'] === true;
    const idempotencyKey =
      typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
    const actorType = resolveActorType(flags['actor-type']);
    const actorId = typeof flags['actor-id'] === 'string' ? flags['actor-id'] : null;
    const deviceId = typeof flags['device-id'] === 'string' ? flags['device-id'] : null;
    const reason = typeof flags['reason'] === 'string' ? flags['reason'] : null;
    const overrideByUserId =
      typeof flags['override-by-user-id'] === 'string' ? flags['override-by-user-id'] : null;

    const inputPayload = buildActionPayload(flags);
    if (deviceId !== null && inputPayload['device_id'] === undefined) {
      inputPayload['device_id'] = deviceId;
    }
    if (reason !== null && inputPayload['reason'] === undefined) {
      inputPayload['reason'] = reason;
    }

    const result = executeRegisteredAction(command, inputPayload, {
      db,
      actorType,
      actorId,
      deviceId,
      dryRun,
      idempotencyKey,
      reason,
      overrideByUserId,
      enforcePluginEntitlements: flags['enforce-plugins'] === true ? true : 'explicit_only',
    });

    console.log(JSON.stringify(result));
    return 0;
  } finally {
    db.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  runCli(process.argv.slice(2))
    .then((code) => {
      const isMcpDaemon =
        process.argv[2] === 'mcp' &&
        (process.argv[3] === 'serve' || process.argv[3] === 'stdio');
      if (!isMcpDaemon) {
        process.exit(code);
      }
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
