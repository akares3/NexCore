#!/usr/bin/env node
/**
 * NexCore docs gate.
 *
 *   node scripts/sync-and-check-docs.mjs sync   -> refresh machine-readable status (knowledge-graph.json)
 *   node scripts/sync-and-check-docs.mjs check  -> fail (exit 1, DOCS_OUT_OF_SYNC) if docs lag behind the last signed phase
 *
 * Source of truth for "last signed phase" = highest git tag `phase-N-accepted`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] ?? 'check';

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

function latestSignedPhase() {
  const out = execFileSync('git', ['tag', '--list', 'phase-*-accepted'], { cwd: ROOT, encoding: 'utf8' });
  const nums = out
    .split(/\r?\n/)
    .map((t) => /^phase-(\d+)-accepted$/.exec(t.trim()))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  if (nums.length === 0) {
    throw new Error('No phase-N-accepted git tags found');
  }
  return Math.max(...nums);
}

function signedCommitForPhase(n) {
  return execFileSync('git', ['rev-parse', '--short', `phase-${n}-accepted^{commit}`], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
}

const GRAPH = 'docs/business/understand/knowledge-graph.json';

function sync(n) {
  const signedCommit = signedCommitForPhase(n);
  let text = read(GRAPH);
  text = text
    .replace(/("signed_phase":\s*)\d+/, `$1${n}`)
    .replace(/("signed_tag":\s*")[^"]*(")/, `$1phase-${n}-accepted$2`)
    .replace(/("signed_commit":\s*")[^"]*(")/, `$1${signedCommit}$2`)
    .replace(/("next_phase":\s*)\d+/, `$1${n + 1}`)
    .replace(/("accepted_phases":\s*")[^"]*(")/, `$10..${n}$2`);
  text = text.replace(/(\{\s*"id":\s*(\d+),[^}]*?"status":\s*")(\w+)(")/g, (_m, pre, id, _old, post) => {
    const phaseId = Number(id);
    const status = phaseId <= n ? 'signed' : phaseId === n + 1 ? 'next' : 'planned';
    return `${pre}${status}${post}`;
  });
  fs.writeFileSync(path.join(ROOT, GRAPH), text, 'utf8');
  console.log(
    `docs:sync OK — knowledge-graph.json aligned to phase-${n}-accepted (${signedCommit}, next: ${n + 1})`,
  );
}

const REQUIRED_FILES = [
  'OWNER_VISION.md',
  'README.md',
  'AGENTS.md',
  'PROJECT_STATUS.md',
  'openspec/config.yaml',
  'docs/00-INDEX.md',
  'docs/architecture/PROCESS.md',
  'docs/architecture/03-HARNESS-AND-PLUGIN-ARCHITECTURE.md',
  'docs/architecture/04-OPERATIONS-AND-DEPLOYMENT-GUIDE.md',
  'docs/architecture/05-EXECUTION-ROADMAP.md',
  'docs/architecture/06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md',
  'docs/business/01-EXECUTIVE-PITCH.md',
  'docs/business/02-PRODUCT-CATALOG-AND-CONTROLS.md',
  'docs/business/nexcore-map.html',
  'docs/business/pitch-deck.html',
  GRAPH,
];

const RANGE_FILES = [
  'AGENTS.md',
  'PROJECT_STATUS.md',
  'openspec/config.yaml',
  'docs/00-INDEX.md',
  'docs/business/02-PRODUCT-CATALOG-AND-CONTROLS.md',
  'docs/architecture/05-EXECUTION-ROADMAP.md',
  'OWNER_VISION.md',
];

const LINK_FILES = [
  'README.md',
  'PROJECT_STATUS.md',
  'OWNER_VISION.md',
  'docs/00-INDEX.md',
  'docs/architecture/PROCESS.md',
  'docs/architecture/03-HARNESS-AND-PLUGIN-ARCHITECTURE.md',
  'docs/architecture/04-OPERATIONS-AND-DEPLOYMENT-GUIDE.md',
  'docs/architecture/05-EXECUTION-ROADMAP.md',
  'docs/architecture/06-ERPNEXT-BENCHMARK-AND-GAP-MATRIX.md',
  'docs/business/02-PRODUCT-CATALOG-AND-CONTROLS.md',
];

function check(n) {
  const problems = [];

  for (const rel of REQUIRED_FILES) {
    if (!exists(rel)) problems.push(`missing required file: ${rel}`);
  }

  // "phase-0-accepted ... phase-M-accepted" ranges must end at the latest signed phase.
  const rangeRe = /phase-0-accepted[`*\s]*(?:→|->|…|\.\.\.|←|through|حتى|إلى)[`*\s]*phase-(\d+)-accepted/g;
  for (const rel of RANGE_FILES) {
    if (!exists(rel)) continue;
    for (const m of read(rel).matchAll(rangeRe)) {
      if (Number(m[1]) !== n) {
        problems.push(`${rel}: signed range ends at phase-${m[1]}-accepted but latest signed is phase-${n}-accepted`);
      }
    }
  }

  for (const rel of ['PROJECT_STATUS.md', 'docs/00-INDEX.md', 'openspec/config.yaml']) {
    if (exists(rel) && !read(rel).includes(`phase-${n}-accepted`)) {
      problems.push(`${rel}: does not mention phase-${n}-accepted`);
    }
  }

  if (exists(GRAPH)) {
    const g = JSON.parse(read(GRAPH));
    const expectedCommit = signedCommitForPhase(n);
    if (g.verified_baseline?.signed_phase !== n) {
      problems.push(`${GRAPH}: signed_phase=${g.verified_baseline?.signed_phase}, expected ${n} (run pnpm docs:sync)`);
    }
    if (g.verified_baseline?.signed_commit !== expectedCommit) {
      problems.push(
        `${GRAPH}: signed_commit=${g.verified_baseline?.signed_commit}, expected ${expectedCommit} (run pnpm docs:sync)`,
      );
    }
    if (g.verified_baseline?.next_phase !== n + 1) {
      problems.push(`${GRAPH}: next_phase should be ${n + 1} (run pnpm docs:sync)`);
    }
  }

  // Historical artifacts for signed phase N live in docs/history/ (from Phase 10+, specs live in openspec/changes/)
  const requiredSignedArtifacts = [
    `docs/history/reviews/phase-${n}-review.md`,
    `docs/history/diagrams/phase-${n}.html`,
  ];
  if (n <= 9) {
    requiredSignedArtifacts.push(`docs/history/phases/phase-${n}-plan.md`);
  }
  for (const rel of requiredSignedArtifacts) {
    if (!exists(rel)) problems.push(`missing signed-phase artifact: ${rel}`);
  }

  if (exists('OWNER_VISION.md') && !/سجل تحديثات الرؤية/.test(read('OWNER_VISION.md'))) {
    problems.push('OWNER_VISION.md: Vision Change Log section missing');
  }

  // Broken local markdown links across entry-point, architecture, and business docs.
  const linkRe = /\]\((\.{1,2}\/[^)#\s]+)(?:#[^)]*)?\)/g;
  for (const rel of LINK_FILES) {
    if (!exists(rel)) continue;
    const dir = path.dirname(path.join(ROOT, rel));
    for (const m of read(rel).matchAll(linkRe)) {
      if (!fs.existsSync(path.resolve(dir, decodeURIComponent(m[1])))) {
        problems.push(`${rel}: broken link -> ${m[1]}`);
      }
    }
  }

  if (problems.length > 0) {
    console.error('FAIL: DOCS_OUT_OF_SYNC');
    for (const p of problems) console.error(` - ${p}`);
    console.error('Fix the docs (or run `pnpm docs:sync` for the machine-readable status), then re-run `pnpm docs:check`.');
    process.exit(1);
  }
  console.log(`docs:check OK — all docs aligned to phase-${n}-accepted`);
}

const n = latestSignedPhase();
if (mode === 'sync') {
  sync(n);
} else if (mode === 'check') {
  check(n);
} else {
  console.error('Usage: node scripts/sync-and-check-docs.mjs <sync|check>');
  process.exit(2);
}
