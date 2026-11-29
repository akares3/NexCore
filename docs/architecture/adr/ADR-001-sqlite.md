# ADR-001: SQLite Engine Selection (`node:sqlite`)

- **Status:** Accepted (Final)
- **Date:** 2026-11-15
- **Scope:** `packages/database` (`packages/database/src/connection.ts`)

## Context
NexCore ERP is an offline-first, local-server desktop and CLI application running on Windows and Linux with Node.js >= 22 and Electron. We evaluated native `better-sqlite3` (which requires `node-gyp` and `electron-rebuild` per native ABI) versus Node's built-in `node:sqlite` (`DatabaseSync` available natively in Node.js 24+ and modern Electron).

## Decision
NexCore standardizes on **`node:sqlite` (`DatabaseSync`)** wrapped behind `@nexcore/database` (`packages/database/src/connection.ts`), with `better-sqlite3` retained solely as an optional documented fallback behind the exact same database wrapper interface.

Every database connection opened by `@nexcore/database` unconditionally executes:
```sql
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
```

All CLI commands and migration scripts resolve the database path from `NEXCORE_DB`, defaulting to `~/.nexcore/nexcore.db` outside the repository.

## Verification
Verified in Phase 0 (`P0-T01`):
- `node:sqlite` executes all 61 tables, 16 SQLite triggers, and all mandatory Appendix E seeds cleanly.
- `PRAGMA foreign_keys` returns `1` and invalid foreign-key writes reject with `FOREIGN KEY constraint failed`.
- Zero native C++ build toolchain dependencies are required for `pnpm install --frozen-lockfile && pnpm verify`.
