import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function normalizePosixPath(rawPath) {
  if (!rawPath) return rawPath;
  if (process.platform === 'win32') {
    if (rawPath.startsWith('/tmp/')) {
      const tmpBase = process.env['TEMP'] ?? process.env['TMP'] ?? os.tmpdir();
      return path.resolve(tmpBase, rawPath.slice('/tmp/'.length));
    }
    const match = /^\/([a-zA-Z])\/(.*)$/.exec(rawPath);
    if (match && match[1] && match[2] !== undefined) {
      return path.resolve(`${match[1].toUpperCase()}:/${match[2]}`);
    }
  }
  return path.resolve(rawPath);
}

export function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || !arg.startsWith('--')) continue;
    const eqIdx = arg.indexOf('=');
    if (eqIdx !== -1) {
      flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
    } else {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = 'true';
      }
    }
  }
  return flags;
}

export function verifyManifestAgainstJunit(phaseStr, manifestPath, junitPath) {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifest file missing: ${manifestPath}`);
  }
  if (!fs.existsSync(junitPath)) {
    throw new Error(`JUnit XML missing: ${junitPath}`);
  }

  const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const phaseEntry = manifest?.phases?.[String(phaseStr)];
  if (!phaseEntry || !Array.isArray(phaseEntry.tests) || phaseEntry.tests.length === 0) {
    throw new Error(`No manifest tests found for phase ${phaseStr}`);
  }

  const junitXml = fs.readFileSync(junitPath, 'utf8');
  if (!junitXml.trim()) {
    throw new Error(`JUnit XML is empty: ${junitPath}`);
  }

  const attrChecks = ['failures', 'errors', 'skipped'];
  for (const attr of attrChecks) {
    const regex = new RegExp(`\\b${attr}="(\\d+)"`, 'g');
    let match;
    while ((match = regex.exec(junitXml)) !== null) {
      const count = Number.parseInt(match[1], 10);
      if (count > 0) {
        throw new Error(`JUnit XML reports ${attr}=${count} (> 0)`);
      }
    }
  }

  if (/<failure\b|<error\b|<skipped\b/i.test(junitXml)) {
    throw new Error('JUnit XML contains failure, error, or skipped elements');
  }

  const testcaseNames = [];
  const testcaseRegex = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  let tcMatch;
  while ((tcMatch = testcaseRegex.exec(junitXml)) !== null) {
    const attrs = tcMatch[1] ?? '';
    const inner = tcMatch[2] ?? '';
    if (/<failure\b|<error\b|<skipped\b/i.test(inner)) {
      throw new Error(`JUnit testcase did not pass: ${attrs}`);
    }
    const nameMatch = /\bname="([^"]+)"/.exec(attrs);
    if (nameMatch && nameMatch[1]) {
      testcaseNames.push(nameMatch[1]);
    }
  }

  if (testcaseNames.length === 0) {
    throw new Error('No <testcase> entries found in JUnit XML');
  }

  const verifiedIds = [];
  for (const testSpec of phaseEntry.tests) {
    const testId = testSpec.test_id;
    const found = testcaseNames.some((name) => name.includes(testId));
    if (!found) {
      throw new Error(`Required manifest test_id "${testId}" missing from passing JUnit testcases`);
    }
    verifiedIds.push(testId);
  }

  return verifiedIds;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  const flags = parseFlags(process.argv.slice(2));
  const phase = flags['phase'];
  const manifestArg = flags['manifest'];
  const junitArg = flags['junit'];

  if (phase === undefined || !manifestArg || !junitArg) {
    console.error('Usage: node scripts/verify-manifest.mjs --phase <N> --manifest <path> --junit <path>');
    process.exit(1);
  }

  try {
    const verifiedIds = verifyManifestAgainstJunit(
      phase,
      normalizePosixPath(manifestArg),
      normalizePosixPath(junitArg),
    );
    console.log(JSON.stringify({ ok: true, phase: Number(phase), verified_test_ids: verifiedIds }));
    process.exit(0);
  } catch (err) {
    console.error(`verify-manifest failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
