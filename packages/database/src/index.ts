export { openDatabase, resolveDatabasePath } from './connection.js';
export type { OpenDatabaseOptions } from './connection.js';
export {
  ALL_TABLE_NAMES_DROP_ORDER,
  ALL_TRIGGER_NAMES,
  MIGRATION_V2_INDEXES_SQL,
  REQUIRED_ACCOUNT_SYSTEM_ROLES,
  ROLLBACK_V2_INDEXES_SQL,
  SCHEMA_DDL_SQL,
  SEEDS_SQL,
  TRIGGERS_DDL_SQL,
  applySchemaAndSeeds,
  dropAllSchemaObjects,
  rollbackSchema,
  verifyBootGuard,
} from './ddl.js';
export { runMigration } from './migrate.js';
export type { MigrationRunResult } from './migrate.js';
export { runRollback } from './rollback.js';
