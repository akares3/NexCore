import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import '@nexcore/inventory';
import '@nexcore/accounting';
import '@nexcore/pos';
import { executeRegisteredAction } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase, verifyBootGuard } from '@nexcore/database';
import { BranchLanHub } from '../lan-hub.js';
import { InMemoryPrintTransport, ThermalPrintWorker, type PrintTransport } from '../print-worker.js';
import type { BrowserWindowLike, IpcActionInvokeRequest, IpcMainLike } from './electron-types.js';
import { NEXCORE_IPC_ACTION_CHANNEL } from './preload.js';

export interface DesktopHostRuntime {
  db: DatabaseSync;
  lanHub: BranchLanHub;
  printWorker: ThermalPrintWorker;
  lanUrl: string;
  shutdown: () => Promise<void>;
}

/**
 * Registers Electron IPC handlers delegating every UI action cleanly to `executeRegisteredAction`.
 */
export function wireDesktopIpcHandlers(
  ipcMain: IpcMainLike,
  db: DatabaseSync,
  lanHub: BranchLanHub,
  defaultDeviceId = 'device_srv_br1',
): void {
  ipcMain.handle(NEXCORE_IPC_ACTION_CHANNEL, (_event, request: IpcActionInvokeRequest) => {
    const result = executeRegisteredAction(request.action, request.payload ?? {}, {
      db,
      actorType: 'user',
      actorId: request.actorId ?? 'user_owner_default',
      deviceId: request.deviceId ?? defaultDeviceId,
      idempotencyKey: request.idempotencyKey,
      dryRun: request.dryRun ?? false,
      reason: request.reason ?? null,
      overrideByUserId: request.overrideByUserId ?? null,
    });
    lanHub.syncKdsStateFromDb();
    return result;
  });
}

/**
 * Boots the local-server Node runtime inside Electron's main process using `node:sqlite` (ADR-001):
 * opens DB with mandatory PRAGMAs, enforces boot guard, starts LAN Hub + PrintWorker.
 */
export async function startDesktopHostRuntime(options?: {
  dbPath?: string;
  branchId?: string;
  lanHost?: string;
  lanPort?: number;
  printTransport?: PrintTransport;
  window?: BrowserWindowLike;
  uiHtmlPath?: string;
}): Promise<DesktopHostRuntime> {
  const db = openDatabase({ dbPath: options?.dbPath });
  const verRow = db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
  if ((verRow?.user_version ?? 0) < 2) {
    applySchemaAndSeeds(db);
  } else {
    verifyBootGuard(db);
  }

  const branchId = options?.branchId ?? 'branch_br1';
  const lanHub = new BranchLanHub({
    db,
    branchId,
    host: options?.lanHost ?? '127.0.0.1',
    port: options?.lanPort ?? 0,
  });
  const bound = await lanHub.start();

  const printWorker = new ThermalPrintWorker({
    db,
    transport: options?.printTransport ?? new InMemoryPrintTransport(),
  });
  printWorker.start(60_000);

  if (options?.window) {
    const htmlPath = options.uiHtmlPath ?? path.resolve(process.cwd(), 'apps/desktop/src/ui/index.html');
    if (fs.existsSync(htmlPath)) {
      await options.window.loadFile(htmlPath);
    }
  }

  return {
    db,
    lanHub,
    printWorker,
    lanUrl: `http://${bound.host}:${bound.port}`,
    shutdown: async () => {
      printWorker.stop();
      await lanHub.stop();
      db.close();
    },
  };
}
