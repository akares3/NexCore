import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '@nexcore/database';
import { seedCairoDemoDatabase } from './demo-seed.js';
import { startWebShellServer } from './server.js';

function getLanIpv4Addresses(): string[] {
  const ifaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        ips.push(entry.address);
      }
    }
  }
  return ips;
}

async function main(): Promise<void> {
  const defaultDbPath = path.resolve(process.cwd(), '.nexcore-demo/cairo-studio.sqlite');
  const dbPath = process.env['NEXCORE_DB'] ?? defaultDbPath;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = openDatabase({ dbPath });
  const seedInfo = seedCairoDemoDatabase(db);

  const host = process.env['NEXCORE_HOST'] ?? '0.0.0.0';
  const portRaw = Number.parseInt(process.env['NEXCORE_PORT'] ?? '4170', 10);
  const port = Number.isInteger(portRaw) && portRaw > 0 ? portRaw : 4170;

  const running = await startWebShellServer({
    db,
    dbPath,
    backupDir: path.resolve(path.dirname(dbPath), 'backups'),
    host,
    port,
    enforceDeveloperPin: true,
  });
  const lanIps = getLanIpv4Addresses();

  const modeRow = db
    .prepare("SELECT value_json FROM settings WHERE key = 'app:data_mode'")
    .get() as unknown as { value_json: string } | undefined;
  let dataMode: 'demo' | 'fresh' = 'demo';
  if (modeRow) {
    try {
      const parsed = JSON.parse(modeRow.value_json) as { mode?: unknown };
      if (parsed.mode === 'fresh') dataMode = 'fresh';
    } catch {
      // keep demo
    }
  }

  console.log('');
  console.log(`NexCore ERP — NexSolutions (${seedInfo.organization_name})`);
  console.log(`Database      : ${dbPath}`);
  console.log(`Data Mode     : ${dataMode}`);
  console.log(`Local Browser : http://127.0.0.1:${running.port}`);
  for (const ip of lanIps) {
    console.log(`LAN / Mobile  : http://${ip}:${running.port}`);
  }
  if (dataMode === 'demo') {
    console.log('Demo PINs     : Cashier 1234 | Manager 9988 | Owner 0000 | Barista 4321');
  } else {
    console.log('Auth Mode     : Fresh company active — sign in with your configured Owner PIN');
  }
  console.log('');

  const shutdown = (): void => {
    void running.close().finally(() => {
      try {
        running.getDb().close();
      } catch {
        // ignore if already closed
      }
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
