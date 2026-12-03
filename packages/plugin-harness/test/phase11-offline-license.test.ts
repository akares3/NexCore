import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUILTIN_NEXCORE_PLUGINS,
  CompositePluginEntitlementProvider,
  LocalDeveloperPinProvider,
  OfflineEd25519LicenseProvider,
  computeMachineId,
  generateLicenseKeyPair,
  signOfflineLicenseToken,
  verifyOfflineLicenseToken,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

describe('Phase 11 — Offline Ed25519 + Machine ID Commercial Licensing', () => {
  it('verifies perpetual, expiring, 7-day grace, expired (core_free preserved), tampered signature, and machine mismatch', () => {
    const dir = makeTempDir('nexcore-lic-unit-');
    const machineId = computeMachineId('unit-test-machine-seed-01');
    expect(machineId).toMatch(/^NC-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/);
    expect(computeMachineId('unit-test-machine-seed-01')).toBe(machineId);

    const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
    const nexbooksManifest = BUILTIN_NEXCORE_PLUGINS.find((m) => m.id === 'nexcore.plugin.nexbooks');
    const nexcashManifest = BUILTIN_NEXCORE_PLUGINS.find((m) => m.id === 'nexcore.plugin.nexcash');
    expect(nexbooksManifest?.billing_tier).toBe('core_free');
    expect(nexcashManifest?.billing_tier).toBe('commercial');

    // 1. Unconfigured permissive mode
    const unconfigured = new OfflineEd25519LicenseProvider({
      nexcoreHome: dir,
      publicKeyPem,
      machineId,
    });
    expect(unconfigured.getStatus().state).toBe('unconfigured');
    expect(unconfigured.isPluginAllowed('nexcore.plugin.nexcash', nexcashManifest)).toBe(true);

    // 2. Valid perpetual license (expires_at: null)
    const perpetualToken = signOfflineLicenseToken(
      {
        license_id: 'lic_perpetual_01',
        customer_name: 'متجر النيل',
        machine_id: machineId,
        licensed_plugins: ['*'],
        issued_at: '2026-01-01T00:00:00.000Z',
        expires_at: null,
      },
      privateKeyPem,
    );
    expect(perpetualToken.startsWith('NEXCORE-LIC-V1.')).toBe(true);
    const perpetualVerified = verifyOfflineLicenseToken(perpetualToken, {
      publicKeyPem,
      expectedMachineId: machineId,
    });
    expect(perpetualVerified.valid).toBe(true);
    expect(perpetualVerified.state).toBe('valid');

    // 3. Tampered payload/signature rejected deterministically
    const tokenParts = perpetualToken.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        machine_id: machineId,
        licensed_plugins: ['*'],
        issued_at: '2026-01-01T00:00:00.000Z',
        expires_at: null,
        customer_name: 'Hacked',
      }),
      'utf8',
    ).toString('base64url');
    const tamperedToken = `${tokenParts[0]}.${tamperedPayload}.${tokenParts[2]}`;
    const tamperedResult = verifyOfflineLicenseToken(tamperedToken, {
      publicKeyPem,
      expectedMachineId: machineId,
    });
    expect(tamperedResult.valid).toBe(false);
    expect(tamperedResult.state).toBe('invalid');
    expect(tamperedResult.error_code).toBe('INVALID_LICENSE_SIGNATURE');

    // 4. Machine ID mismatch rejected
    const wrongMachine = verifyOfflineLicenseToken(perpetualToken, {
      publicKeyPem,
      expectedMachineId: 'NC-0000-0000-0000-0000',
    });
    expect(wrongMachine.valid).toBe(false);
    expect(wrongMachine.state).toBe('machine_mismatch');
    expect(wrongMachine.error_code).toBe('LICENSE_MACHINE_MISMATCH');

    // 5. Expiring -> 7-day grace -> expired locking commercial plugins while preserving core_free NexBooks
    const expiresAt = Date.parse('2026-06-01T00:00:00.000Z');
    const expiringToken = signOfflineLicenseToken(
      {
        license_id: 'lic_exp_01',
        customer_name: 'كافيه المعادي',
        machine_id: machineId,
        licensed_plugins: ['nexcore.plugin.nexcash', 'nexcore.plugin.nexstock'],
        issued_at: '2026-01-01T00:00:00.000Z',
        expires_at: new Date(expiresAt).toISOString(),
      },
      privateKeyPem,
    );

    let nowMs = expiresAt - 86_400_000;
    const provider = new OfflineEd25519LicenseProvider({
      nexcoreHome: dir,
      publicKeyPem,
      machineId,
      nowProvider: () => nowMs,
      graceDays: 7,
    });
    fs.mkdirSync(path.dirname(provider.getLicenseFilePath()), { recursive: true });
    fs.writeFileSync(provider.getLicenseFilePath(), expiringToken, 'utf8');
    expect(provider.getStatus().state).toBe('valid');
    expect(provider.isPluginAllowed('nexcore.plugin.nexcash', nexcashManifest)).toBe(true);

    // Day 3 after expiry -> in_grace (non-blocking)
    nowMs = expiresAt + 3 * 86_400_000;
    const graceStatus = provider.getStatus();
    expect(graceStatus.state).toBe('in_grace');
    expect(graceStatus.grace_days_remaining).toBe(4);
    expect(provider.isPluginAllowed('nexcore.plugin.nexcash', nexcashManifest)).toBe(true);

    // Day 8 after expiry -> expired (locks commercial plugins, preserves core_free NexBooks)
    nowMs = expiresAt + 8 * 86_400_000;
    const expiredStatus = provider.getStatus();
    expect(expiredStatus.state).toBe('expired');
    expect(expiredStatus.error_code).toBe('LICENSE_EXPIRED');
    expect(provider.isPluginAllowed('nexcore.plugin.nexcash', nexcashManifest)).toBe(false);
    expect(provider.isPluginAllowed('nexcore.plugin.nexbooks', nexbooksManifest)).toBe(true);

    // 6. CompositePluginEntitlementProvider enforces both Developer PIN and License lock
    const devPinProvider = new LocalDeveloperPinProvider({
      inMemoryOnly: true,
      initialPin: '654321',
    });
    const composite = new CompositePluginEntitlementProvider({
      pinProvider: devPinProvider,
      licenseProvider: provider,
    });

    const enableCashExpired = composite.verifyEntitlement({
      branchId: 'branch_br1',
      pluginId: 'nexcore.plugin.nexcash',
      operation: 'enable',
      developerPin: '654321',
    });
    expect(enableCashExpired.allowed).toBe(false);
    expect(enableCashExpired.reason).toContain('LICENSE_EXPIRED');

    // Disabling an already-enabled plugin and enabling core_free NexBooks remain allowed
    const disableCashExpired = composite.verifyEntitlement({
      branchId: 'branch_br1',
      pluginId: 'nexcore.plugin.nexcash',
      operation: 'disable',
      developerPin: '654321',
    });
    expect(disableCashExpired.allowed).toBe(true);

    const enableBooksExpired = composite.verifyEntitlement({
      branchId: 'branch_br1',
      pluginId: 'nexcore.plugin.nexbooks',
      operation: 'enable',
      developerPin: '654321',
    });
    expect(enableBooksExpired.allowed).toBe(true);
  });
});
