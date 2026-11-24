import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const PROTECTED_TABLES = [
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

function stripCommentsFallback(sourceCode) {
  const out = [];
  const len = sourceCode.length;
  let i = 0;
  let quote = null;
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
      if (ch === quote) quote = null;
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

function scanPluginDirectoryFallback(pluginDir, excludeBasenames = []) {
  const excluded = new Set(excludeBasenames);
  const collect = (dir) => {
    if (!fs.existsSync(dir)) return [];
    const results = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'dist') {
          results.push(...collect(full));
        }
      } else if (entry.isFile() && /\.(ts|tsx|mts|js|mjs)$/.test(entry.name)) {
        if (!excluded.has(entry.name)) results.push(full);
      }
    }
    return results;
  };

  const files = collect(pluginDir);
  const violations = [];
  const pattern = `\\b(?:INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|UPDATE(?:\\s+OR\\s+\\w+)?|DELETE\\s+FROM|REPLACE\\s+INTO)\\s+["'\`]?(${PROTECTED_TABLES.join('|')})["'\`]?\\b`;

  for (const file of files) {
    const stripped = stripCommentsFallback(fs.readFileSync(file, 'utf8'));
    const regex = new RegExp(pattern, 'gi');
    let match;
    while ((match = regex.exec(stripped)) !== null) {
      let line = 1;
      for (let i = 0; i < match.index; i += 1) {
        if (stripped.charCodeAt(i) === 10) line += 1;
      }
      violations.push({
        file_path: file,
        line,
        table_name: String(match[1]).toLowerCase(),
        statement_snippet: match[0].replace(/\s+/g, ' ').trim().slice(0, 140),
      });
    }
  }
  return { ok: violations.length === 0, scanned_files: files.length, violations };
}

async function loadBoundaryScanner() {
  const distPath = path.join(ROOT_DIR, 'packages', 'plugin-harness', 'dist', 'boundary-guard.js');
  if (fs.existsSync(distPath)) {
    return await import(pathToFileURL(distPath).href);
  }
  return { scanPluginDirectory: scanPluginDirectoryFallback };
}

async function main() {
  const { scanPluginDirectory } = await loadBoundaryScanner();

  const targets = [
    {
      dir: path.join(ROOT_DIR, 'packages', 'plugin-harness', 'src'),
      exclude: [],
    },
    {
      dir: path.join(ROOT_DIR, 'packages', 'nexpilot', 'src'),
      exclude: [],
    },
    {
      dir: path.join(ROOT_DIR, 'apps', 'web-shell', 'src'),
      exclude: ['demo-seed.ts'],
    },
    {
      dir: path.join(ROOT_DIR, 'apps', 'desktop', 'src'),
      exclude: [],
    },
    {
      dir: path.join(ROOT_DIR, 'apps', 'owner-pwa', 'src'),
      exclude: [],
    },
  ];

  let totalScanned = 0;
  const allViolations = [];

  for (const target of targets) {
    if (!fs.existsSync(target.dir)) {
      continue;
    }
    const result = scanPluginDirectory(target.dir, target.exclude);
    totalScanned += result.scanned_files;
    allViolations.push(...result.violations);
  }

  const report = {
    ok: allViolations.length === 0,
    scanned_files: totalScanned,
    violations: allViolations,
  };

  if (!report.ok) {
    console.error(JSON.stringify(report, null, 2));
    process.exit(1);
  }

  console.log(JSON.stringify(report));
}

main().catch((err) => {
  console.error(
    `lint-plugin-boundaries failed: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
