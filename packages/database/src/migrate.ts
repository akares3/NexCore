import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './connection.js';
import { applySchemaAndSeeds } from './ddl.js';

/**
 * Executes the CLI database migration against NEXCORE_DB (or the default ~/.nexcore/nexcore.db).
 */
export function runMigration(dbPath?: string): void {
  const db = openDatabase(dbPath ? { dbPath } : undefined);
  try {
    applySchemaAndSeeds(db);
  } finally {
    db.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  runMigration();
}
