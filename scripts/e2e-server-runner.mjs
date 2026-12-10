#!/usr/bin/env node
/**
 * Isolated live Web Shell server runner for Playwright E2E tests.
 * Boots the real compiled @nexcore/web-shell server on port 0 against a temporary SQLite DB
 * with an adjacent backups/ directory and emits a single READY JSON line on stdout.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.env['E2E_SEED_MODE'] === 'fresh' ? 'fresh' : 'demo';

async function main() {
  const dbMod = await import(pathToFileURL(path.join(ROOT, 'packages', 'database', 'dist', 'index.js')).href);
  const webMod = await import(pathToFileURL(path.join(ROOT, 'apps', 'web-shell', 'dist', 'index.js')).href);
  const harnessMod = await import(
    pathToFileURL(path.join(ROOT, 'packages', 'plugin-harness', 'dist', 'index.js')).href
  );

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `nexcore-e2e-${mode}-`));
  const dbPath = path.join(workDir, 'nexcore-e2e.sqlite');
  const backupDir = path.join(workDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const db = dbMod.openDatabase({ dbPath });
  if (mode === 'fresh') {
    webMod.seedFreshCompanyDatabase(db, {
      organizationName: 'مقهى اليوم الذهبي — NexCore',
      branchName: 'الفرع الرئيسي',
      ownerPin: '0000',
    });
    const harness = new harnessMod.NexCorePluginHarness();
    harness.applyVerticalPreset(db, 'branch_br1', 'fnb', {
      actorId: 'user_owner_default',
      deviceId: 'device_srv_br1',
      idempotencyKeyPrefix: 'e2e_fresh_cafe',
    });
  } else {
    webMod.seedCairoDemoDatabase(db);
  }

  const running = await webMod.startWebShellServer({
    db,
    dbPath,
    backupDir,
    host: '127.0.0.1',
    port: 0,
    enforceDeveloperPin: true,
    requireLicense: false,
  });

  const payload = {
    url: `http://127.0.0.1:${running.port}`,
    port: running.port,
    workDir,
    dbPath,
    backupDir,
    mode,
  };
  process.stdout.write(`E2E_SERVER_READY ${JSON.stringify(payload)}\n`);

  const shutdown = () => {
    void running.close().finally(() => {
      try {
        running.getDb().close();
      } catch {
        // ignore if already closed
      }
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // Windows SQLite handle release fallback
      }
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
