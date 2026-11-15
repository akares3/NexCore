import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './connection.js';
import { rollbackSchema } from './ddl.js';

/**
 * Rolls back the database schema on NEXCORE_DB (or the default ~/.nexcore/nexcore.db).
 */
export function runRollback(dbPath?: string): void {
  const db = openDatabase(dbPath ? { dbPath } : undefined);
  try {
    rollbackSchema(db);
  } finally {
    db.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  runRollback();
}
