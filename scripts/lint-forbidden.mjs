#!/usr/bin/env node
/**
 * Cross-platform forbidden pattern scanner (pure Node, no bash/rg dependency).
 * Scans packages/, modules/, apps/, and e2e/ for banned lint/type/mock escapes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_ROOTS = ['packages', 'modules', 'apps', 'e2e'];
const IGNORE_DIRS = new Set([
  'node_modules',
  'dist',
  '.turbo',
  'coverage',
  'playwright-report',
  'test-results',
]);
const FILE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const ALWAYS_BANNED_RE = /\b(?:eslint-disable|vi\.mock|jest\.mock)\b|@ts-ignore/;
const TS_EXPECT_ERROR_RE = /@ts-expect-error/;

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      walkFiles(full, out);
    } else if (entry.isFile() && FILE_EXT_RE.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function main() {
  const violations = [];
  let scanned = 0;

  for (const rootRel of SCAN_ROOTS) {
    const rootAbs = path.join(ROOT, rootRel);
    for (const filePath of walkFiles(rootAbs)) {
      scanned += 1;
      const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
      const isTypeTest = rel.endsWith('.test-d.ts');
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? '';
        if (ALWAYS_BANNED_RE.test(line)) {
          violations.push(`${rel}:${i + 1}: ${line.trim()}`);
        } else if (!isTypeTest && TS_EXPECT_ERROR_RE.test(line)) {
          violations.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
      }
    }
  }

  if (violations.length > 0) {
    console.error(`[lint:forbidden] FAIL — found ${violations.length} forbidden pattern(s):`);
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(`[lint:forbidden] PASS — scanned ${scanned} source/test files with 0 violations.`);
}

main();
