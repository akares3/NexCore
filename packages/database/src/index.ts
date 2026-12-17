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
export {
  V26_SCHEMA_VERSION,
  V26_TABLES_DDL_SQL,
  V26_TABLE_NAMES_DROP_ORDER,
  applyV26CoreMigrations,
  ensureV26Schema,
  isV26SchemaApplied,
} from './migrations-v26.js';
export type { V26MigrationResult } from './migrations-v26.js';
export {
  V27_SCHEMA_VERSION,
  V27_TABLES_DDL_SQL,
  V27_TABLE_NAMES_DROP_ORDER,
  applyV27Phase14Migrations,
  ensureV27Schema,
  isV27SchemaApplied,
} from './migrations-v27.js';
export type { V27MigrationResult } from './migrations-v27.js';
export { runMigration } from './migrate.js';
export type { MigrationRunResult } from './migrate.js';
export { runRollback } from './rollback.js';
