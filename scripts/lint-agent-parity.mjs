import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function walkFiles(dir, ext = '.ts') {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.turbo') {
        continue;
      }
      results.push(...walkFiles(full, ext));
    } else if (entry.isFile() && entry.name.endsWith(ext)) {
      results.push(full);
    }
  }
  return results;
}

function collectDefinedActionNames() {
  const roots = [
    path.join(ROOT_DIR, 'packages', 'core', 'src'),
    path.join(ROOT_DIR, 'packages', 'plugin-harness', 'src'),
    path.join(ROOT_DIR, 'modules'),
  ];
  const names = new Set();
  const actionRegex = /defineAction[\s\S]{0,400}?name:\s*['"]([a-zA-Z0-9_.-]+)['"]/g;

  for (const root of roots) {
    for (const file of walkFiles(root, '.ts')) {
      const content = fs.readFileSync(file, 'utf8');
      let match;
      while ((match = actionRegex.exec(content)) !== null) {
        if (match[1]) {
          names.add(match[1]);
        }
      }
    }
  }
  return names;
}

function checkCliModuleLoading(errors) {
  const cliPath = path.join(ROOT_DIR, 'packages', 'core', 'src', 'cli.ts');
  const content = fs.readFileSync(cliPath, 'utf8');
  const requiredBundles = [
    'modules/inventory/dist/index.js',
    'modules/accounting/dist/index.js',
    'modules/pos/dist/index.js',
    'packages/plugin-harness/dist/index.js',
  ];
  for (const bundle of requiredBundles) {
    if (!content.includes(bundle)) {
      errors.push(
        `CLI_MCP_LOADER_MISSING: packages/core/src/cli.ts must load ${bundle} inside loadInstalledModules() so CLI and MCP expose all actions.`,
      );
    }
  }
}

function checkServerActionParity(errors) {
  const serverDir = path.join(ROOT_DIR, 'apps', 'web-shell', 'src');
  const tsFiles = walkFiles(serverDir, '.ts');
  const combinedSource = tsFiles
    .filter((f) => path.basename(f) !== 'demo-seed.ts')
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');

  const requiredActionCalls = [
    { route: 'GET /api/orders', action: 'pos.order.list' },
    { route: 'GET /api/shifts', action: 'pos.shift.list' },
    { route: 'GET /api/purchases (suppliers)', action: 'inventory.supplier.list' },
    { route: 'GET /api/purchases (invoices)', action: 'inventory.purchase.list' },
    { route: 'GET /api/customers', action: 'crm.customer.list' },
    { route: 'GET /api/customers/:id/orders', action: 'crm.customer.orders' },
    { route: 'GET /api/transfers', action: 'inventory.transfer.list' },
    { route: 'GET /api/owner/summary', action: 'pulse.owner.summary' },
    { route: 'GET /api/backups', action: 'core.backup.list' },
    { route: 'POST /api/backups/verify', action: 'core.backup.verify' },
    { route: 'GET /api/audit', action: 'core.audit.list' },
    { route: 'GET /api/accounting/overview', action: 'accounting.overview.read' },
    { route: 'POST /api/accounting/ledger-preview', action: 'accounting.ledgerPreview' },
    { route: 'GET /api/reports/catalog', action: 'reports.catalog.list' },
    { route: 'POST /api/reports/run', action: 'reports.custom.run' },
    { route: 'POST /api/reports/export', action: 'reports.export.generate' },
    { route: 'GET /api/recipes', action: 'inventory.recipe.list' },
    { route: 'GET /api/tables', action: 'pos.table.list' },
    { route: 'GET /api/delivery/custody', action: 'pos.delivery.custodyList' },
    { route: 'GET /api/shifts/:id/z-report', action: 'pos.shift.zReportSummary' },
    { route: 'GET /api/documents/:docType/:docId/context', action: 'core.document.context' },
    { route: 'GET /api/custody/summary', action: 'custody.summary.read' },
    { route: 'GET /api/custody/wallets', action: 'custody.wallet.list' },
    { route: 'GET /api/custody/revenue-sources', action: 'custody.revenueSource.list' },
    { route: 'GET /api/custody/transactions', action: 'custody.transaction.list' },
    { route: 'GET /api/custody/reports/settlement', action: 'custody.report.settlement' },
    { route: 'GET /api/accounting/backoffice-expenses', action: 'accounting.backofficeExpense.list' },
    { route: 'GET /api/accounting/supplier-bills', action: 'accounting.supplierBill.list' },
    { route: 'GET /api/accounting/fixed-assets', action: 'accounting.fixedAsset.list' },
    { route: 'GET /api/accounting/branch-cutoff', action: 'accounting.branchCutoff.get' },
  ];

  for (const req of requiredActionCalls) {
    if (!combinedSource.includes(`'${req.action}'`) && !combinedSource.includes(`"${req.action}"`)) {
      errors.push(
        `SERVER_PARITY_BYPASS: apps/web-shell/src (server + plugins) must route ${req.route} through executeRegisteredAction('${req.action}', ...).`,
      );
    }
  }

  // Ensure server.ts and every server plugin never directly mutates protected financial/domain tables outside defineAction
  const directWriteRegex =
    /db\s*\.\s*prepare\s*\(\s*[`'"][\s\S]{0,120}?\b(INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+(orders|order_items|order_payments|order_voids|shifts|stock_movements|purchase_invoices|purchase_invoice_lines|journal_entries|journal_lines|audit_logs|customers|suppliers)\b/gi;
  for (const file of tsFiles) {
    if (path.basename(file) === 'demo-seed.ts') {
      continue;
    }
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT_DIR, file).replace(/\\/g, '/');
    let writeMatch;
    while ((writeMatch = directWriteRegex.exec(content)) !== null) {
      const snippet = writeMatch[0].replace(/\s+/g, ' ').slice(0, 120);
      const lineNum = content.slice(0, writeMatch.index).split(/\r?\n/).length;
      errors.push(
        `DIRECT_SQL_MUTATION_FORBIDDEN: ${rel}:${lineNum} directly mutates domain table (${writeMatch[2]}) instead of calling executeRegisteredAction -> "${snippet}"`,
      );
    }
  }

  // Ensure server plugins never directly SELECT domain ledger/operational tables outside defineAction
  const pluginDir = path.join(serverDir, 'plugins');
  const directPluginSelectRegex =
    /db\s*\.\s*prepare\s*\(\s*[`'"][\s\S]{0,200}?\bSELECT\b[\s\S]{0,200}?\bFROM\s+(orders|order_items|order_payments|order_voids|shifts|journal_entries|journal_lines|expenses|accounting_periods|customers|suppliers|backups_log)\b/gi;
  for (const file of walkFiles(pluginDir, '.ts')) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT_DIR, file).replace(/\\/g, '/');
    let selectMatch;
    while ((selectMatch = directPluginSelectRegex.exec(content)) !== null) {
      const snippet = selectMatch[0].replace(/\s+/g, ' ').slice(0, 120);
      const lineNum = content.slice(0, selectMatch.index).split(/\r?\n/).length;
      errors.push(
        `DIRECT_PLUGIN_SQL_READ_FORBIDDEN: ${rel}:${lineNum} directly queries domain table (${selectMatch[1]}) instead of calling executeRegisteredAction -> "${snippet}"`,
      );
    }
  }
}

function checkSkillsToolReferences(definedActions, errors) {
  const skillRoot = path.join(ROOT_DIR, 'packages', 'nexpilot', 'src', 'skills', 'nexcore-erp');
  const mdFiles = walkFiles(skillRoot, '.md');
  const toolRefRegex = /`((?:pos|inventory|accounting|crm|core|kds|nexpilot|reports)\.[a-zA-Z0-9_.-]+)`/g;

  for (const mdFile of mdFiles) {
    const rel = path.relative(ROOT_DIR, mdFile).replace(/\\/g, '/');
    const content = fs.readFileSync(mdFile, 'utf8');
    let match;
    while ((match = toolRefRegex.exec(content)) !== null) {
      const ref = match[1];
      if (!ref) continue;
      // Ignore permission codes (2-part or non-action placeholders) only if not an action call
      // All action names in NexCore have 3 segments (module.entity.verb)
      const segments = ref.split('.');
      if (segments.length !== 3) continue;
      if (!definedActions.has(ref)) {
        errors.push(
          `SKILL_PHANTOM_TOOL: ${rel} references '${ref}', which is not registered via defineAction.`,
        );
      }
    }
  }
}

function main() {
  const errors = [];
  const definedActions = collectDefinedActionNames();

  checkCliModuleLoading(errors);
  checkServerActionParity(errors);
  checkSkillsToolReferences(definedActions, errors);

  if (errors.length > 0) {
    console.error(`[lint:parity] FAILED with ${errors.length} Agent-Native parity violation(s):`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `[lint:parity] PASS — ${definedActions.size} registered actions verified across CLI/MCP loader, Web Shell routes, and NexPilot Skills.`,
  );
}

main();
