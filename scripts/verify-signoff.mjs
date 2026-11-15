import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizePosixPath, parseFlags } from './verify-manifest.mjs';

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readReviewerSecret() {
  const fromEnv = process.env['OPENCODE_REVIEWER_SECRET'];
  if (fromEnv && fromEnv.trim() !== '') {
    return fromEnv.trim();
  }
  const secretPath = path.join(os.homedir(), '.nexcore_reviewer_secret');
  if (!fs.existsSync(secretPath)) {
    throw new Error(`Reviewer secret missing at ${secretPath}`);
  }
  const secret = fs.readFileSync(secretPath, 'utf8').trim();
  if (!secret) {
    throw new Error(`Reviewer secret file is empty: ${secretPath}`);
  }
  return secret;
}

function main() {
  const flags = parseFlags(process.argv.slice(2));
  const phase = flags['phase'];
  if (phase === undefined) {
    console.error('Usage: node scripts/verify-signoff.mjs --phase <N>');
    process.exit(1);
  }

  const acceptanceRoot = process.env['NEXCORE_ACCEPTANCE_DIR']
    ? normalizePosixPath(process.env['NEXCORE_ACCEPTANCE_DIR'])
    : path.join(os.homedir(), 'nexcore-acceptance');

  const phaseDir = path.join(acceptanceRoot, `phase-${phase}`);
  const resultPath = path.join(phaseDir, 'acceptance-result.json');
  const signoffPath = path.join(phaseDir, 'signoff.json');

  if (!fs.existsSync(resultPath) || !fs.existsSync(signoffPath)) {
    throw new Error(`Missing acceptance-result.json or signoff.json in ${phaseDir}`);
  }

  const tagName = `phase-${phase}-accepted`;
  const tagTarget = execFileSync(
    'git',
    ['rev-list', '-n', '1', `refs/tags/${tagName}`],
    { encoding: 'utf8' },
  ).trim();

  const acceptanceResult = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  const signoff = JSON.parse(fs.readFileSync(signoffPath, 'utf8'));

  if (tagTarget !== signoff.commit_hash || signoff.commit_hash !== acceptanceResult.commit_hash) {
    throw new Error(`Tag commit mismatch for ${tagName}`);
  }

  const junitSha = sha256File(normalizePosixPath(acceptanceResult.junit_path));
  const featureListSha = sha256File(normalizePosixPath(acceptanceResult.feature_list_path));
  if (junitSha !== signoff.junit_sha256 || featureListSha !== signoff.feature_list_sha256) {
    throw new Error('File SHA-256 mismatch against signoff.json');
  }

  const secret = readReviewerSecret();
  const canonicalPayload = JSON.stringify({
    phase: Number(phase),
    commit_hash: signoff.commit_hash,
    junit_sha256: junitSha,
    feature_list_sha256: featureListSha,
  });

  const expectedHmac = crypto
    .createHmac('sha256', secret)
    .update(canonicalPayload)
    .digest('hex');

  const actualBuf = Buffer.from(String(signoff.signature_hmac_sha256), 'utf8');
  const expectedBuf = Buffer.from(expectedHmac, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    throw new Error('Invalid HMAC signature in signoff.json');
  }

  console.log(`Verified phase ${phase} signoff and tag ${tagName}`);
}

try {
  main();
} catch (err) {
  console.error(`verify-signoff failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
