import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import type { DatabaseSync } from 'node:sqlite';

const nodeRequire = createRequire(import.meta.url);
const sqliteModule = nodeRequire('node:sqlite') as typeof NodeSqlite;

export interface OpenDatabaseOptions {
  dbPath?: string;
}

/**
 * Normalizes POSIX / MSYS2 style paths (such as /tmp/... or /c/...) when running on Windows.
 */
export function resolveDatabasePath(explicitPath?: string): string {
  const raw = explicitPath ?? process.env['NEXCORE_DB'];
  if (!raw || raw.trim() === '') {
    return path.join(os.homedir(), '.nexcore', 'nexcore.db');
  }
  const trimmed = raw.trim();
  if (trimmed === ':memory:') {
    return ':memory:';
  }
  if (process.platform === 'win32') {
    if (trimmed.startsWith('/tmp/')) {
      const tmpBase = process.env['TEMP'] ?? process.env['TMP'] ?? os.tmpdir();
      return path.resolve(tmpBase, trimmed.slice('/tmp/'.length));
    }
    const msysDriveMatch = /^\/([a-zA-Z])\/(.*)$/.exec(trimmed);
    if (msysDriveMatch && msysDriveMatch[1] && msysDriveMatch[2] !== undefined) {
      return path.resolve(`${msysDriveMatch[1].toUpperCase()}:/${msysDriveMatch[2]}`);
    }
  }
  return path.resolve(trimmed);
}

/**
 * Opens a SQLite database connection and enforces mandatory PRAGMAs immediately.
 */
export function openDatabase(options?: OpenDatabaseOptions): DatabaseSync {
  const dbPath = resolveDatabasePath(options?.dbPath);
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new sqliteModule.DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  return db;
}
