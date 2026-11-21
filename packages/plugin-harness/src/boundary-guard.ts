import fs from 'node:fs';
import path from 'node:path';
import type { BoundaryScanResult, BoundaryViolation } from './types.js';

/**
 * Financial & security kernel tables that plugins must NEVER mutate via direct SQL.
 * All writes to these tables must go through registered Kernel `defineAction` APIs.
 */
export const PROTECTED_KERNEL_TABLES: readonly string[] = [
  'journal_entries',
  'journal_lines',
  'accounts',
  'stock_movements',
  'audit_logs',
  'users',
  'roles',
  'role_permissions',
  'branch_tax_policies',
];

const TABLE_ALTERNATION = PROTECTED_KERNEL_TABLES.join('|');
const DIRECT_SQL_WRITE_REGEX = new RegExp(
  `\\b(?:INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|UPDATE(?:\\s+OR\\s+\\w+)?|DELETE\\s+FROM|REPLACE\\s+INTO)\\s+["'\`]?(${TABLE_ALTERNATION})["'\`]?\\b`,
  'i',
);

/**
 * Scans a single TypeScript/JavaScript source string for illegal direct SQL writes to protected Kernel tables.
 */
export function scanSourceForBoundaryViolations(
  filePath: string,
  sourceCode: string,
): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];
  const lines = sourceCode.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? '';
    const match = DIRECT_SQL_WRITE_REGEX.exec(lineText);
    if (match && match[1]) {
      violations.push({
        file_path: filePath,
        line: i + 1,
        table_name: match[1].toLowerCase(),
        statement_snippet: lineText.trim().slice(0, 140),
      });
    }
  }

  return violations;
}

function collectTsFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const results: string[] = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') {
        continue;
      }
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx|mts|js|mjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Recursively scans a plugin directory to enforce Kernel isolation at build/test time.
 */
export function scanPluginDirectory(pluginDir: string): BoundaryScanResult {
  const files = collectTsFiles(pluginDir);
  const violations: BoundaryViolation[] = [];

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    violations.push(...scanSourceForBoundaryViolations(file, content));
  }

  return {
    ok: violations.length === 0,
    scanned_files: files.length,
    violations,
  };
}
