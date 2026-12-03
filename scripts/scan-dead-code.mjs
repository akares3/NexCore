import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const WORKSPACE_ROOT_GROUPS = ['packages', 'modules', 'apps'];
const CONSUMER_SCAN_GROUPS = ['packages', 'modules', 'apps', 'acceptance', 'scripts'];
const SOURCE_EXTS = ['.ts', '.tsx', '.mts', '.js', '.mjs'];

function toPosixRel(absPath) {
  return path.relative(ROOT_DIR, absPath).split(path.sep).join('/');
}

function walkFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === 'node_modules' ||
        entry.name === 'dist' ||
        entry.name === '.turbo' ||
        entry.name === 'coverage'
      ) {
        continue;
      }
      out.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

function getWorkspacePackages() {
  const pkgs = [];
  for (const group of WORKSPACE_ROOT_GROUPS) {
    const groupDir = path.join(ROOT_DIR, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgDir = path.join(groupDir, entry.name);
      const pkgJsonPath = path.join(pkgDir, 'package.json');
      if (!fs.existsSync(pkgJsonPath)) continue;
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      pkgs.push({
        name: typeof pkgJson.name === 'string' ? pkgJson.name : `${group}/${entry.name}`,
        dir: pkgDir,
        pkgJson,
      });
    }
  }
  return pkgs;
}

function resolveImportTarget(fromFile, specifier, packageEntryMap) {
  if (specifier.startsWith('.')) {
    const baseDir = path.dirname(fromFile);
    const rawTarget = path.resolve(baseDir, specifier);
    const strippedJs = rawTarget.replace(/\.(mjs|cjs|js|jsx)$/, '');
    const candidates = [
      rawTarget,
      ...SOURCE_EXTS.map((ext) => `${strippedJs}${ext}`),
      ...SOURCE_EXTS.map((ext) => path.join(rawTarget, `index${ext}`)),
      ...SOURCE_EXTS.map((ext) => path.join(strippedJs, `index${ext}`)),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return path.normalize(candidate);
      }
    }
    return null;
  }

  const pkgEntry = packageEntryMap.get(specifier);
  if (pkgEntry) {
    return path.normalize(pkgEntry);
  }
  return null;
}

function hasExportModifier(node) {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function hasDefaultModifier(node) {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword));
}

function collectBindingNames(nameNode, out) {
  if (ts.isIdentifier(nameNode)) {
    out.push(nameNode.text);
    return;
  }
  if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) {
        collectBindingNames(el.name, out);
      }
    }
  }
}

function analyzeFile(filePath, packageEntryMap) {
  const content = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.ts') || filePath.endsWith('.mts')
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS;
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  const declaredExports = new Set();
  const reExportStars = [];
  const namedReExports = [];
  const importedFiles = new Set();
  const importedSymbolsByTarget = new Map();
  const namespaceImports = new Set();

  const recordSymbolUse = (targetFile, symbolName) => {
    if (!targetFile) return;
    importedFiles.add(targetFile);
    let set = importedSymbolsByTarget.get(targetFile);
    if (!set) {
      set = new Set();
      importedSymbolsByTarget.set(targetFile, set);
    }
    set.add(symbolName);
  };

  const recordNamespaceUse = (targetFile) => {
    if (!targetFile) return;
    importedFiles.add(targetFile);
    namespaceImports.add(targetFile);
  };

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const target = resolveImportTarget(filePath, spec, packageEntryMap);
      if (target) {
        importedFiles.add(target);
        const clause = node.importClause;
        if (clause) {
          if (clause.name) {
            recordSymbolUse(target, 'default');
          }
          if (clause.namedBindings) {
            if (ts.isNamespaceImport(clause.namedBindings)) {
              recordNamespaceUse(target);
            } else if (ts.isNamedImports(clause.namedBindings)) {
              for (const el of clause.namedBindings.elements) {
                const origName = el.propertyName ? el.propertyName.text : el.name.text;
                recordSymbolUse(target, origName);
              }
            }
          }
        }
      }
    } else if (ts.isExportDeclaration(node)) {
      const spec =
        node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
          ? node.moduleSpecifier.text
          : null;
      const target = spec ? resolveImportTarget(filePath, spec, packageEntryMap) : null;
      if (target) {
        importedFiles.add(target);
      }

      if (!node.exportClause) {
        if (target) {
          reExportStars.push(target);
        }
      } else if (ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          const exportedName = el.name.text;
          const localName = el.propertyName ? el.propertyName.text : el.name.text;
          if (target) {
            namedReExports.push({ exportedName, targetFile: target, sourceName: localName });
            recordSymbolUse(target, localName);
          } else {
            declaredExports.add(exportedName);
          }
        }
      } else if (ts.isNamespaceExport(node.exportClause)) {
        declaredExports.add(node.exportClause.name.text);
        if (target) {
          recordNamespaceUse(target);
        }
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const target = resolveImportTarget(filePath, node.arguments[0].text, packageEntryMap);
      if (target) {
        recordNamespaceUse(target);
      }
    } else if (ts.isExportAssignment(node)) {
      declaredExports.add('default');
    } else if (hasExportModifier(node)) {
      if (hasDefaultModifier(node)) {
        declaredExports.add('default');
      }
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isInterfaceDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isEnumDeclaration(node)) &&
        node.name
      ) {
        declaredExports.add(node.name.text);
      } else if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          const names = [];
          collectBindingNames(decl.name, names);
          for (const n of names) declaredExports.add(n);
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  return {
    filePath,
    declaredExports,
    reExportStars,
    namedReExports,
    importedFiles,
    importedSymbolsByTarget,
    namespaceImports,
  };
}

function resolveDistJsToSrcTs(pkgDir, relDistPath) {
  const normalized = relDistPath.replace(/^\.\//, '');
  const match = /^dist\/(.+)\.js$/.exec(normalized);
  if (!match) return null;
  const stem = match[1];
  for (const ext of ['.ts', '.tsx', '.mts']) {
    const candidate = path.join(pkgDir, 'src', `${stem}${ext}`);
    if (fs.existsSync(candidate)) {
      return path.normalize(candidate);
    }
  }
  return null;
}

function main() {
  const packages = getWorkspacePackages();
  const packageEntryMap = new Map();
  const entryFiles = new Set();

  for (const pkg of packages) {
    const defaultSrcIndex = path.join(pkg.dir, 'src', 'index.ts');
    if (fs.existsSync(defaultSrcIndex)) {
      packageEntryMap.set(pkg.name, defaultSrcIndex);
      entryFiles.add(path.normalize(defaultSrcIndex));
    }

    const clientMain = path.join(pkg.dir, 'client', 'src', 'main.tsx');
    if (fs.existsSync(clientMain)) {
      entryFiles.add(path.normalize(clientMain));
    }

    const scriptsObj = pkg.pkgJson.scripts ?? {};
    for (const scriptVal of Object.values(scriptsObj)) {
      if (typeof scriptVal !== 'string') continue;
      const distMatches = scriptVal.matchAll(/dist\/([a-zA-Z0-9_./-]+\.js)/g);
      for (const m of distMatches) {
        const srcMatch = resolveDistJsToSrcTs(pkg.dir, `dist/${m[1]}`);
        if (srcMatch) entryFiles.add(srcMatch);
      }
    }

    for (const extraName of [
      'cli.ts',
      'cli-start.ts',
      'migrate.ts',
      'rollback.ts',
      'bench-pos.ts',
      'preload.ts',
      'print-worker.ts',
      'server.ts',
      'main.ts',
      'main.tsx',
    ]) {
      const candidate = path.join(pkg.dir, 'src', extraName);
      if (fs.existsSync(candidate)) {
        entryFiles.add(path.normalize(candidate));
      }
    }
  }

  // Collect all src files under packages/, modules/, apps/
  const srcFiles = [];
  for (const pkg of packages) {
    const srcDirs = [path.join(pkg.dir, 'src'), path.join(pkg.dir, 'client', 'src')];
    for (const sdir of srcDirs) {
      if (!fs.existsSync(sdir)) continue;
      srcFiles.push(
        ...walkFiles(sdir, (f) => /\.(ts|tsx|mts)$/.test(f) && !f.endsWith('.d.ts')),
      );
    }
  }

  // Collect all consumer files (src + tests + acceptance + scripts)
  const consumerFileSet = new Set(srcFiles.map((f) => path.normalize(f)));
  for (const group of CONSUMER_SCAN_GROUPS) {
    const groupDir = path.join(ROOT_DIR, group);
    for (const f of walkFiles(groupDir, (file) => /\.(ts|tsx|mts|js|mjs)$/.test(file))) {
      consumerFileSet.add(path.normalize(f));
    }
  }

  const analyses = new Map();
  for (const f of consumerFileSet) {
    analyses.set(f, analyzeFile(f, packageEntryMap));
  }

  // Reachability BFS from entryFiles + test/script consumer imports
  const reachableFiles = new Set(entryFiles);
  const queue = [...entryFiles];
  for (const f of consumerFileSet) {
    const isSrcFile = srcFiles.some((sf) => path.normalize(sf) === f);
    if (!isSrcFile) {
      const info = analyses.get(f);
      if (info) {
        for (const imp of info.importedFiles) {
          if (!reachableFiles.has(imp)) {
            reachableFiles.add(imp);
            queue.push(imp);
          }
        }
      }
    }
  }

  while (queue.length > 0) {
    const current = queue.shift();
    const info = analyses.get(current);
    if (!info) continue;
    for (const dep of info.importedFiles) {
      if (!reachableFiles.has(dep)) {
        reachableFiles.add(dep);
        queue.push(dep);
      }
    }
  }

  // Aggregate direct symbol uses + namespace uses across all consumers
  const directlyUsedSymbols = new Map();
  const namespaceUsedFiles = new Set();

  for (const info of analyses.values()) {
    for (const nsTarget of info.namespaceImports) {
      namespaceUsedFiles.add(nsTarget);
    }
    for (const [targetFile, syms] of info.importedSymbolsByTarget.entries()) {
      let set = directlyUsedSymbols.get(targetFile);
      if (!set) {
        set = new Set();
        directlyUsedSymbols.set(targetFile, set);
      }
      for (const s of syms) set.add(s);
    }
  }

  // Propagate symbol usage across `export * from` barrels
  const isSymbolUsed = (filePath, symbolName, visited = new Set()) => {
    const key = `${filePath}::${symbolName}`;
    if (visited.has(key)) return false;
    visited.add(key);

    if (namespaceUsedFiles.has(filePath)) return true;
    const directSet = directlyUsedSymbols.get(filePath);
    if (directSet?.has(symbolName)) return true;

    // Check if any barrel file re-exports filePath via `export *` or `export { symbolName }`
    for (const [otherFile, otherInfo] of analyses.entries()) {
      if (otherInfo.reExportStars.includes(filePath)) {
        if (isSymbolUsed(otherFile, symbolName, visited)) return true;
      }
      for (const reExp of otherInfo.namedReExports) {
        if (reExp.targetFile === filePath && reExp.sourceName === symbolName) {
          if (isSymbolUsed(otherFile, reExp.exportedName, visited)) return true;
        }
      }
    }
    return false;
  };

  const unreachableFiles = [];
  const unusedExports = [];
  const srcSet = new Set(srcFiles.map((f) => path.normalize(f)));

  for (const absFile of [...srcSet].sort()) {
    const rel = toPosixRel(absFile);
    if (!reachableFiles.has(absFile)) {
      unreachableFiles.push(rel);
    }

    if (entryFiles.has(absFile)) {
      // Package entrypoints expose public APIs; still inspect unused exports only for internal non-index files
      continue;
    }

    const info = analyses.get(absFile);
    if (!info) continue;
    for (const expName of [...info.declaredExports].sort()) {
      if (!isSymbolUsed(absFile, expName)) {
        unusedExports.push({ file: rel, symbol: expName });
      }
    }
  }

  const report = {
    ok: true,
    mode: 'report_only',
    scanned_src_files: srcSet.size,
    scanned_consumer_files: consumerFileSet.size,
    summary: {
      unreachable_files_count: unreachableFiles.length,
      unused_exports_count: unusedExports.length,
    },
    unreachable_files: unreachableFiles,
    unused_exports: unusedExports,
  };

  console.log('=== NexCore Static Dead-Code Report (Report-Only, Zero Auto-Delete) ===');
  console.log(`Scanned src files: ${report.scanned_src_files}`);
  console.log(`Scanned consumer files: ${report.scanned_consumer_files}`);
  console.log(`Unreachable src files: ${report.summary.unreachable_files_count}`);
  console.log(`Unused internal exports: ${report.summary.unused_exports_count}`);
  console.log(JSON.stringify(report, null, 2));
}

main();
