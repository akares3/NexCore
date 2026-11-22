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

function main() {
  const flags = parseFlags(process.argv.slice(2));
  const phase = flags['phase'];
  const resultArg = flags['result'];
  const outArg = flags['out'];
  const signerFlag = flags['signer'];

  if (phase === undefined || !resultArg || !outArg) {
    console.error(
      'Usage: node scripts/sign-phase.mjs --phase <N> --result <path> --out <path> [--signer <name>]',
    );
    process.exit(1);
  }

  const defaultSigner = Number(phase) >= 7 ? 'antigravity-reviewer' : 'opencode';
  const signer =
    signerFlag && signerFlag.trim() !== '' ? signerFlag.trim() : defaultSigner;

  const secret = readReviewerSecret();
  const resultPath = normalizePosixPath(resultArg);
  const outPath = normalizePosixPath(outArg);

  if (!fs.existsSync(resultPath)) {
    throw new Error(`acceptance-result.json not found: ${resultPath}`);
  }

  const acceptanceResult = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  if (Number(acceptanceResult.phase) !== Number(phase)) {
    throw new Error(`Phase mismatch: expected ${phase}, got ${acceptanceResult.phase}`);
  }

  const headHash = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (headHash !== acceptanceResult.commit_hash) {
    throw new Error(`HEAD (${headHash}) does not match commit_hash (${acceptanceResult.commit_hash})`);
  }

  const junitSha = sha256File(normalizePosixPath(acceptanceResult.junit_path));
  const featureListSha = sha256File(normalizePosixPath(acceptanceResult.feature_list_path));
  if (junitSha !== acceptanceResult.junit_sha256) {
    throw new Error('junit_sha256 mismatch');
  }
  if (featureListSha !== acceptanceResult.feature_list_sha256) {
    throw new Error('feature_list_sha256 mismatch');
  }

  const canonicalPayload = JSON.stringify({
    phase: Number(phase),
    commit_hash: headHash,
    junit_sha256: junitSha,
    feature_list_sha256: featureListSha,
  });

  const signatureHmac = crypto
    .createHmac('sha256', secret)
    .update(canonicalPayload)
    .digest('hex');

  const signoff = {
    phase: Number(phase),
    commit_hash: headHash,
    junit_sha256: junitSha,
    feature_list_sha256: featureListSha,
    signature_hmac_sha256: signatureHmac,
    signed_by: signer,
    signed_at: new Date().toISOString(),
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(signoff, null, 2)}\n`, 'utf8');

  const tagName = `phase-${phase}-accepted`;
  execFileSync('git', ['tag', '-a', tagName, '-m', `Accepted by ${signer}`], {
    stdio: 'inherit',
  });
  console.log(`Signed phase ${phase} by ${signer} -> ${outPath} and tagged ${tagName}`);
}

try {
  main();
} catch (err) {
  console.error(`sign-phase failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
