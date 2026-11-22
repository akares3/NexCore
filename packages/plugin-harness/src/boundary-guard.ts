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
const DIRECT_SQL_WRITE_PATTERN = `\\b(?:INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|UPDATE(?:\\s+OR\\s+\\w+)?|DELETE\\s+FROM|REPLACE\\s+INTO)\\s+["'\`]?(${TABLE_ALTERNATION})["'\`]?\\b`;

/**
 * Strips // line comments and /* ... *\/ block comments outside string/template literals
 * while preserving exact line breaks so 1-based line numbers remain accurate.
 */
export function stripCommentsPreservingLines(sourceCode: string): string {
  const out: string[] = [];
  const len = sourceCode.length;
  let i = 0;
  let quote: "'" | '"' | '`' | null = null;

  while (i < len) {
    const ch = sourceCode[i] ?? '';
    const next = sourceCode[i + 1] ?? '';

    if (quote !== null) {
      out.push(ch);
      if (ch === '\\' && i + 1 < len) {
        out.push(next);
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out.push(ch);
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      out.push(' ', ' ');
      i += 2;
      while (i < len && sourceCode[i] !== '\n') {
        out.push(sourceCode[i] === '\r' ? '\r' : ' ');
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      while (i < len) {
        const cur = sourceCode[i] ?? '';
        const nxt = sourceCode[i + 1] ?? '';
        if (cur === '*' && nxt === '/') {
          out.push(' ', ' ');
          i += 2;
          break;
        }
        out.push(cur === '\n' || cur === '\r' ? cur : ' ');
        i += 1;
      }
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return out.join('');
}

function lineNumberAtOffset(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

/**
 * Scans a single TypeScript/JavaScript source string for illegal direct SQL writes to protected Kernel tables,
 * including multiline statements while ignoring comments.
 */
export function scanSourceForBoundaryViolations(
  filePath: string,
  sourceCode: string,
): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];
  const stripped = stripCommentsPreservingLines(sourceCode);
  const regex = new RegExp(DIRECT_SQL_WRITE_PATTERN, 'gi');

  let match: RegExpExecArray | null;
  while ((match = regex.exec(stripped)) !== null) {
    const tableName = match[1];
    if (!tableName) continue;

    const startOffset = match.index;
    const lineNum = lineNumberAtOffset(stripped, startOffset);
    const snippet = match[0].replace(/\s+/g, ' ').trim().slice(0, 140);

    violations.push({
      file_path: filePath,
      line: lineNum,
      table_name: tableName.toLowerCase(),
      statement_snippet: snippet,
    });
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
export function scanPluginDirectory(
  pluginDir: string,
  excludeBasenames: readonly string[] = [],
): BoundaryScanResult {
  const excluded = new Set(excludeBasenames);
  const files = collectTsFiles(pluginDir).filter((file) => !excluded.has(path.basename(file)));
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
