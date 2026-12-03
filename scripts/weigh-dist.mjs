import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const WORKSPACE_GROUPS = ['packages', 'modules', 'apps'];
const PUBLIC_BUNDLE_BUDGET_BYTES = 5 * 1024 * 1024; // 5 MB
const SINGLE_JS_CHUNK_BUDGET_BYTES = Math.floor(1.5 * 1024 * 1024); // 1.5 MB

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function collectFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full));
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      files.push({
        path: full,
        rel: path.relative(ROOT_DIR, full).split(path.sep).join('/'),
        size: stat.size,
      });
    }
  }
  return files;
}

function main() {
  const packageWeights = [];

  for (const group of WORKSPACE_GROUPS) {
    const groupDir = path.join(ROOT_DIR, group);
    if (!fs.existsSync(groupDir)) continue;
    const entries = fs.readdirSync(groupDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const pkgDir = path.join(groupDir, entry.name);
      const distDir = path.join(pkgDir, 'dist');
      const exists = fs.existsSync(distDir);
      const files = exists ? collectFiles(distDir) : [];
      const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
      packageWeights.push({
        workspace: `${group}/${entry.name}`,
        dist_present: exists,
        file_count: files.length,
        total_bytes: totalBytes,
        formatted_size: formatBytes(totalBytes),
      });
    }
  }

  const publicDir = path.join(ROOT_DIR, 'apps', 'web-shell', 'dist', 'public');
  const publicExists = fs.existsSync(publicDir);
  const publicFiles = publicExists ? collectFiles(publicDir) : [];
  const publicTotalBytes = publicFiles.reduce((acc, f) => acc + f.size, 0);

  const jsChunks = publicFiles
    .filter((f) => /\.(js|mjs)$/.test(f.path))
    .sort((a, b) => b.size - a.size);
  const largestJsChunk = jsChunks[0] ?? null;

  const violations = [];
  if (!publicExists || publicFiles.length === 0) {
    violations.push('MISSING_PUBLIC_BUNDLE: apps/web-shell/dist/public does not exist or is empty');
  }
  if (publicTotalBytes > PUBLIC_BUNDLE_BUDGET_BYTES) {
    violations.push(
      `PUBLIC_BUNDLE_BUDGET_EXCEEDED: ${formatBytes(publicTotalBytes)} > ${formatBytes(PUBLIC_BUNDLE_BUDGET_BYTES)}`,
    );
  }
  if (largestJsChunk && largestJsChunk.size > SINGLE_JS_CHUNK_BUDGET_BYTES) {
    violations.push(
      `SINGLE_JS_CHUNK_BUDGET_EXCEEDED: ${largestJsChunk.rel} (${formatBytes(largestJsChunk.size)}) > ${formatBytes(SINGLE_JS_CHUNK_BUDGET_BYTES)}`,
    );
  }

  const report = {
    ok: violations.length === 0,
    budgets: {
      public_bundle_max_bytes: PUBLIC_BUNDLE_BUDGET_BYTES,
      single_js_chunk_max_bytes: SINGLE_JS_CHUNK_BUDGET_BYTES,
    },
    packages: packageWeights,
    web_shell_public_bundle: {
      present: publicExists,
      file_count: publicFiles.length,
      total_bytes: publicTotalBytes,
      formatted_size: formatBytes(publicTotalBytes),
      largest_js_chunk: largestJsChunk
        ? {
            file: largestJsChunk.rel,
            bytes: largestJsChunk.size,
            formatted_size: formatBytes(largestJsChunk.size),
          }
        : null,
    },
    violations,
  };

  console.log('=== NexCore Compiled Bundle Weight & Budget Report ===');
  for (const pkg of packageWeights) {
    console.log(
      ` - ${pkg.workspace.padEnd(28)} ${pkg.formatted_size.padStart(10)} (${pkg.file_count} files)`,
    );
  }
  console.log(
    ` - web-shell/dist/public:      ${formatBytes(publicTotalBytes).padStart(10)} / max ${formatBytes(PUBLIC_BUNDLE_BUDGET_BYTES)}`,
  );
  if (largestJsChunk) {
    console.log(
      ` - largest JS chunk:           ${formatBytes(largestJsChunk.size).padStart(10)} / max ${formatBytes(SINGLE_JS_CHUNK_BUDGET_BYTES)} (${largestJsChunk.rel})`,
    );
  }
  console.log(JSON.stringify(report, null, 2));

  if (!report.ok) {
    process.exitCode = 1;
  }
}

main();
