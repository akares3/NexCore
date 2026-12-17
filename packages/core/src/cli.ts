import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  applySchemaAndSeeds,
  applyV26CoreMigrations,
  applyV27Phase14Migrations,
  openDatabase,
  verifyBootGuard,
} from '@nexcore/database';
import { executeRegisteredAction, listRegisteredActions } from './define-action.js';
import { startMcpHttpBridge, startMcpServer, startMcpStdioServer } from './mcp-server.js';
import './actions/system-ping.js';
import './actions/core-actions.js';
import './actions/delegation-actions.js';
import './actions/print-actions.js';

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
  }
  if (userVersion < 3) {
    applyV26CoreMigrations(db);
  }
  if (userVersion < 4) {
    applyV27Phase14Migrations(db);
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

async function runMcpHttpBridge(flags: Record<string, string | boolean>): Promise<number> {
  const rawUrl =
    typeof flags['url'] === 'string' ? flags['url'].trim() : (process.env['NEXCORE_HUB_URL']?.trim() ?? '');
  const token =
    typeof flags['token'] === 'string'
      ? flags['token'].trim()
      : (process.env['NEXCORE_MCP_TOKEN']?.trim() ?? '');

  if (!rawUrl) {
    console.error('Missing --url or NEXCORE_HUB_URL for mcp http-bridge');
    return 1;
  }
  if (!token) {
    console.error('Missing --token or NEXCORE_MCP_TOKEN for mcp http-bridge');
    return 1;
  }

  try {
    new URL(rawUrl);
  } catch {
    console.error(`Invalid Hub MCP URL: ${rawUrl}`);
    return 1;
  }

  await startMcpHttpBridge({
    url: rawUrl,
    token,
    watchParentPid: true,
  });
  return 0;
}

export async function runCli(argv: string[]): Promise<number> {
  const { positional, flags } = parseCliArgs(argv);
  const command = positional[0];

  if (command === 'mcp' && positional[1] === 'http-bridge') {
    return runMcpHttpBridge(flags);
  }

  await loadInstalledModules();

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

  if (flags['list'] === true || command === 'list') {
    const moduleFilter =
      typeof flags['module'] === 'string' && flags['module'].trim().length > 0
        ? flags['module'].trim()
        : undefined;
    const actions = listRegisteredActions()
      .filter((action) => !moduleFilter || action.module === moduleFilter)
      .sort((a, b) => a.name.localeCompare(b.name));

    if (flags['json'] === true) {
      console.log(JSON.stringify({ ok: true, count: actions.length, actions }));
    } else {
      for (const action of actions) {
        console.log(
          `${action.name} [${action.module}] (${action.isWrite ? 'write' : 'read'}) - ${action.description}`,
        );
      }
    }
    return 0;
  }

  if (command === 'license' && positional[1] === 'keygen') {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const outDirRaw = typeof flags['out-dir'] === 'string' ? flags['out-dir'].trim() : '';
    let outDir: string | undefined;
    if (outDirRaw) {
      outDir = path.resolve(outDirRaw);
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'license-public.pem'), publicKeyPem, 'utf8');
      fs.writeFileSync(path.join(outDir, 'license-private.pem'), privateKeyPem, 'utf8');
    }
    console.log(
      JSON.stringify({
        ok: true,
        algorithm: 'Ed25519',
        public_key_pem: publicKeyPem,
        private_key_pem: privateKeyPem,
        ...(outDir ? { out_dir: outDir } : {}),
      }),
    );
    return 0;
  }

  if (command === 'license' && positional[1] === 'issue') {
    const machineId = typeof flags['machine-id'] === 'string' ? flags['machine-id'].trim() : '';
    if (!machineId) {
      console.error('Missing --machine-id for license issue');
      return 1;
    }

    const rawPrivateKeyArg =
      typeof flags['private-key-file'] === 'string'
        ? flags['private-key-file'].trim()
        : typeof flags['private-key'] === 'string'
          ? flags['private-key'].trim()
          : '';
    if (!rawPrivateKeyArg) {
      console.error('Missing --private-key or --private-key-file for license issue');
      return 1;
    }

    const privateKeyPem = rawPrivateKeyArg.includes('BEGIN PRIVATE KEY')
      ? rawPrivateKeyArg.replace(/\\n/g, '\n')
      : fs.readFileSync(path.resolve(rawPrivateKeyArg), 'utf8');
    const privateKeyObj = crypto.createPrivateKey(privateKeyPem);

    const pluginsRaw = typeof flags['plugins'] === 'string' ? flags['plugins'].trim() : '*';
    const licensedPlugins: string[] =
      pluginsRaw === '*' || pluginsRaw === ''
        ? ['*']
        : pluginsRaw
            .split(',')
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0);
    if (licensedPlugins.length === 0) {
      licensedPlugins.push('*');
    }

    const issuedAt =
      typeof flags['issued-at'] === 'string' && flags['issued-at'].trim().length > 0
        ? flags['issued-at'].trim()
        : new Date().toISOString();

    let expiresAt: string | null = null;
    if (typeof flags['expires-at'] === 'string') {
      const expRaw = flags['expires-at'].trim();
      expiresAt = expRaw === '' || expRaw === 'null' ? null : expRaw;
    } else if (typeof flags['days'] === 'string') {
      const days = Number.parseInt(flags['days'].trim(), 10);
      if (!Number.isInteger(days) || days <= 0) {
        console.error(`Invalid --days: ${flags['days']}`);
        return 1;
      }
      expiresAt = new Date(Date.parse(issuedAt) + days * 86_400_000).toISOString();
    }

    const licenseId =
      typeof flags['license-id'] === 'string' && flags['license-id'].trim().length > 0
        ? flags['license-id'].trim()
        : `lic_${crypto.randomUUID()}`;

    const payload = {
      license_id: licenseId,
      machine_id: machineId,
      licensed_plugins: licensedPlugins,
      issued_at: issuedAt,
      expires_at: expiresAt,
    };

    const payloadB64u = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sigB64u = crypto
      .sign(null, Buffer.from(payloadB64u, 'utf8'), privateKeyObj)
      .toString('base64url');
    const token = `NEXCORE-LIC-V1.${payloadB64u}.${sigB64u}`;

    if (typeof flags['out'] === 'string' && flags['out'].trim().length > 0) {
      const outPath = path.resolve(flags['out'].trim());
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${token}\n`, 'utf8');
    }

    if (flags['json'] === true) {
      console.log(JSON.stringify({ ok: true, token, payload }));
    } else {
      console.log(token);
    }
    return 0;
  }

  if (!command) {
    console.error(
      'Usage: nexcore <action> [--json] [--dry-run] [--idempotency-key=<key>] | nexcore --list [--json] [--module=<name>] | nexcore license <keygen|issue> | nexcore mcp <serve|stdio>',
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
