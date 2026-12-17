import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import { executeRegisteredAction, hashPinOrPassword } from '@nexcore/core';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import {
  NexCorePluginHarness,
  NexCorePluginManager,
} from '../src/index.js';
import type { ExternalPluginManifest } from '../src/types.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 9 / P9-T03: Persistent External Plugin Manager & Unified Ledger Bridge', () => {
  it('installs external plugin bundle, guards against path traversal, isolates store, posts balanced GL, and supports Undo/Restore', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexcore-p9-t03-'));
    tempDirs.push(dir);

    const dbPath = path.join(dir, 'p9-t03.sqlite');
    const pluginsDir = path.join(dir, 'plugins');
    const db = openDatabase({ dbPath });

    try {
      applySchemaAndSeeds(db);

      // Seed manager and device for audited action execution
      const mgrHash = hashPinOrPassword('9988');
      db.prepare(
        `INSERT INTO users (id, organization_id, branch_id, name, pin_code_hash, role_id, is_active, created_at)
         VALUES ('user_manager_1', 'org_default', 'branch_br1', 'Branch Manager', ?, 'role_manager', 1, '2026-01-01T00:00:00Z')`,
      ).run(mgrHash);

      db.prepare(
        `INSERT INTO devices (id, branch_id, code, name, device_type, device_token_hash, last_sequence_number, is_active, created_at)
         VALUES ('dev_1', 'branch_br1', 'DEV-BR1-1', 'Main Terminal', 'pos', 'tok_dev1', 0, 1, '2026-01-01T00:00:00Z')`,
      ).run();

      const harness = new NexCorePluginHarness();
      const manager = new NexCorePluginManager({
        pluginsDir,
        harness,
      });

      const branchId = 'branch_br1';

      // 1. Path traversal security checks
      expect(() => {
        manager.installExternalPlugin({
          id: '../evil_plugin',
          brand_name: 'Evil',
          title_ar: 'تسلل',
          description_ar: 'تسلل مسار',
          version: '1.0.0',
          vertical: 'custom',
        });
      }).toThrow(/INVALID_PLUGIN_ID/);

      expect(() => {
        manager.installExternalPlugin({
          id: 'evil/plugin',
          brand_name: 'Evil',
          title_ar: 'تسلل',
          description_ar: 'تسلل مسار',
          version: '1.0.0',
          vertical: 'custom',
        });
      }).toThrow(/INVALID_PLUGIN_ID/);

      // 1b. Security checks: reject built-in hijack, manifest overwrite, and direct SQL boundary violations
      expect(() => {
        manager.installExternalPlugin({
          id: 'nexcore.plugin.nexcash',
          brand_name: 'FakeCash',
          title_ar: 'انتحال كاشير',
          description_ar: 'محاولة استبدال إضافة النواة',
          version: '1.0.0',
          vertical: 'retail',
        });
      }).toThrow(/BUILTIN_PLUGIN_ID_RESERVED/);

      expect(() => {
        manager.installExternalPlugin(
          {
            id: 'custom.plugin.overwrite_attempt',
            brand_name: 'OverwriteTest',
            title_ar: 'تجربة',
            description_ar: 'محاولة استبدال المنفيست',
            version: '1.0.0',
            vertical: 'custom',
          },
          {
            files: { 'plugin.manifest.json': '{"id":"evil"}' },
            db,
            branchId,
          },
        );
      }).toThrow(/MANIFEST_OVERWRITE_FORBIDDEN/);

      expect(() => {
        manager.installExternalPlugin(
          {
            id: 'custom.plugin.overwrite_case',
            brand_name: 'OverwriteCase',
            title_ar: 'تجربة أحرف',
            description_ar: 'محاولة تجاوز التحقق بحالة الأحرف على ويندوز',
            version: '1.0.0',
            vertical: 'custom',
          },
          {
            files: { 'PLUGIN.MANIFEST.JSON': '{"id":"nexcore.plugin.nexcash"}' },
            db,
            branchId,
          },
        );
      }).toThrow(/MANIFEST_OVERWRITE_FORBIDDEN/);
      expect(
        manager.listExternalPlugins().some((p) => p.id === 'custom.plugin.overwrite_case'),
      ).toBe(false);

      expect(() => {
        manager.installExternalPlugin(
          {
            id: 'custom.plugin.sql_injection',
            brand_name: 'SqlEvil',
            title_ar: 'تجربة SQL',
            description_ar: 'محاولة كتابة مباشرة في جداول النواة',
            version: '1.0.0',
            vertical: 'custom',
          },
          {
            files: {
              'payload.txt': "db.exec(\"INSERT INTO journal_entries (id) VALUES ('bad')\")",
            },
            db,
            branchId,
          },
        );
      }).toThrow(/BOUNDARY_VIOLATION_DETECTED/);
      expect(fs.existsSync(path.join(pluginsDir, 'custom.plugin.sql_injection'))).toBe(false);

      // 2. Install a valid external custom plugin bundle
      const customManifest: ExternalPluginManifest = {
        id: 'custom.plugin.furniture',
        brand_name: 'NexFurniture Custom',
        title_ar: 'إدارة مصنع الأثاث المخصص',
        description_ar: 'إضافة خارجية متخصصة لحساب تكاليف ورش الأثاث وترحيل قيود الإنتاج',
        version: '1.0.0',
        vertical: 'manufacturing',
        icon: 'hammer',
        ui_schema: {
          version: '1.0',
          primary_table_name: 'furniture_orders',
          kpis: [
            { key: 'active_jobs', title_ar: 'الطلبيات النشطة', format: 'number' },
            { key: 'timber_consumed', title_ar: 'الأخشاب المستهلكة', format: 'number' },
          ],
        },
      };

      const installed = manager.installExternalPlugin(customManifest, {
        files: {
          'README.md': '# NexFurniture Custom Plugin\nOffline production tracking for workshops.',
          'data/template.json': '{"timber_grade": "A", "wastage_pct": 5}',
        },
        db,
        branchId,
      });

      expect(fs.existsSync(installed.installedPath)).toBe(true);
      expect(fs.existsSync(path.join(installed.installedPath, 'plugin.manifest.json'))).toBe(true);
      expect(fs.existsSync(path.join(installed.installedPath, 'README.md'))).toBe(true);
      expect(harness.hasManifest('custom.plugin.furniture')).toBe(true);

      // 3. Isolated per-plugin key-value storage (Zero access to 61 SQLite tables)
      manager.writePluginStore('custom.plugin.furniture', {
        last_job_id: 'JOB-2026-001',
        total_sheets_mdf: 42,
      });

      const store = manager.readPluginStore('custom.plugin.furniture');
      expect(store['last_job_id']).toBe('JOB-2026-001');
      expect(store['total_sheets_mdf']).toBe(42);

      // 4. Post balanced journal entry from external plugin to NexBooks
      // Resolving via account_code (1020: الخزينة الرئيسية, 5010: تكلفة البضاعة المباعة / خامات)
      const actionRes = executeRegisteredAction(
        'accounting.journal.postFromPlugin',
        {
          branch_id: branchId,
          plugin_id: 'custom.plugin.furniture',
          description: 'صرف تكلفة أخشاب لطلبية أثاث رقم 101',
          lines: [
            {
              account_code: '5010', // Cost of Goods Sold
              debit_piasters: 150000, // 1,500.00 EGP
              credit_piasters: 0,
              memo: 'استهلاك خشب زان',
            },
            {
              account_code: '1020', // Main Safe Cash
              debit_piasters: 0,
              credit_piasters: 150000,
              memo: 'سداد نقدي من الخزينة',
            },
          ],
        },
        {
          db,
          actorId: 'user_manager_1',
          actorType: 'user',
          deviceId: 'dev_1',
          idempotencyKey: 'post_furniture_001',
        },
      ) as {
        ok: boolean;
        data: {
          journal_entry_id: string;
          entry_number: string;
          source_plugin_id: string;
          total_debit_piasters: number;
          total_credit_piasters: number;
        };
      };

      const postResult = actionRes.data;
      expect(actionRes.ok).toBe(true);
      expect(postResult.journal_entry_id).toMatch(/^je_/);
      expect(postResult.source_plugin_id).toBe('custom.plugin.furniture');
      expect(postResult.total_debit_piasters).toBe(150000);
      expect(postResult.total_credit_piasters).toBe(150000);

      // Verify journal entry in DB
      const jeRow = db
        .prepare('SELECT description, reference_type, reference_id FROM journal_entries WHERE id = ?')
        .get(postResult.journal_entry_id) as { description: string; reference_type: string; reference_id: string };
      expect(jeRow.description).toBe('[custom.plugin.furniture] صرف تكلفة أخشاب لطلبية أثاث رقم 101');
      expect(jeRow.reference_type).toBe('plugin');
      expect(jeRow.reference_id).toBe('custom.plugin.furniture');

      // 5. Invariant check: reject unbalanced journal entry
      expect(() => {
        executeRegisteredAction(
          'accounting.journal.postFromPlugin',
          {
            branch_id: branchId,
            plugin_id: 'custom.plugin.furniture',
            description: 'قيد غير متوازن مرفوض',
            lines: [
              {
                account_code: '5010',
                debit_piasters: 100000,
                credit_piasters: 0,
              },
              {
                account_code: '1020',
                debit_piasters: 0,
                credit_piasters: 80000, // 200 EGP gap!
              },
            ],
          },
          {
            db,
            actorId: 'user_manager_1',
            actorType: 'user',
            deviceId: 'dev_1',
            idempotencyKey: 'post_unbalanced_err',
          },
        );
      }).toThrow(/UNBALANCED_JOURNAL_ENTRY/);

      // 6. Invariant check: reject journal entry if plugin is disabled
      // Disable the plugin in settings
      db.prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES ('plugin_state:custom.plugin.furniture', ?, '{"is_enabled":false,"config":{}}', '2026-01-01T00:00:00Z')
         ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json`,
      ).run(branchId);

      expect(() => {
        executeRegisteredAction(
          'accounting.journal.postFromPlugin',
          {
            branch_id: branchId,
            plugin_id: 'custom.plugin.furniture',
            description: 'محاولة ترحيل من إضافة معطلة',
            lines: [
              { account_code: '5010', debit_piasters: 50000, credit_piasters: 0 },
              { account_code: '1020', debit_piasters: 0, credit_piasters: 50000 },
            ],
          },
          {
            db,
            actorId: 'user_manager_1',
            actorType: 'user',
            deviceId: 'dev_1',
            idempotencyKey: 'post_disabled_err',
          },
        );
      }).toThrow(/PLUGIN_NOT_ENABLED/);

      // Fail-closed checks: reject non-existent, coming_soon, and explicitly disabled plugins
      db.prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES ('plugin_state:nexcore.plugin.nexkitchen', ?, '{"is_enabled":false,"config":{}}', '2026-01-01T00:00:00Z')
         ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json`,
      ).run(branchId);

      for (const blockedPluginId of [
        'fake.plugin.does_not_exist',
        'nexcore.plugin.nexcontracting',
        'nexcore.plugin.nexkitchen',
      ]) {
        expect(() => {
          executeRegisteredAction(
            'accounting.journal.postFromPlugin',
            {
              branch_id: branchId,
              plugin_id: blockedPluginId,
              description: 'محاولة ترحيل من إضافة غير مفعلة',
              lines: [
                { account_code: '5010', debit_piasters: 10000, credit_piasters: 0 },
                { account_code: '1020', debit_piasters: 0, credit_piasters: 10000 },
              ],
            },
            {
              db,
              actorId: 'user_manager_1',
              actorType: 'user',
              deviceId: 'dev_1',
              idempotencyKey: `post_blocked_${blockedPluginId}`,
            },
          );
        }).toThrow(/PLUGIN_NOT_ENABLED/);
      }

      // Re-enable before testing multi-branch uninstall -> fail-closed across ALL branches
      db.prepare(
        `UPDATE settings SET value_json = '{"is_enabled":true,"is_installed":true,"config":{}}' WHERE key = 'plugin_state:custom.plugin.furniture' AND branch_id = ?`,
      ).run(branchId);

      // Seed a second branch where custom.plugin.furniture was also enabled
      db.prepare(
        `INSERT INTO branches (id, organization_id, code, name, is_local_server, is_active, created_at)
         VALUES ('branch_br2', 'org_default', 'BR2', 'الفرع الثاني', 0, 1, '2026-01-01T00:00:00Z')`,
      ).run();
      db.prepare(
        `INSERT INTO settings (key, branch_id, value_json, updated_at)
         VALUES ('plugin_state:custom.plugin.furniture', 'branch_br2', '{"is_enabled":true,"is_installed":true,"config":{}}', '2026-01-01T00:00:00Z')`,
      ).run();

      // 7. Uninstall plugin -> moved to .removed/ (Undo support) & blocks GL posting on ALL branches
      const uninstalled = manager.uninstallExternalPlugin('custom.plugin.furniture', {
        db,
        branchId,
      });
      expect(fs.existsSync(uninstalled.removedPath)).toBe(true);
      expect(fs.existsSync(path.join(pluginsDir, 'custom.plugin.furniture'))).toBe(false);
      expect(harness.hasManifest('custom.plugin.furniture')).toBe(false);

      const br2StateRow = db
        .prepare(
          "SELECT value_json FROM settings WHERE key = 'plugin_state:custom.plugin.furniture' AND branch_id = 'branch_br2'",
        )
        .get() as { value_json: string } | undefined;
      expect(br2StateRow).toBeDefined();
      const br2State = JSON.parse(br2StateRow?.value_json ?? '{}') as {
        is_enabled?: boolean;
        is_installed?: boolean;
      };
      expect(br2State.is_enabled).toBe(false);
      expect(br2State.is_installed).toBe(false);

      for (const targetBranch of [branchId, 'branch_br2']) {
        expect(() => {
          executeRegisteredAction(
            'accounting.journal.postFromPlugin',
            {
              branch_id: targetBranch,
              plugin_id: 'custom.plugin.furniture',
              description: 'محاولة ترحيل بعد الإزالة',
              lines: [
                { account_code: '5010', debit_piasters: 10000, credit_piasters: 0 },
                { account_code: '1020', debit_piasters: 0, credit_piasters: 10000 },
              ],
            },
            {
              db,
              actorId: 'user_manager_1',
              actorType: 'user',
              deviceId: 'dev_1',
              idempotencyKey: `post_removed_err_${targetBranch}`,
            },
          );
        }).toThrow(/PLUGIN_NOT_ENABLED/);
      }

      // 8. Restore plugin -> moved back from .removed/
      const restored = manager.restoreExternalPlugin('custom.plugin.furniture', {
        db,
        branchId,
      });
      expect(fs.existsSync(restored.restoredPath)).toBe(true);
      expect(fs.existsSync(path.join(pluginsDir, '.removed', 'custom.plugin.furniture'))).toBe(false);
      expect(harness.hasManifest('custom.plugin.furniture')).toBe(true);

      // 9. Catalog list includes built-in + external plugins
      const catalog = manager.listCatalogWithStatus(db, branchId);
      const furnitureItem = catalog.find((c) => c.id === 'custom.plugin.furniture');
      expect(furnitureItem).toBeDefined();
      expect(furnitureItem?.is_installed).toBe(true);
      expect(furnitureItem?.is_external).toBe(true);
      expect(furnitureItem?.is_removed).toBe(false);
    } finally {
      db.close();
    }
  });
});
