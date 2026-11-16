import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './connection.js';
import { rollbackSchema } from './ddl.js';
import type { MigrationRunResult } from './migrate.js';

/**
 * Rolls back the database schema on NEXCORE_DB (or the default ~/.nexcore/nexcore.db).
 */
export function runRollback(dbPath?: string): MigrationRunResult {
  const db = openDatabase(dbPath ? { dbPath } : undefined);
  try {
    return rollbackSchema(db);
  } finally {
    db.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  const result = runRollback();
  console.log(JSON.stringify({ ok: true, action: 'db.rollback', ...result }));
}
