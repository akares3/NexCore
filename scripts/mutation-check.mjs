import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const VITEST_ENTRY = path.join(ROOT_DIR, 'node_modules', 'vitest', 'vitest.mjs');
const VITEST_CONFIG_MOD = pathToFileURL(
  path.join(ROOT_DIR, 'node_modules', 'vitest', 'dist', 'config.js'),
).href;

function copyDirRecursive(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.turbo') {
        continue;
      }
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function collectWorkspaceAliases(tempRoot) {
  const aliases = {};
  for (const group of ['packages', 'modules']) {
    const groupDir = path.join(ROOT_DIR, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgDir = path.join(groupDir, entry.name);
      const pkgJsonPath = path.join(pkgDir, 'package.json');
      const srcDir = path.join(pkgDir, 'src');
      const srcIndex = path.join(srcDir, 'index.ts');
      if (!fs.existsSync(pkgJsonPath) || !fs.existsSync(srcIndex)) continue;

      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      const tempPkgSrc = path.join(tempRoot, group, entry.name, 'src');
      copyDirRecursive(srcDir, tempPkgSrc);

      if (typeof pkgJson.name === 'string' && pkgJson.name.length > 0) {
        aliases[pkgJson.name] = path.join(tempPkgSrc, 'index.ts');
      }
    }
  }
  return aliases;
}

function walkTestFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.turbo') {
        continue;
      }
      results.push(...walkTestFiles(full));
    } else if (entry.isFile() && /\.test\.ts$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function findOfflineLicenseTestFile() {
  const searchDirs = [
    path.join(ROOT_DIR, 'packages', 'plugin-harness', 'test'),
    path.join(ROOT_DIR, 'apps', 'web-shell', 'test'),
    path.join(ROOT_DIR, 'acceptance', 'phase-11'),
  ];
  const pattern = /OfflineEd25519LicenseProvider|INVALID_LICENSE_SIGNATURE|LICENSE_EXPIRED|NEXCORE-LIC-V1/;
  for (const dir of searchDirs) {
    for (const file of walkTestFiles(dir).sort()) {
      const content = fs.readFileSync(file, 'utf8');
      if (pattern.test(content)) {
        return path.relative(ROOT_DIR, file).split(path.sep).join('/');
      }
    }
  }
  return null;
}

const MUTATION_TARGETS = [
  {
    id: 'tax',
    label: 'Accounting 5-step VAT calculation (tax-and-rounding.ts)',
    sourceRel: 'modules/accounting/src/tax-and-rounding.ts',
    resolveTestRel: () => 'modules/accounting/test/vat-service-5step-and-triggers.test.ts',
    mutate: (src) => {
      const re = /const\s+step4Vat\s*=\s*Math\.round\([^;]+\);/;
      if (!re.test(src)) return null;
      return src.replace(re, 'const step4Vat = 0;');
    },
  },
  {
    id: 'retail',
    label: 'POS below-cost sale guard (retail-actions.ts)',
    sourceRel: 'modules/pos/src/actions/retail-actions.ts',
    resolveTestRel: () => 'packages/plugin-harness/test/milestone1-harness-stock-crm.test.ts',
    mutate: (src) => {
      const re = /if\s*\(\s*isBelowCost\s*&&\s*!input\.allow_below_cost\s*\)\s*\{/;
      if (!re.test(src)) return null;
      return src.replace(re, 'if (false && isBelowCost && !input.allow_below_cost) {');
    },
  },
  {
    id: 'entitlement',
    label: 'Plugin entitlement PLUGIN_DISABLED guard (action-entitlement-guard.ts)',
    sourceRel: 'packages/plugin-harness/src/action-entitlement-guard.ts',
    resolveTestRel: () => 'apps/web-shell/test/pre-phase10-plugin-runtime.test.ts',
    mutate: (src) => {
      const re = /const\s+enabled\s*=\s*registry\.isPluginEnabled\([^)]+\);\s*\r?\n\s*if\s*\(\s*!enabled\s*\)\s*\{/;
      const match = re.exec(src);
      if (!match) return null;
      return src.replace(re, (full) => full.replace('if (!enabled)', 'if (false && !enabled)'));
    },
  },
  {
    id: 'license',
    label: 'Offline Ed25519 signature & expiry lock (offline-license.ts)',
    sourceRel: 'packages/plugin-harness/src/offline-license.ts',
    resolveTestRel: findOfflineLicenseTestFile,
    mutate: (src) => {
      const verifyRe = /\bcrypto\.verify\s*\(/;
      if (verifyRe.test(src)) {
        return src.replace(verifyRe, '((..._ignored: readonly unknown[]) => true)(');
      }
      const namedVerifyRe = /\bverify\s*\(\s*null\s*,/;
      if (namedVerifyRe.test(src)) {
        return src.replace(namedVerifyRe, '((..._ignored: readonly unknown[]) => true)(null,');
      }
      return null;
    },
  },
  {
    id: 'proposal',
    label: 'NexPilot proposal Owner PIN guard (proposal-gate.ts)',
    sourceRel: 'packages/plugin-harness/src/proposal-gate.ts',
    resolveTestRel: () => 'packages/nexpilot/test/phase9-mcp-rbac-proposal.test.ts',
    mutate: (src) => {
      const re = /if\s*\(\s*!pinData\.authenticated\s*\)\s*\{/;
      if (!re.test(src)) return null;
      return src.replace(re, 'if (false && !pinData.authenticated) {');
    },
  },
];

function writeTempVitestConfig(tempRoot, aliases) {
  const configPath = path.join(tempRoot, 'vitest.mutation.config.mjs');
  const configSource = `import { defineConfig } from ${JSON.stringify(VITEST_CONFIG_MOD)};

function externalizeNodeSqlitePlugin() {
  return {
    name: 'externalize-node-sqlite',
    enforce: 'pre',
    resolveId(source) {
      if (source === 'node:sqlite' || source === 'sqlite') {
        return { id: 'node:sqlite', external: true };
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [externalizeNodeSqlitePlugin()],
  ssr: {
    external: ['node:sqlite'],
  },
  resolve: {
    alias: ${JSON.stringify(aliases, null, 2)},
  },
  test: {
    environment: 'node',
    testTimeout: 20000,
  },
});
`;
  fs.writeFileSync(configPath, configSource, 'utf8');
  return configPath;
}

function runVitestAgainstTempConfig(configPath, testRel) {
  try {
    execFileSync(
      process.execPath,
      [VITEST_ENTRY, 'run', '--config', configPath, testRel],
      {
        cwd: ROOT_DIR,
        stdio: 'pipe',
        shell: false,
        env: {
          ...process.env,
          VITEST: 'true',
          NODE_ENV: 'test',
        },
      },
    );
    return { exitCode: 0, output: '' };
  } catch (err) {
    const stdout = err && typeof err === 'object' && 'stdout' in err ? String(err.stdout ?? '') : '';
    const stderr = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr ?? '') : '';
    const status = err && typeof err === 'object' && typeof err.status === 'number' ? err.status : 1;
    return { exitCode: status || 1, output: `${stdout}\n${stderr}`.trim() };
  }
}

function parseArgs(argv) {
  const onlyArg = argv.find((a) => a.startsWith('--only='));
  const allowPending = argv.includes('--allow-pending');
  const onlyIds = onlyArg
    ? new Set(
        onlyArg
          .slice('--only='.length)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;
  return { onlyIds, allowPending };
}

function main() {
  if (!fs.existsSync(VITEST_ENTRY)) {
    console.error(`ERROR: vitest binary not found at ${VITEST_ENTRY}`);
    process.exit(1);
  }

  const { onlyIds, allowPending } = parseArgs(process.argv.slice(2));
  const selectedTargets = onlyIds
    ? MUTATION_TARGETS.filter((t) => onlyIds.has(t.id))
    : MUTATION_TARGETS;

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-mutation-'));
  const results = [];
  let hasFailures = false;

  try {
    const aliases = collectWorkspaceAliases(tempRoot);
    const configPath = writeTempVitestConfig(tempRoot, aliases);

    console.log(`=== NexCore Isolated Mutation Check (Temp Root: ${tempRoot}) ===`);

    for (const target of selectedTargets) {
      const repoSourceAbs = path.join(ROOT_DIR, target.sourceRel);
      const tempSourceAbs = path.join(tempRoot, target.sourceRel);
      const testRel = target.resolveTestRel();

      if (!fs.existsSync(repoSourceAbs) || !fs.existsSync(tempSourceAbs)) {
        const status = allowPending ? 'pending_target_missing' : 'error_missing_target';
        if (!allowPending) hasFailures = true;
        results.push({ id: target.id, source: target.sourceRel, status, killed: false });
        console.log(` [${status}] ${target.label}: missing ${target.sourceRel}`);
        continue;
      }

      if (!testRel || !fs.existsSync(path.join(ROOT_DIR, testRel))) {
        const status = allowPending ? 'pending_test_missing' : 'error_missing_test';
        if (!allowPending) hasFailures = true;
        results.push({ id: target.id, source: target.sourceRel, status, killed: false });
        console.log(` [${status}] ${target.label}: missing matching test file`);
        continue;
      }

      const originalSource = fs.readFileSync(tempSourceAbs, 'utf8');
      const mutatedSource = target.mutate(originalSource);
      if (!mutatedSource || mutatedSource === originalSource) {
        hasFailures = true;
        results.push({
          id: target.id,
          source: target.sourceRel,
          test: testRel,
          status: 'error_mutant_pattern_unmatched',
          killed: false,
        });
        console.log(` [FAIL] ${target.label}: mutation pattern did not match`);
        continue;
      }

      try {
        fs.writeFileSync(tempSourceAbs, mutatedSource, 'utf8');
        const run = runVitestAgainstTempConfig(configPath, testRel);
        const killed = run.exitCode !== 0;
        if (!killed) {
          hasFailures = true;
        }
        results.push({
          id: target.id,
          source: target.sourceRel,
          test: testRel,
          status: killed ? 'killed' : 'survived',
          exit_code: run.exitCode,
          killed,
        });
        console.log(
          ` [${killed ? 'KILLED' : 'SURVIVED'}] ${target.label} -> ${testRel} (exit=${run.exitCode})`,
        );
      } finally {
        fs.writeFileSync(tempSourceAbs, originalSource, 'utf8');
      }
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  const summary = {
    ok: !hasFailures,
    total_mutants: results.length,
    killed_count: results.filter((r) => r.killed).length,
    survived_count: results.filter((r) => r.status === 'survived').length,
    results,
  };
  console.log(JSON.stringify(summary, null, 2));

  if (hasFailures) {
    process.exitCode = 1;
  }
}

main();
