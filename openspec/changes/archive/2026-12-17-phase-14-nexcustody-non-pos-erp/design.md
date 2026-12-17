# Design: Phase 14 (`v2.7` Additive Schema, `NexCustody` Boundaries & Non-POS `NexBooks`)

## 1. Forward-Only Additive Migration Strategy (`packages/database/src/migrations-v27.ts`)
- `packages/database/src/ddl.ts` (v0→v2) and `migrations-v26.ts` (v3) remain untouched (only `dropAllSchemaObjects` drops `v2.7` tables first during test teardown).
- `applyV27Phase14Migrations(db)` (`PRAGMA user_version = 4`) runs inside `SAVEPOINT sp_v27_phase14_migrate` after `applyV26CoreMigrations(db)` and calls `verifyBootGuard(db)`:
  1. **Additive Columns (`addColumnIfMissing`):**
     - `branches`: `operational_day_cutoff_time TEXT NOT NULL DEFAULT '00:00'`
     - `payment_entries`: `paid_account_id TEXT REFERENCES accounts(id)`
  2. **Additive Tables (8 SQL tables):**
     - `backoffice_expenses` — Shift-free expenses (`voucher_number`, `branch_id`, `expense_date`, `expense_account_id`, `paid_from_account_id`, `cost_center_id`, `amount_piasters`, `payment_method`, `ref_no`, `category_label`, `sub_category_label`, `notes`, `docstatus 0/1/2`, `amended_from`, `journal_entry_id`, `reversal_journal_entry_id`, `cancel_reason`, `cancelled_by`, `cancelled_at`, `idempotency_key`, `created_by`, `created_at`, `submitted_at`).
     - `supplier_bills` & `supplier_bill_lines` — Non-stock supplier invoices (`line_kind: 'service_expense' | 'fixed_asset'`, `target_account_id`, VAT, `paid_amount_piasters`, `status`, `docstatus 0/1/2`, `amended_from`).
     - `supplier_bill_payment_allocations` — Links `payment_entries` to `supplier_bills` without modifying `v2.6` `payment_entry_references` CHECK constraints.
     - `fixed_assets` — Fixed asset register (`asset_code`, `branch_id`, `name`, `asset_account_id`, `acquisition_date`, `acquisition_cost_piasters`, `source_type`, `source_id`, `supplier_id`, `journal_entry_id`, `status`).
     - `custody_wallets` — Safes & personal custodies (`wallet_kind`, unique `account_id`, `holder_name`, `holder_user_id`, `allow_negative`, `is_active`).
     - `custody_revenue_sources` — Non-POS revenue sources & tenants (`source_kind`, `revenue_account_id`, `default_sub_category`, `is_active`).
     - `custody_transactions` — Immutable custody ledger (`tx_type`, `operational_date`, `wallet_id`, `counterparty_wallet_id`, `target_account_id`, `supplier_id`, `revenue_source_id`, `employee_name`, `category_label`, `sub_category_label`, `amount_piasters`, `docstatus 0/1/2`, `reversal_of_tx_id`, `journal_entry_id`, `reversal_journal_entry_id`, `payment_entry_id`, `fixed_asset_id`).
  3. **Additive COA Seeds (`INSERT OR IGNORE`):**
     - `acc_grp_1500` (`1500` الأصول الثابتة والتأسيس, `is_group = 1`, parent `acc_grp_1000`)
     - `acc_1510` (`1510` تجهيزات وإنشاءات ومباني مؤقتة, `fixed_asset_structures`)
     - `acc_1520` (`1520` أثاث ومفروشات وتجهيزات مكان, `fixed_asset_furniture`)
     - `acc_1530` (`1530` معدات وأجهزة وإضاءة وصوتيات, `fixed_asset_equipment`)
     - `acc_1540` (`1540` تراخيص كبرى ومصروفات تأسيس رأسمالية, `fixed_asset_licenses`)
     - `acc_1150` (`1150` سلف الموظفين, `employee_advances`, parent `acc_grp_1100`)
     - `acc_2050` (`2050` جاري المالك وتمويل الشركاء, `owner_financing_payable`, parent `acc_grp_2000`)
     - `acc_4070` (`4070` إيرادات تشغيلية وأنشطة أخرى, `other_operating_revenue`, parent `acc_grp_4000`)

## 2. Plugin Security Boundaries & Action Parity (`NexCustody`)
- `nexcore.plugin.nexcustody` is promoted from `coming_soon` to `builtin` (`default_enabled: true`, `requires: ['nexcore.plugin.nexbooks']`, `action_prefixes: ['custody.']`, `billing_tier: 'commercial'`).
- **Zero Protected SQL Violations (`scripts/lint-plugin-boundaries.mjs`):** `packages/plugin-harness/src/plugins/nexcustody-plugin.ts` NEVER executes `INSERT/UPDATE/DELETE/REPLACE` against `journal_entries`, `journal_lines`, `accounts`, `stock_movements`, `audit_logs`, `users`, `roles`, `role_permissions`, or `branch_tax_policies`. Instead:
  - Creating wallet/revenue-source COA sub-accounts delegates to `executeRegisteredAction('accounting.account.create', ...)`.
  - Posting financial entries delegates exclusively to `executeRegisteredAction('accounting.journal.postFromPlugin', { plugin_id: 'nexcore.plugin.nexcustody', ... })`.
  - Supplier settlements from custody delegate to `executeRegisteredAction('accounting.paymentEntry.create', ...)` / `accounting.paymentEntry.cancel`.
  - Fixed-asset acquisitions from custody delegate to `executeRegisteredAction('accounting.fixedAsset.register', ...)` / `accounting.fixedAsset.dispose`.
- **Full `defineAction` & `403 PLUGIN_DISABLED` Parity (`scripts/lint-agent-parity.mjs`):** Every `/api/custody/*`, `/api/accounting/backoffice-expenses*`, `/api/accounting/supplier-bills*`, `/api/accounting/fixed-assets*`, and `/api/branches/:id/cutoff` route in `apps/web-shell/src/plugins/` delegates strictly to `executeRegisteredAction(..., { enforcePluginEntitlements: true })`.

## 3. Manual Plugin Mode & Zero Hardcoding
- All 9 official built-in plugins (`nexbooks`, `nexreports`, `nexstock`, `nexcash`, `nexkitchen`, `nexcrm`, `nexcustody`, `nexpulse`, `nexpilot`) default to `default_enabled: true` and are initialized enabled on `seedFreshCompanyDatabase` (`Manual Mode`).
- `SettingsPage` removes the sector Presets card grid while retaining `Developer PIN`-gated per-plugin switches (with dependent cascade modal) and `POST /api/plugins/preset` API compatibility.
- Zero business-specific names (`The Bridge`, people, or tenants) appear anywhere in `NexCore` code, seeds, or tests.
