import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './connection.js';
import { applySchemaAndSeeds } from './ddl.js';

export interface MigrationRunResult {
  fromVersion: number;
  toVersion: number;
  durationMs: number;
}

/**
 * Executes the CLI database migration against NEXCORE_DB (or the default ~/.nexcore/nexcore.db).
 */
export function runMigration(dbPath?: string): MigrationRunResult {
  const db = openDatabase(dbPath ? { dbPath } : undefined);
  try {
    return applySchemaAndSeeds(db);
  } finally {
    db.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  const result = runMigration();
  console.log(JSON.stringify({ ok: true, action: 'db.migrate', ...result }));
}
