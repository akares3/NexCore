#!/usr/bin/env node
/**
 * Unified NexCore quality gate runner:
 *   node scripts/gate.mjs fast
 *   node scripts/gate.mjs full
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] ?? 'fast';

function buildChildEnv() {
  const env = { ...process.env };
  const pathKey =
    Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const currentPath = env[pathKey] ?? '';
  let hasGit = false;
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', env });
    hasGit = true;
  } catch {
    hasGit = false;
  }
  if (!hasGit) {
    const candidateDirs = [
      'C:\\Program Files\\Git\\cmd',
      'C:\\Program Files (x86)\\Git\\cmd',
      'D:\\Tools\\cmder\\vendor\\git-for-windows\\cmd',
    ];
    for (const dir of candidateDirs) {
      if (fs.existsSync(path.join(dir, 'git.exe'))) {
        env[pathKey] = `${dir}${path.delimiter}${currentPath}`;
        break;
      }
    }
  }
  return env;
}

const CHILD_ENV = buildChildEnv();
const PNPM_CMD = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

function runStep(label, command, args) {
  console.log(`\n=== [gate:${mode}] ${label} ===`);
  const useShell = process.platform === 'win32' && command.endsWith('.cmd');
  const res = spawnSync(command, args, {
    cwd: ROOT,
    env: CHILD_ENV,
    stdio: 'inherit',
    shell: useShell,
  });
  if (res.error) {
    console.error(`[gate:${mode}] ERROR launching ${label}: ${res.error.message}`);
    process.exit(1);
  }
  if (typeof res.status === 'number' && res.status !== 0) {
    console.error(`[gate:${mode}] FAILED at step: ${label} (exit=${res.status})`);
    process.exit(res.status);
  }
}

function latestSignedPhase() {
  const out = execFileSync('git', ['tag', '--list', 'phase-*-accepted'], {
    cwd: ROOT,
    env: CHILD_ENV,
    encoding: 'utf8',
  });
  const nums = out
    .split(/\r?\n/)
    .map((line) => /^phase-(\d+)-accepted$/.exec(line.trim()))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  if (nums.length === 0) {
    throw new Error('No phase-N-accepted git tags found');
  }
  return Math.max(...nums);
}

function runFastGate() {
  runStep('typecheck', PNPM_CMD, ['typecheck']);
  runStep('lint', PNPM_CMD, ['lint']);
  runStep('lint:parity', PNPM_CMD, ['lint:parity']);
  runStep('lint:boundaries', PNPM_CMD, ['lint:boundaries']);
  runStep('lint:forbidden', PNPM_CMD, ['lint:forbidden']);
  runStep('unit & integration tests', PNPM_CMD, ['test']);
  runStep('build', PNPM_CMD, ['build']);
  runStep('docs:check', PNPM_CMD, ['docs:check']);
}

function runFullGate() {
  runFastGate();
  runStep('test:mutation', PNPM_CMD, ['test:mutation']);
  runStep('weigh:dist', PNPM_CMD, ['weigh:dist']);
  runStep('Playwright E2E', PNPM_CMD, ['test:e2e']);
  const latestPhase = latestSignedPhase();
  runStep(`verify-signoff (phase-${latestPhase}-accepted)`, process.execPath, [
    path.join(ROOT, 'scripts', 'verify-signoff.mjs'),
    '--phase',
    String(latestPhase),
  ]);
}

if (mode === 'fast') {
  runFastGate();
  console.log('\n[gate:fast] ALL CHECKS PASSED (exit 0).');
} else if (mode === 'full') {
  runFullGate();
  console.log('\n[gate:full] ALL CHECKS PASSED (exit 0).');
} else {
  console.error('Usage: node scripts/gate.mjs <fast|full>');
  process.exit(2);
}
