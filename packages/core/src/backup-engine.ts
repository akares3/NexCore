import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { argon2id } from '@noble/hashes/argon2.js';
import { openDatabase } from '@nexcore/database';
import { assertPathWithinAllowedRoots } from './security.js';

const BACKUP_MAGIC = Buffer.from('NXCBK01\0', 'ascii');
const SQLITE_HEADER_PREFIX = Buffer.from('SQLite format 3\0', 'ascii');
const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const HEADER_TOTAL_BYTES = BACKUP_MAGIC.length + SALT_BYTES + NONCE_BYTES + AUTH_TAG_BYTES;

const ARGON2_M = 19456;
const ARGON2_T = 2;
const ARGON2_P = 1;
const AES_KEY_BYTES = 32;

export type BackupType =
  | 'quarter_hourly_local'
  | 'hourly_encrypted'
  | 'daily_encrypted'
  | 'monthly_encrypted'
  | 'pre_migration';

export interface CreateBackupOptions {
  branchId: string;
  backupType: BackupType;
  outputDir?: string;
  secondaryDir?: string | null;
  passphrase?: string;
  retentionCount?: number;
  now?: Date;
}

export interface BackupRecordResult {
  id: string;
  branchId: string;
  backupType: BackupType;
  filePath: string;
  salt: string;
  nonce: string;
  keyFingerprint: string;
  sha256Checksum: string;
  encryptionVerified: boolean;
  rowCountSnapshot: Record<string, number>;
  prunedIds: string[];
  createdAt: string;
  secondaryCopyStatus?: 'skipped' | 'copied' | 'warning';
  secondaryCopyPath?: string | null;
  secondaryWarning?: string | null;
}

export interface VerifyBackupResult {
  backupId: string;
  fileExists: boolean;
  checksumValid: boolean;
  nonPlaintextHeader: boolean;
  decryptionVerified: boolean;
}

export interface DeepVerifyBackupResult extends VerifyBackupResult {
  integrityCheck: string;
  tableCount: number;
  verifiedAt: string;
}

export interface RestoreBackupOptions {
  backupId: string;
  targetPath: string;
  restoreDeviceId: string;
  passphrase?: string;
}

export interface RestoreBackupResult {
  backupId: string;
  targetPath: string;
  restoreDeviceId: string;
  integrityCheck: string;
  verifiedRestore: boolean;
  restoreDurationMs: number;
}

interface BackupLogRow {
  id: string;
  branch_id: string;
  backup_type: BackupType;
  file_path: string;
  salt: string;
  nonce: string;
  key_fingerprint: string;
  sha256_checksum: string;
  row_count_snapshot_json: string;
  encryption_verified: number;
  verified_restore: number;
  restore_device_id: string | null;
  rpo_ms: number;
  rto_ms: number;
  restore_duration_ms: number | null;
  pruned_at: string | null;
  created_at: string;
}

const SNAPSHOT_TABLES = [
  'organizations',
  'branches',
  'branch_tax_policies',
  'devices',
  'roles',
  'permissions',
  'role_permissions',
  'users',
  'accounts',
  'settings',
  'audit_logs',
  'event_outbox',
] as const;

const DEFAULT_RETENTION_BY_TYPE: Record<BackupType, number> = {
  quarter_hourly_local: 5,
  hourly_encrypted: 7,
  daily_encrypted: 30,
  monthly_encrypted: 12,
  pre_migration: 10,
};

export function resolveBackupKeysDir(): string {
  if (process.env['NEXCORE_KEYS_DIR']) {
    return path.resolve(process.env['NEXCORE_KEYS_DIR']);
  }
  if (process.env['NEXCORE_HOME']) {
    return path.join(path.resolve(process.env['NEXCORE_HOME']), 'keys');
  }
  if (process.env['NEXCORE_BACKUP_DIR']) {
    return path.resolve(process.env['NEXCORE_BACKUP_DIR'], '..', 'keys');
  }
  return path.join(os.homedir(), '.nexcore', 'keys');
}

export function resolveBackupPassphrase(explicitPassphrase?: string): string {
  if (explicitPassphrase !== undefined) {
    if (explicitPassphrase.length === 0) {
      throw new Error('Backup passphrase must not be empty');
    }
    return explicitPassphrase;
  }
  const fromEnv = process.env['NEXCORE_BACKUP_PASSPHRASE'];
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  const keysDir = resolveBackupKeysDir();
  const separatedKeyPath = path.join(keysDir, '.backup-master.key');
  if (fs.existsSync(separatedKeyPath)) {
    const existing = fs.readFileSync(separatedKeyPath, 'utf8').trim();
    if (existing.length >= 32) {
      return existing;
    }
  }
  // Legacy fallback: read pre-Phase-12 key from backup dir if present without creating new keys there
  const legacyDir = process.env['NEXCORE_BACKUP_DIR'] ?? path.join(os.homedir(), '.nexcore', 'backups');
  const legacyKeyPath = path.join(legacyDir, '.backup-master.key');
  if (fs.existsSync(legacyKeyPath)) {
    const legacyExisting = fs.readFileSync(legacyKeyPath, 'utf8').trim();
    if (legacyExisting.length >= 32) {
      return legacyExisting;
    }
  }
  fs.mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(separatedKeyPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

function deriveAes256Key(passphrase: string, salt: Buffer): Buffer {
  const derived = argon2id(passphrase, salt, {
    m: ARGON2_M,
    t: ARGON2_T,
    p: ARGON2_P,
    dkLen: AES_KEY_BYTES,
  });
  return Buffer.from(derived);
}

function collectRowCountSnapshot(db: DatabaseSync): Record<string, number> {
  const snapshot: Record<string, number> = {};
  for (const table of SNAPSHOT_TABLES) {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number };
    snapshot[table] = row.cnt;
  }
  return snapshot;
}

export function defaultBackupDirectory(branchId: string): string {
  const baseDir = process.env['NEXCORE_BACKUP_DIR'] ?? path.join(os.homedir(), '.nexcore', 'backups');
  return path.join(baseDir, branchId);
}

function getActiveDatabaseSiblingDirs(db: DatabaseSync | undefined, subDir: string): string[] {
  if (!db) {
    return [];
  }
  const dirs: string[] = [];
  try {
    const dbFiles = db.prepare('PRAGMA database_list;').all() as Array<{ file?: string }>;
    for (const row of dbFiles) {
      if (row.file && row.file.trim().length > 0 && row.file !== ':memory:') {
        dirs.push(path.resolve(path.dirname(row.file), subDir));
      }
    }
  } catch {
    // ignore pragma inspection failures on closing connections
  }
  return dirs;
}

function getAllowedBackupDirs(db?: DatabaseSync): string[] {
  const dirs = [
    process.env['NEXCORE_BACKUP_DIR'] ?? path.join(os.homedir(), '.nexcore', 'backups'),
    ...(process.env['NEXCORE_HOME']
      ? [path.join(path.resolve(process.env['NEXCORE_HOME']), 'backups')]
      : []),
    ...getActiveDatabaseSiblingDirs(db, 'backups'),
    path.resolve(process.cwd(), '.nexcore-demo', 'backups'),
    os.tmpdir(),
  ];
  return dirs;
}

function getAllowedRestoreDirs(db?: DatabaseSync): string[] {
  return [
    process.env['NEXCORE_RESTORE_DIR'] ?? path.join(os.homedir(), '.nexcore', 'restores'),
    process.env['NEXCORE_BACKUP_DIR'] ?? path.join(os.homedir(), '.nexcore', 'backups'),
    ...(process.env['NEXCORE_HOME']
      ? [
          path.join(path.resolve(process.env['NEXCORE_HOME']), 'restores'),
          path.join(path.resolve(process.env['NEXCORE_HOME']), 'backups'),
        ]
      : []),
    ...getActiveDatabaseSiblingDirs(db, 'restores'),
    ...getActiveDatabaseSiblingDirs(db, 'backups'),
    os.tmpdir(),
  ];
}

function assertNotActiveDatabasePath(db: DatabaseSync, resolvedTarget: string): void {
  const dbFiles = db.prepare('PRAGMA database_list;').all() as Array<{ file?: string }>;
  const isWin = process.platform === 'win32';
  const normTarget = isWin ? resolvedTarget.toLowerCase() : resolvedTarget;
  for (const row of dbFiles) {
    if (row.file && row.file !== '') {
      const normDb = isWin ? path.resolve(row.file).toLowerCase() : path.resolve(row.file);
      if (normDb === normTarget) {
        throw new Error('PATH_FORBIDDEN: cannot restore backup directly over active database file');
      }
    }
  }
}

/**
 * Deletes older unpruned backups of the same branch and type beyond retentionCount
 * and marks their pruned_at timestamp in backups_log.
 */
export function autoPruneBackups(
  db: DatabaseSync,
  branchId: string,
  backupType: BackupType,
  retentionCount?: number,
): string[] {
  const keepCount = retentionCount ?? DEFAULT_RETENTION_BY_TYPE[backupType];
  if (keepCount < 1) {
    throw new Error('retentionCount must be >= 1');
  }

  const rows = db
    .prepare(
      `SELECT id, file_path
       FROM backups_log
       WHERE branch_id = ? AND backup_type = ? AND pruned_at IS NULL
       ORDER BY created_at DESC, rowid DESC`,
    )
    .all(branchId, backupType) as Array<{ id: string; file_path: string }>;

  if (rows.length <= keepCount) {
    return [];
  }

  const toPrune = rows.slice(keepCount);
  const prunedAt = new Date().toISOString();
  const prunedIds: string[] = [];

  for (const row of toPrune) {
    fs.rmSync(row.file_path, { force: true });
    db.prepare('UPDATE backups_log SET pruned_at = ? WHERE id = ?').run(prunedAt, row.id);
    prunedIds.push(row.id);
  }

  return prunedIds;
}

/**
 * Creates a consistent SQLite snapshot via VACUUM INTO, encrypts it using AES-256-GCM
 * with Argon2id key derivation and independent random 16-byte salt & 12-byte nonce,
 * verifies the written header is not plaintext SQLite, logs to backups_log, and auto-prunes.
 */
export function createEncryptedBackup(
  db: DatabaseSync,
  options: CreateBackupOptions,
): BackupRecordResult {
  const branchRow = db
    .prepare('SELECT id FROM branches WHERE id = ?')
    .get(options.branchId) as { id: string } | undefined;
  if (!branchRow) {
    throw new Error(`Branch not found: ${options.branchId}`);
  }

  const now = options.now ?? new Date();
  const createdAt = now.toISOString();
  const backupId = `bkp_${crypto.randomUUID()}`;
  const outDir = options.outputDir
    ? assertPathWithinAllowedRoots(options.outputDir, getAllowedBackupDirs(db), {
        label: 'backup output_dir',
        allowExactRoot: true,
      })
    : defaultBackupDirectory(options.branchId);
  fs.mkdirSync(outDir, { recursive: true });

  const filePath = path.join(outDir, `${options.backupType}_${backupId}.nxcbk`);
  const tempSnapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-snap-'));
  const tempSnapshotPath = path.join(tempSnapshotDir, 'snapshot.db');

  try {
    const escapedPath = tempSnapshotPath.replace(/\\/g, '/').replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedPath}';`);

    const plaintextDbBytes = fs.readFileSync(tempSnapshotPath);
    const passphrase = resolveBackupPassphrase(options.passphrase);
    const salt = crypto.randomBytes(SALT_BYTES);
    const nonce = crypto.randomBytes(NONCE_BYTES);
    const key = deriveAes256Key(passphrase, salt);
    const keyFingerprint = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);

    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    const ciphertext = Buffer.concat([cipher.update(plaintextDbBytes), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const encryptedPayload = Buffer.concat([BACKUP_MAGIC, salt, nonce, authTag, ciphertext]);
    fs.writeFileSync(filePath, encryptedPayload);

    const diskHeader = Buffer.alloc(16);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, diskHeader, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    const isPlaintextSqlite = diskHeader
      .subarray(0, SQLITE_HEADER_PREFIX.length)
      .equals(SQLITE_HEADER_PREFIX);
    if (isPlaintextSqlite) {
      throw new Error('Backup encryption verification failed: header matches plaintext SQLite');
    }

    const sha256Checksum = crypto.createHash('sha256').update(encryptedPayload).digest('hex');
    const rowCountSnapshot = collectRowCountSnapshot(db);
    const rpoMs = options.backupType === 'quarter_hourly_local' ? 900_000 : 3_600_000;
    const rtoMs = options.backupType === 'quarter_hourly_local' ? 60_000 : 300_000;

    db.prepare(
      `INSERT INTO backups_log (
        id, branch_id, backup_type, file_path, salt, nonce, key_fingerprint,
        sha256_checksum, row_count_snapshot_json, encryption_verified, verified_restore,
        restore_device_id, rpo_ms, rto_ms, restore_duration_ms, pruned_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, ?, ?, NULL, NULL, ?)`,
    ).run(
      backupId,
      options.branchId,
      options.backupType,
      filePath,
      salt.toString('hex'),
      nonce.toString('hex'),
      keyFingerprint,
      sha256Checksum,
      JSON.stringify(rowCountSnapshot),
      rpoMs,
      rtoMs,
      createdAt,
    );

    const prunedIds = autoPruneBackups(
      db,
      options.branchId,
      options.backupType,
      options.retentionCount,
    );

    let secondaryCopyStatus: 'skipped' | 'copied' | 'warning' = 'skipped';
    let secondaryCopyPath: string | null = null;
    let secondaryWarning: string | null = null;

    if (options.secondaryDir && options.secondaryDir.trim().length > 0) {
      const resolvedSecondary = path.resolve(options.secondaryDir.trim());
      try {
        assertNotActiveDatabasePath(db, resolvedSecondary);
        const parsedRoot = path.parse(resolvedSecondary).root;
        if (parsedRoot && !fs.existsSync(parsedRoot)) {
          secondaryCopyStatus = 'warning';
          secondaryWarning = `Secondary backup drive/folder is unavailable: ${resolvedSecondary}`;
        } else {
          const branchSecondaryDir = path.join(resolvedSecondary, options.branchId);
          fs.mkdirSync(branchSecondaryDir, { recursive: true });
          const destFile = path.join(branchSecondaryDir, path.basename(filePath));
          fs.copyFileSync(filePath, destFile);
          secondaryCopyStatus = 'copied';
          secondaryCopyPath = destFile;
        }
      } catch (copyErr: unknown) {
        secondaryCopyStatus = 'warning';
        secondaryWarning = copyErr instanceof Error ? copyErr.message : String(copyErr);
      }
    }

    return {
      id: backupId,
      branchId: options.branchId,
      backupType: options.backupType,
      filePath,
      salt: salt.toString('hex'),
      nonce: nonce.toString('hex'),
      keyFingerprint,
      sha256Checksum,
      encryptionVerified: true,
      rowCountSnapshot,
      prunedIds,
      createdAt,
      secondaryCopyStatus,
      secondaryCopyPath,
      secondaryWarning,
    };
  } finally {
    fs.rmSync(tempSnapshotDir, { recursive: true, force: true });
  }
}

function decryptBackupPayload(encryptedBuffer: Buffer, passphrase: string, expectedSaltHex: string, expectedNonceHex: string): Buffer {
  if (encryptedBuffer.length <= HEADER_TOTAL_BYTES) {
    throw new Error('BACKUP_CORRUPT: encrypted backup file is truncated');
  }
  const magic = encryptedBuffer.subarray(0, BACKUP_MAGIC.length);
  if (!magic.equals(BACKUP_MAGIC)) {
    throw new Error('BACKUP_CORRUPT: invalid backup magic header');
  }

  const saltStart = BACKUP_MAGIC.length;
  const nonceStart = saltStart + SALT_BYTES;
  const tagStart = nonceStart + NONCE_BYTES;
  const cipherStart = tagStart + AUTH_TAG_BYTES;

  const salt = encryptedBuffer.subarray(saltStart, nonceStart);
  const nonce = encryptedBuffer.subarray(nonceStart, tagStart);
  const authTag = encryptedBuffer.subarray(tagStart, cipherStart);
  const ciphertext = encryptedBuffer.subarray(cipherStart);

  if (salt.toString('hex') !== expectedSaltHex || nonce.toString('hex') !== expectedNonceHex) {
    throw new Error('BACKUP_CORRUPT: header salt/nonce mismatch against backups_log');
  }

  const key = deriveAes256Key(passphrase, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(authTag);

  try {
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (!plaintext.subarray(0, SQLITE_HEADER_PREFIX.length).equals(SQLITE_HEADER_PREFIX)) {
      throw new Error('BACKUP_DECRYPTION_FAILED: decrypted payload is not a valid SQLite file');
    }
    return plaintext;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`BACKUP_DECRYPTION_FAILED: ${msg}`);
  }
}

function getBackupRow(db: DatabaseSync, backupId: string): BackupLogRow {
  const row = db
    .prepare(
      `SELECT id, branch_id, backup_type, file_path, salt, nonce, key_fingerprint,
              sha256_checksum, row_count_snapshot_json, encryption_verified, verified_restore,
              restore_device_id, rpo_ms, rto_ms, restore_duration_ms, pruned_at, created_at
       FROM backups_log
       WHERE id = ?`,
    )
    .get(backupId) as BackupLogRow | undefined;

  if (!row) {
    throw new Error(`Backup record not found: ${backupId}`);
  }
  if (row.pruned_at !== null) {
    throw new Error(`Backup ${backupId} was pruned at ${row.pruned_at}`);
  }
  if (!fs.existsSync(row.file_path)) {
    throw new Error(`Backup file missing on disk: ${row.file_path}`);
  }
  return row;
}

/**
 * Verifies checksum, non-plaintext header, and optional key decryption of a recorded backup.
 */
export function verifyBackupFile(
  db: DatabaseSync,
  backupId: string,
  passphrase?: string,
): VerifyBackupResult {
  const row = getBackupRow(db, backupId);
  const fileBytes = fs.readFileSync(row.file_path);

  const nonPlaintextHeader = !fileBytes
    .subarray(0, SQLITE_HEADER_PREFIX.length)
    .equals(SQLITE_HEADER_PREFIX);
  if (!nonPlaintextHeader) {
    throw new Error('BACKUP_ENCRYPTION_INVALID: file header begins with plaintext SQLite signature');
  }

  const actualSha = crypto.createHash('sha256').update(fileBytes).digest('hex');
  const checksumValid = actualSha === row.sha256_checksum;
  if (!checksumValid) {
    throw new Error('BACKUP_CHECKSUM_MISMATCH: SHA-256 mismatch on encrypted backup');
  }

  let decryptionVerified = false;
  if (passphrase !== undefined) {
    decryptBackupPayload(fileBytes, passphrase, row.salt, row.nonce);
    decryptionVerified = true;
  }

  return {
    backupId: row.id,
    fileExists: true,
    checksumValid,
    nonPlaintextHeader,
    decryptionVerified,
  };
}

/**
 * Verifies an encrypted backup in an isolated temporary SQLite file:
 * checks non-plaintext header, SHA-256 checksum, AES-256-GCM decryption,
 * `PRAGMA integrity_check === 'ok'`, core table presence, and snapshot row counts.
 */
export function verifyBackupDeep(
  db: DatabaseSync,
  backupId: string,
  passphrase?: string,
): DeepVerifyBackupResult {
  const effectivePassphrase = resolveBackupPassphrase(passphrase);
  const row = getBackupRow(db, backupId);
  const base = verifyBackupFile(db, backupId, effectivePassphrase);
  const fileBytes = fs.readFileSync(row.file_path);
  const plaintextDb = decryptBackupPayload(fileBytes, effectivePassphrase, row.salt, row.nonce);

  const tempDbPath = path.join(os.tmpdir(), `nexcore-verify-${crypto.randomUUID()}.db`);
  fs.writeFileSync(tempDbPath, plaintextDb);

  let integrityCheck = 'failed';
  let tableCount = 0;
  try {
    const isolatedDb = openDatabase({ dbPath: tempDbPath });
    try {
      const checkRow = isolatedDb.prepare('PRAGMA integrity_check;').get() as
        | { integrity_check: string }
        | undefined;
      integrityCheck = checkRow?.integrity_check ?? 'failed';
      if (integrityCheck !== 'ok') {
        throw new Error(`BACKUP_CORRUPT: isolated integrity_check failed (${integrityCheck})`);
      }

      const tblRow = isolatedDb
        .prepare(
          "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        )
        .get() as { cnt: number } | undefined;
      tableCount = Number(tblRow?.cnt ?? 0);
      if (tableCount < 61) {
        throw new Error(`BACKUP_CORRUPT: expected >= 61 tables, found ${tableCount}`);
      }

      const expectedCounts = JSON.parse(row.row_count_snapshot_json) as Record<string, number>;
      for (const [table, expectedCount] of Object.entries(expectedCounts)) {
        if (!SNAPSHOT_TABLES.includes(table as (typeof SNAPSHOT_TABLES)[number])) {
          continue;
        }
        const actualRow = isolatedDb.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as {
          cnt: number;
        };
        if (actualRow.cnt !== expectedCount) {
          throw new Error(
            `BACKUP_CORRUPT: table count mismatch for ${table}: expected ${expectedCount}, got ${actualRow.cnt}`,
          );
        }
      }
    } finally {
      isolatedDb.close();
    }
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      const target = `${tempDbPath}${suffix}`;
      if (fs.existsSync(target)) {
        fs.rmSync(target, { force: true });
      }
    }
  }

  return {
    ...base,
    integrityCheck,
    tableCount,
    verifiedAt: new Date().toISOString(),
  };
}

/**
 * Decrypts and restores a backup file to targetPath, validates PRAGMA integrity_check
 * and row counts against row_count_snapshot_json, and updates backups_log.
 */
export function restoreEncryptedBackup(
  db: DatabaseSync,
  options: RestoreBackupOptions,
): RestoreBackupResult {
  const startMs = performance.now();
  const row = getBackupRow(db, options.backupId);

  const deviceRow = db
    .prepare('SELECT id FROM devices WHERE id = ?')
    .get(options.restoreDeviceId) as { id: string } | undefined;
  if (!deviceRow) {
    throw new Error(`Restore device not found: ${options.restoreDeviceId}`);
  }

  const fileBytes = fs.readFileSync(row.file_path);
  const actualSha = crypto.createHash('sha256').update(fileBytes).digest('hex');
  if (actualSha !== row.sha256_checksum) {
    throw new Error('BACKUP_CHECKSUM_MISMATCH: encrypted backup file failed integrity checksum');
  }

  const passphrase = resolveBackupPassphrase(options.passphrase);
  const plaintextDb = decryptBackupPayload(fileBytes, passphrase, row.salt, row.nonce);

  const targetPath = assertPathWithinAllowedRoots(options.targetPath, getAllowedRestoreDirs(db), {
    label: 'backup restore target_path',
    allowedExtensions: ['.db', '.sqlite', '.sqlite3'],
  });
  assertNotActiveDatabasePath(db, targetPath);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, plaintextDb);

  const restoredDb = openDatabase({ dbPath: targetPath });
  let integrityCheck = 'unknown';
  try {
    const checkRow = restoredDb.prepare('PRAGMA integrity_check;').get() as
      | { integrity_check: string }
      | undefined;
    integrityCheck = checkRow?.integrity_check ?? 'failed';
    if (integrityCheck !== 'ok') {
      throw new Error(`Restored database integrity_check failed: ${integrityCheck}`);
    }

    const expectedCounts = JSON.parse(row.row_count_snapshot_json) as Record<string, number>;
    for (const [table, expectedCount] of Object.entries(expectedCounts)) {
      if (!SNAPSHOT_TABLES.includes(table as (typeof SNAPSHOT_TABLES)[number])) {
        continue;
      }
      const actualRow = restoredDb.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as {
        cnt: number;
      };
      if (actualRow.cnt !== expectedCount) {
        throw new Error(
          `Restored table count mismatch for ${table}: expected ${expectedCount}, got ${actualRow.cnt}`,
        );
      }
    }
  } finally {
    restoredDb.close();
  }

  const restoreDurationMs = Math.max(1, Math.round(performance.now() - startMs));
  db.prepare(
    `UPDATE backups_log
     SET verified_restore = 1,
         restore_device_id = ?,
         restore_duration_ms = ?
     WHERE id = ?`,
  ).run(options.restoreDeviceId, restoreDurationMs, options.backupId);

  return {
    backupId: options.backupId,
    targetPath,
    restoreDeviceId: options.restoreDeviceId,
    integrityCheck,
    verifiedRestore: true,
    restoreDurationMs,
  };
}
