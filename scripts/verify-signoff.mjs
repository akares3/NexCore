import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizePosixPath, parseFlags } from './verify-manifest.mjs';

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sha256File(filePath) {
  return sha256(fs.readFileSync(filePath));
}

function repoRoot() {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
}

function toRepoRelative(targetPath) {
  const root = repoRoot();
  const relative = path.relative(root, targetPath);
  return relative.split(path.sep).join('/');
}

/**
 * Hashes a tracked file exactly as it existed in a given commit.
 * Phase sign-offs are bound to immutable git history, not to a file that
 * later phases legitimately extend (feature_list.json grows every phase).
 */
function matchesFileAtCommit(commit, filePath, recordedSha) {
  const relative = toRepoRelative(filePath);
  const blob = execFileSync('git', ['show', `${commit}:${relative}`], {
    maxBuffer: 64 * 1024 * 1024,
  });
  if (sha256(blob) === recordedSha) {
    return true;
  }
  // Windows checkout line-ending tolerance (core.autocrlf CRLF on disk when signed)
  const text = blob.toString('utf8');
  const crlfBuf = Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8');
  if (sha256(crlfBuf) === recordedSha) {
    return true;
  }
  return false;
}

function readReviewerSecret() {
  const fromEnv =
    process.env['ANTIGRAVITY_REVIEWER_SECRET'] ?? process.env['OPENCODE_REVIEWER_SECRET'];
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

function verifyArtifactDigest(label, recordedSha, livePath, signedCommit) {
  if (!fs.existsSync(livePath)) {
    throw new Error(`${label} missing at ${livePath}`);
  }
  const liveSha = sha256File(livePath);
  if (liveSha === recordedSha) {
    return 'live';
  }
  if (signedCommit) {
    let matched = false;
    try {
      matched = matchesFileAtCommit(signedCommit, livePath, recordedSha);
    } catch {
      matched = false;
    }
    if (matched) {
      return 'signed-commit';
    }
  }
  throw new Error(
    `${label} SHA-256 mismatch: recorded ${recordedSha}, live ${liveSha} ` +
      `(and not recoverable from commit ${signedCommit ?? 'n/a'})`,
  );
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
  const tagTarget = execFileSync('git', ['rev-list', '-n', '1', `refs/tags/${tagName}`], {
    encoding: 'utf8',
  }).trim();

  const acceptanceResult = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  const signoff = JSON.parse(fs.readFileSync(signoffPath, 'utf8'));

  if (tagTarget !== signoff.commit_hash || signoff.commit_hash !== acceptanceResult.commit_hash) {
    throw new Error(`Tag commit mismatch for ${tagName}`);
  }

  // 1. Cryptographic check: HMAC over the values that were actually signed.
  const secret = readReviewerSecret();
  const canonicalPayload = JSON.stringify({
    phase: Number(phase),
    commit_hash: signoff.commit_hash,
    junit_sha256: signoff.junit_sha256,
    feature_list_sha256: signoff.feature_list_sha256,
  });

  const expectedHmac = crypto.createHmac('sha256', secret).update(canonicalPayload).digest('hex');
  const actualBuf = Buffer.from(String(signoff.signature_hmac_sha256), 'utf8');
  const expectedBuf = Buffer.from(expectedHmac, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    throw new Error('Invalid HMAC signature in signoff.json');
  }

  // 2. The signed digests must match the journaled artifacts.
  const manifestOk = verifyArtifactDigest(
    'feature_list.json',
    acceptanceResult.feature_list_sha256,
    normalizePosixPath(acceptanceResult.feature_list_path),
    signoff.commit_hash,
  );
  const junitOk = verifyArtifactDigest(
    'junit.xml',
    acceptanceResult.junit_sha256,
    normalizePosixPath(acceptanceResult.junit_path),
    null,
  );

  if (signoff.feature_list_sha256 !== acceptanceResult.feature_list_sha256) {
    throw new Error('feature_list_sha256 differs between signoff.json and acceptance-result.json');
  }
  if (signoff.junit_sha256 !== acceptanceResult.junit_sha256) {
    throw new Error('junit_sha256 differs between signoff.json and acceptance-result.json');
  }

  const suffix =
    manifestOk === 'signed-commit'
      ? ' (feature_list.json verified against the signed commit snapshot)'
      : '';
  console.log(`Verified phase ${phase} signoff and tag ${tagName}${suffix}`);
  if (junitOk !== 'live') {
    console.log(`junit.xml source: ${junitOk}`);
  }
}

try {
  main();
} catch (err) {
  console.error(`verify-signoff failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
