import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizePosixPath,
  parseFlags,
  verifyManifestAgainstJunit,
} from './verify-manifest.mjs';

function sha256File(filePath) {
  const data = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(data).digest('hex');
}

function main() {
  const flags = parseFlags(process.argv.slice(2));
  const phase = flags['phase'];
  const junitArg = flags['junit'];
  const outArg = flags['out'];
  const manifestArg = flags['manifest'] ?? 'feature_list.json';

  if (phase === undefined || !junitArg || !outArg) {
    console.error(
      'Usage: node scripts/write-acceptance-result.mjs --phase <N> --junit <path> --out <path>',
    );
    process.exit(1);
  }

  const gitStatus = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (gitStatus !== '') {
    console.error(`Git working tree is not clean:\n${gitStatus}`);
    process.exit(1);
  }

  const commitHash = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const junitPath = normalizePosixPath(junitArg);
  const outPath = normalizePosixPath(outArg);
  const manifestPath = normalizePosixPath(manifestArg);

  const verifiedIds = verifyManifestAgainstJunit(phase, manifestPath, junitPath);

  const result = {
    phase: Number(phase),
    commit_hash: commitHash,
    junit_path: junitPath,
    junit_sha256: sha256File(junitPath),
    feature_list_path: manifestArg,
    feature_list_sha256: sha256File(manifestPath),
    verified_test_ids: verifiedIds,
    generated_at: new Date().toISOString(),
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(`Wrote acceptance result to ${outPath}`);
}

try {
  main();
} catch (err) {
  console.error(
    `write-acceptance-result failed: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}
