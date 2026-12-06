import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertPathWithinAllowedRoots, defineAction } from '@nexcore/core';
import type { LocalDeveloperPinProvider } from './developer-gate.js';
import { computeMachineId } from './machine-id.js';
import { BUILTIN_NEXCORE_PLUGINS, type NexCorePluginHarness } from './plugin-registry.js';
import type {
  LicenseStatusSnapshot,
  LicenseVerificationState,
  NexCoreLicensePayload,
  NexCorePluginManifest,
  PluginEntitlementContext,
  PluginEntitlementProvider,
  PluginEntitlementResult,
} from './types.js';

export const NEXCORE_LICENSE_TOKEN_PREFIX = 'NEXCORE-LIC-V1';
export const DEFAULT_LICENSE_GRACE_DAYS = 7;
const MS_PER_DAY = 86_400_000;

/**
 * Default embedded NexSolutions Ed25519 SPKI public key (public verification key only — private key never ships).
 * Override in tests or enterprise deployments via `NEXCORE_LICENSE_PUBLIC_KEY` or provider constructor options.
 */
export const DEFAULT_NEXSOLUTIONS_LICENSE_PUBLIC_KEY_PEM =
  '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEALrROeYP7yejT6lLZm4+BtjWU1A6B8SDwuiBQv+Ni1T0=\n-----END PUBLIC KEY-----\n';

export interface LicenseKeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
}

export interface ParsedOfflineLicenseToken {
  prefix: string;
  payloadBase64Url: string;
  signatureBase64Url: string;
  payload: NexCoreLicensePayload;
}

export interface VerifyOfflineLicenseOptions {
  publicKeyPem?: string;
  expectedMachineId?: string;
  nowMs?: number;
  graceDays?: number;
}

export interface LicenseTokenVerificationResult {
  valid: boolean;
  state: LicenseVerificationState;
  machine_id: string;
  error_code: string | null;
  grace_days: number;
  grace_days_remaining: number | null;
  payload: NexCoreLicensePayload | null;
  message_ar: string;
  message_en: string;
}

export interface OfflineLicenseProviderOptions {
  nexcoreHome?: string;
  licenseFilePath?: string;
  publicKeyPem?: string;
  machineId?: string;
  machineIdSeed?: string;
  graceDays?: number;
  requireLicense?: boolean;
  nowProvider?: () => number;
  tokenOverride?: string;
}

export interface PluginLicenseCheckResult {
  allowed: boolean;
  errorCode?: string;
  reason?: string;
  snapshot: LicenseStatusSnapshot;
}

function normalizePem(raw: string): string {
  return raw.replace(/\\n/g, '\n').trim();
}

export function resolveNexcoreHomeDir(nexcoreHome?: string): string {
  const candidate = nexcoreHome?.trim() || process.env['NEXCORE_HOME']?.trim();
  return candidate ? path.resolve(candidate) : path.resolve(os.homedir(), '.nexcore');
}

export function resolveLicenseFilePath(nexcoreHome?: string): string {
  return path.join(resolveNexcoreHomeDir(nexcoreHome), 'license.key');
}

export function resolveConfiguredPublicKeyPem(overridePem?: string): string {
  if (overridePem && overridePem.trim().length > 0) {
    return normalizePem(overridePem);
  }
  const envPem = process.env['NEXCORE_LICENSE_PUBLIC_KEY'];
  if (envPem && envPem.trim().length > 0) {
    return normalizePem(envPem);
  }
  return DEFAULT_NEXSOLUTIONS_LICENSE_PUBLIC_KEY_PEM;
}

export function generateLicenseKeyPair(): LicenseKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
  };
}

function validateLicensePayload(raw: unknown): NexCoreLicensePayload {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('INVALID_LICENSE_FORMAT: license payload must be an object');
  }
  const obj = raw as Record<string, unknown>;
  const machineId = typeof obj['machine_id'] === 'string' ? obj['machine_id'].trim() : '';
  if (!machineId) {
    throw new Error('INVALID_LICENSE_FORMAT: license payload requires non-empty machine_id');
  }

  const rawPlugins = obj['licensed_plugins'];
  if (!Array.isArray(rawPlugins) || rawPlugins.length === 0) {
    throw new Error('INVALID_LICENSE_FORMAT: license payload requires non-empty licensed_plugins');
  }
  const licensedPlugins: string[] = [];
  for (const item of rawPlugins) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new Error('INVALID_LICENSE_FORMAT: licensed_plugins entries must be non-empty strings');
    }
    licensedPlugins.push(item.trim());
  }

  const issuedAt = typeof obj['issued_at'] === 'string' ? obj['issued_at'].trim() : '';
  if (!issuedAt || !Number.isFinite(Date.parse(issuedAt))) {
    throw new Error('INVALID_LICENSE_FORMAT: license payload requires valid issued_at ISO timestamp');
  }

  const rawExpires = obj['expires_at'];
  let expiresAt: string | null = null;
  if (rawExpires !== null && rawExpires !== undefined) {
    if (typeof rawExpires !== 'string' || rawExpires.trim().length === 0 || !Number.isFinite(Date.parse(rawExpires))) {
      throw new Error('INVALID_LICENSE_FORMAT: license payload expires_at must be ISO timestamp or null');
    }
    expiresAt = rawExpires.trim();
  }

  return {
    machine_id: machineId,
    licensed_plugins: licensedPlugins,
    issued_at: issuedAt,
    expires_at: expiresAt,
    ...(typeof obj['license_id'] === 'string' && obj['license_id'].trim()
      ? { license_id: obj['license_id'].trim() }
      : {}),
    ...(typeof obj['customer_name'] === 'string' && obj['customer_name'].trim()
      ? { customer_name: obj['customer_name'].trim() }
      : {}),
    ...(typeof obj['tier'] === 'string' && obj['tier'].trim()
      ? { tier: obj['tier'].trim() }
      : {}),
    ...(typeof obj['notes'] === 'string' && obj['notes'].trim()
      ? { notes: obj['notes'].trim() }
      : {}),
  };
}

export function signOfflineLicenseToken(
  payload: NexCoreLicensePayload,
  privateKeyPem: string,
): string {
  const normalizedPayload = validateLicensePayload(payload);
  const payloadJson = JSON.stringify(normalizedPayload);
  const payloadBase64Url = Buffer.from(payloadJson, 'utf8').toString('base64url');
  const sig = crypto.sign(
    null,
    Buffer.from(payloadBase64Url, 'utf8'),
    normalizePem(privateKeyPem),
  );
  return `${NEXCORE_LICENSE_TOKEN_PREFIX}.${payloadBase64Url}.${sig.toString('base64url')}`;
}

export function parseOfflineLicenseToken(token: string): ParsedOfflineLicenseToken {
  if (typeof token !== 'string') {
    throw new Error('INVALID_LICENSE_FORMAT: token must be a string');
  }
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== NEXCORE_LICENSE_TOKEN_PREFIX || !parts[1] || !parts[2]) {
    throw new Error('INVALID_LICENSE_FORMAT: expected NEXCORE-LIC-V1.<payload>.<signature>');
  }
  const [, payloadBase64Url, signatureBase64Url] = parts;
  let parsedJson: unknown;
  try {
    const decoded = Buffer.from(payloadBase64Url, 'base64url').toString('utf8');
    parsedJson = JSON.parse(decoded) as unknown;
  } catch {
    throw new Error('INVALID_LICENSE_FORMAT: malformed base64url JSON payload');
  }
  const payload = validateLicensePayload(parsedJson);
  return {
    prefix: NEXCORE_LICENSE_TOKEN_PREFIX,
    payloadBase64Url,
    signatureBase64Url,
    payload,
  };
}

export function verifyOfflineLicenseToken(
  token: string,
  options: VerifyOfflineLicenseOptions = {},
): LicenseTokenVerificationResult {
  const expectedMachineId = options.expectedMachineId?.trim() || computeMachineId();
  const graceDays =
    typeof options.graceDays === 'number' && Number.isFinite(options.graceDays) && options.graceDays >= 0
      ? Math.trunc(options.graceDays)
      : DEFAULT_LICENSE_GRACE_DAYS;
  const nowMs = options.nowMs ?? Date.now();
  const publicKeyPem = resolveConfiguredPublicKeyPem(options.publicKeyPem);

  let parsed: ParsedOfflineLicenseToken;
  try {
    parsed = parseOfflineLicenseToken(token);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      state: 'invalid',
      machine_id: expectedMachineId,
      error_code: 'INVALID_LICENSE_SIGNATURE',
      grace_days: graceDays,
      grace_days_remaining: null,
      payload: null,
      message_ar: `مفتاح الترخيص غير صالح (${detail}).`,
      message_en: `Invalid license token (${detail}).`,
    };
  }

  let sigOk = false;
  try {
    const sigBuf = Buffer.from(parsed.signatureBase64Url, 'base64url');
    const payloadBuf = Buffer.from(parsed.payloadBase64Url, 'utf8');
    sigOk = sigBuf.length > 0 && crypto.verify(null, payloadBuf, publicKeyPem, sigBuf);
  } catch {
    sigOk = false;
  }

  if (!sigOk) {
    return {
      valid: false,
      state: 'invalid',
      machine_id: expectedMachineId,
      error_code: 'INVALID_LICENSE_SIGNATURE',
      grace_days: graceDays,
      grace_days_remaining: null,
      payload: null,
      message_ar: 'توقيع مفتاح الترخيص غير صحيح أو تم تعديله.',
      message_en: 'License Ed25519 signature verification failed.',
    };
  }

  if (parsed.payload.machine_id !== expectedMachineId) {
    return {
      valid: false,
      state: 'machine_mismatch',
      machine_id: expectedMachineId,
      error_code: 'LICENSE_MACHINE_MISMATCH',
      grace_days: graceDays,
      grace_days_remaining: null,
      payload: parsed.payload,
      message_ar: 'هذا الترخيص مربوط بجهاز آخر ولا يطابق بصمة هذا الجهاز.',
      message_en: `License machine_id '${parsed.payload.machine_id}' does not match '${expectedMachineId}'.`,
    };
  }

  if (parsed.payload.expires_at === null) {
    return {
      valid: true,
      state: 'valid',
      machine_id: expectedMachineId,
      error_code: null,
      grace_days: graceDays,
      grace_days_remaining: null,
      payload: parsed.payload,
      message_ar: 'الترخيص الدائم مفعّل وصالح.',
      message_en: 'Perpetual offline license is active and valid.',
    };
  }

  const expiresMs = Date.parse(parsed.payload.expires_at);
  if (!Number.isFinite(expiresMs)) {
    return {
      valid: false,
      state: 'invalid',
      machine_id: expectedMachineId,
      error_code: 'INVALID_LICENSE_SIGNATURE',
      grace_days: graceDays,
      grace_days_remaining: null,
      payload: null,
      message_ar: 'تاريخ انتهاء الترخيص غير صالح.',
      message_en: 'License expires_at timestamp is invalid.',
    };
  }

  const elapsedPastExpiryMs = nowMs - expiresMs;
  if (elapsedPastExpiryMs <= 0) {
    return {
      valid: true,
      state: 'valid',
      machine_id: expectedMachineId,
      error_code: null,
      grace_days: graceDays,
      grace_days_remaining: null,
      payload: parsed.payload,
      message_ar: 'الترخيص مفعّل وصالح.',
      message_en: 'Offline license is active and valid.',
    };
  }

  const graceWindowMs = graceDays * MS_PER_DAY;
  if (elapsedPastExpiryMs <= graceWindowMs) {
    const remainingDays = Math.max(1, Math.ceil((graceWindowMs - elapsedPastExpiryMs) / MS_PER_DAY));
    return {
      valid: true,
      state: 'in_grace',
      machine_id: expectedMachineId,
      error_code: null,
      grace_days: graceDays,
      grace_days_remaining: remainingDays,
      payload: parsed.payload,
      message_ar: `انتهت صلاحية الترخيص — أنت الآن في فترة سماح (${remainingDays} يوم متبقي).`,
      message_en: `License expired; operating within ${graceDays}-day grace period (${remainingDays} day(s) remaining).`,
    };
  }

  return {
    valid: false,
    state: 'expired',
    machine_id: expectedMachineId,
    error_code: 'LICENSE_EXPIRED',
    grace_days: graceDays,
    grace_days_remaining: 0,
    payload: parsed.payload,
    message_ar: 'انتهت صلاحية الترخيص وفترة السماح. المحاسبة الأساسية (NexBooks) والنسخ الاحتياطي ما زالا متاحين.',
    message_en: 'License and grace period expired. Commercial plugins are locked while NexBooks and backups remain accessible.',
  };
}

export class OfflineEd25519LicenseProvider {
  private readonly fixedNexcoreHome?: string;
  private readonly fixedLicenseFilePath?: string;
  private readonly publicKeyPem?: string;
  private readonly machineIdOverride?: string;
  private readonly machineIdSeed?: string;
  private readonly graceDays: number;
  private readonly requireLicense: boolean;
  private readonly nowProvider: () => number;
  private readonly tokenOverride?: string;

  public constructor(options: OfflineLicenseProviderOptions = {}) {
    this.fixedNexcoreHome = options.nexcoreHome;
    this.fixedLicenseFilePath = options.licenseFilePath;
    this.publicKeyPem = options.publicKeyPem;
    this.machineIdOverride = options.machineId;
    this.machineIdSeed = options.machineIdSeed;
    this.graceDays = options.graceDays ?? DEFAULT_LICENSE_GRACE_DAYS;
    this.requireLicense = options.requireLicense ?? false;
    this.nowProvider = options.nowProvider ?? (() => Date.now());
    this.tokenOverride = options.tokenOverride;
  }

  public getLicenseFilePath(): string {
    return this.fixedLicenseFilePath
      ? path.resolve(this.fixedLicenseFilePath)
      : resolveLicenseFilePath(this.fixedNexcoreHome);
  }

  public getMachineId(): string {
    return this.machineIdOverride?.trim() || computeMachineId(this.machineIdSeed);
  }

  public getStatus(): LicenseStatusSnapshot {
    const machineId = this.getMachineId();
    const filePath = this.getLicenseFilePath();
    let source: 'none' | 'env' | 'file' = 'none';
    let token: string | null = null;

    if (this.tokenOverride && this.tokenOverride.trim().length > 0) {
      source = 'env';
      token = this.tokenOverride.trim();
    } else if (process.env['NEXCORE_LICENSE_KEY'] && process.env['NEXCORE_LICENSE_KEY'].trim().length > 0) {
      source = 'env';
      token = process.env['NEXCORE_LICENSE_KEY'].trim();
    } else if (fs.existsSync(filePath)) {
      source = 'file';
      token = fs.readFileSync(filePath, 'utf8').trim();
    }

    if (!token) {
      if (!this.requireLicense) {
        return {
          state: 'unconfigured',
          machine_id: machineId,
          source: 'none',
          license_file_path: filePath,
          configured: false,
          allowed_commercial: true,
          licensed_plugins: ['*'],
          issued_at: null,
          expires_at: null,
          grace_days: this.graceDays,
          grace_days_remaining: null,
          error_code: null,
          message_ar: 'الترخيص التجاري غير مُعدّ بعد (وضع التشغيل المفتوح للمطور).',
          message_en: 'Offline commercial license is unconfigured (permissive mode).',
          payload: null,
        };
      }
      return {
        state: 'invalid',
        machine_id: machineId,
        source: 'none',
        license_file_path: filePath,
        configured: false,
        allowed_commercial: false,
        licensed_plugins: [],
        issued_at: null,
        expires_at: null,
        grace_days: this.graceDays,
        grace_days_remaining: null,
        error_code: 'INVALID_LICENSE_SIGNATURE',
        message_ar: 'مطلوب ملف ترخيص تجاري صالح لتشغيل الإضافات المدفوعة.',
        message_en: 'A valid offline commercial license is required.',
        payload: null,
      };
    }

    const verified = verifyOfflineLicenseToken(token, {
      publicKeyPem: this.publicKeyPem,
      expectedMachineId: machineId,
      nowMs: this.nowProvider(),
      graceDays: this.graceDays,
    });

    return {
      state: verified.state,
      machine_id: machineId,
      source,
      license_file_path: filePath,
      configured: true,
      allowed_commercial: verified.valid,
      licensed_plugins: verified.payload?.licensed_plugins ?? [],
      issued_at: verified.payload?.issued_at ?? null,
      expires_at: verified.payload?.expires_at ?? null,
      grace_days: verified.grace_days,
      grace_days_remaining: verified.grace_days_remaining,
      error_code: verified.error_code,
      message_ar: verified.message_ar,
      message_en: verified.message_en,
      payload: verified.payload,
    };
  }

  public checkPluginEntitlement(
    pluginId: string,
    manifest?: Pick<NexCorePluginManifest, 'id' | 'billing_tier'>,
  ): PluginLicenseCheckResult {
    const snapshot = this.getStatus();
    const billingTier =
      manifest?.billing_tier ??
      (pluginId === 'nexcore.plugin.nexbooks' ? 'core_free' : 'commercial');

    if (billingTier === 'core_free') {
      return { allowed: true, snapshot };
    }

    if (snapshot.state === 'unconfigured') {
      return { allowed: true, snapshot };
    }

    if (snapshot.state === 'valid' || snapshot.state === 'in_grace') {
      const covered =
        snapshot.licensed_plugins.includes('*') || snapshot.licensed_plugins.includes(pluginId);
      if (covered) {
        return { allowed: true, snapshot };
      }
      return {
        allowed: false,
        errorCode: 'INVALID_LICENSE_SIGNATURE',
        reason: `INVALID_LICENSE_SIGNATURE: plugin '${pluginId}' is not included in licensed_plugins`,
        snapshot,
      };
    }

    if (snapshot.state === 'expired') {
      return {
        allowed: false,
        errorCode: 'LICENSE_EXPIRED',
        reason: `LICENSE_EXPIRED: commercial license expired beyond ${snapshot.grace_days}-day grace period for '${pluginId}'`,
        snapshot,
      };
    }

    if (snapshot.state === 'machine_mismatch') {
      return {
        allowed: false,
        errorCode: 'LICENSE_MACHINE_MISMATCH',
        reason: `LICENSE_MACHINE_MISMATCH: license is bound to a different machine for '${pluginId}'`,
        snapshot,
      };
    }

    return {
      allowed: false,
      errorCode: 'INVALID_LICENSE_SIGNATURE',
      reason: `INVALID_LICENSE_SIGNATURE: commercial license is invalid or missing for '${pluginId}'`,
      snapshot,
    };
  }

  public isPluginAllowed(
    pluginId: string,
    manifest?: Pick<NexCorePluginManifest, 'id' | 'billing_tier'>,
  ): boolean {
    return this.checkPluginEntitlement(pluginId, manifest).allowed;
  }

  public isRequireLicense(): boolean {
    return this.requireLicense;
  }
}

export interface CompositePluginEntitlementProviderOptions {
  pinProvider: LocalDeveloperPinProvider;
  licenseProvider: OfflineEd25519LicenseProvider;
  harness?: NexCorePluginHarness;
}

export class CompositePluginEntitlementProvider implements PluginEntitlementProvider {
  public readonly id = 'composite_plugin_entitlement';
  private readonly pinProvider: LocalDeveloperPinProvider;
  private readonly licenseProvider: OfflineEd25519LicenseProvider;
  private readonly harness?: NexCorePluginHarness;

  public constructor(options: CompositePluginEntitlementProviderOptions) {
    this.pinProvider = options.pinProvider;
    this.licenseProvider = options.licenseProvider;
    this.harness = options.harness;
  }

  public getPinProvider(): LocalDeveloperPinProvider {
    return this.pinProvider;
  }

  public getLicenseProvider(): OfflineEd25519LicenseProvider {
    return this.licenseProvider;
  }

  public verifyEntitlement(ctx: PluginEntitlementContext): PluginEntitlementResult {
    if (!ctx.allowTestBypass) {
      const pinResult = this.pinProvider.verifyEntitlement(ctx);
      if (!pinResult.allowed) {
        return pinResult;
      }
    }

    if (ctx.operation === 'disable') {
      return { allowed: true };
    }

    const targetPluginId = ctx.pluginId?.trim();
    if (!targetPluginId) {
      return { allowed: true };
    }

    const manifest =
      this.harness?.getManifest(targetPluginId) ??
      BUILTIN_NEXCORE_PLUGINS.find((m) => m.id === targetPluginId);
    const licenseCheck = this.licenseProvider.checkPluginEntitlement(targetPluginId, manifest);
    if (!licenseCheck.allowed) {
      return {
        allowed: false,
        reason: licenseCheck.reason,
      };
    }

    return { allowed: true };
  }
}

function isTestRuntimeEnv(): boolean {
  return process.env['VITEST'] === 'true' || process.env['NODE_ENV'] === 'test';
}

function resolveAllowedLicenseTargets(): string[] {
  const candidates = [resolveNexcoreHomeDir()];
  if (isTestRuntimeEnv()) {
    candidates.push(os.tmpdir());
  }
  return Array.from(new Set(candidates.map((d) => path.resolve(d))));
}

function asObject(raw: unknown, actionName: string): Record<string, unknown> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function optionalStr(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') {
    throw new Error(`${key} must be a string`);
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface CoreLicenseStatusInput {
  nexcore_home?: string;
  license_file_path?: string;
  machine_id_seed?: string;
}

export interface CoreLicenseActivateInput {
  license_key: string;
  nexcore_home?: string;
  license_file_path?: string;
  machine_id_seed?: string;
}

export interface CoreLicenseActivateOutput {
  activated: boolean;
  license_file_path: string;
  status: LicenseStatusSnapshot;
}

let sharedActionLicenseProviderInstance: OfflineEd25519LicenseProvider | null = null;

/**
 * Registers the runtime shared license provider so `core.license.status` matches active enforcement.
 */
export function registerSharedLicenseProviderInstance(
  provider: OfflineEd25519LicenseProvider,
): void {
  sharedActionLicenseProviderInstance = provider;
}

export function getRegisteredSharedLicenseProviderInstance(): OfflineEd25519LicenseProvider | null {
  return sharedActionLicenseProviderInstance;
}

export const coreLicenseStatusAction = defineAction<
  CoreLicenseStatusInput,
  LicenseStatusSnapshot
>({
  name: 'core.license.status',
  module: 'core',
  permissionCode: 'core.audit.read',
  additionalPermissionCodes: ['core.module.manage'],
  description: 'Returns offline Ed25519 commercial license status and deterministic machine fingerprint.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'license',
  inputSchema: {
    type: 'object',
    properties: {
      nexcore_home: { type: 'string' },
      license_file_path: { type: 'string' },
      machine_id_seed: { type: 'string' },
    },
    additionalProperties: false,
  },
  validate(raw) {
    const obj = asObject(raw, 'core.license.status');
    return {
      nexcore_home: optionalStr(obj, 'nexcore_home'),
      license_file_path: optionalStr(obj, 'license_file_path'),
      machine_id_seed: optionalStr(obj, 'machine_id_seed'),
    };
  },
  getEntityId(input) {
    return computeMachineId(input.machine_id_seed);
  },
  handler(_ctx, input) {
    if (!input.nexcore_home && !input.license_file_path && !input.machine_id_seed) {
      if (sharedActionLicenseProviderInstance) {
        return sharedActionLicenseProviderInstance.getStatus();
      }
    }
    const allowedRoots = resolveAllowedLicenseTargets();
    const safeHome = input.nexcore_home
      ? assertPathWithinAllowedRoots(input.nexcore_home, allowedRoots, {
          label: 'nexcore_home',
          allowExactRoot: true,
        })
      : undefined;
    const safeLicensePath = input.license_file_path
      ? assertPathWithinAllowedRoots(input.license_file_path, allowedRoots, {
          label: 'license_file_path',
        })
      : undefined;
    const effectiveSeed = isTestRuntimeEnv() ? input.machine_id_seed : undefined;
    const provider = new OfflineEd25519LicenseProvider({
      nexcoreHome: safeHome,
      licenseFilePath: safeLicensePath,
      machineIdSeed: effectiveSeed,
      requireLicense: sharedActionLicenseProviderInstance?.isRequireLicense(),
    });
    return provider.getStatus();
  },
});

export const coreLicenseActivateAction = defineAction<
  CoreLicenseActivateInput,
  CoreLicenseActivateOutput
>({
  name: 'core.license.activate',
  module: 'core',
  permissionCode: 'core.module.manage',
  description: 'Verifies an offline Ed25519 license token against machine_id, writes license.key, and logs activation.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'license',
  validate(raw) {
    const obj = asObject(raw, 'core.license.activate');
    const licenseKey = optionalStr(obj, 'license_key');
    if (!licenseKey) {
      throw new Error('core.license.activate requires non-empty license_key');
    }
    return {
      license_key: licenseKey,
      nexcore_home: optionalStr(obj, 'nexcore_home'),
      license_file_path: optionalStr(obj, 'license_file_path'),
      machine_id_seed: optionalStr(obj, 'machine_id_seed'),
    };
  },
  getEntityId(input) {
    return computeMachineId(input.machine_id_seed);
  },
  handler(ctx, input) {
    if (ctx.actorType === 'user' && ctx.actorId) {
      const roleRow = ctx.db
        .prepare(
          `SELECT r.code AS role_code
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ?`,
        )
        .get(ctx.actorId) as { role_code: string } | undefined;
      if (roleRow?.role_code !== 'owner') {
        throw new Error('RBAC_DENIED: only owner may activate commercial offline licenses');
      }
    }

    const effectiveSeed = isTestRuntimeEnv() ? input.machine_id_seed : undefined;
    const expectedMachineId = computeMachineId(effectiveSeed);
    const verification = verifyOfflineLicenseToken(input.license_key, {
      expectedMachineId,
    });

    if (verification.state === 'invalid') {
      throw new Error(`INVALID_LICENSE_SIGNATURE: ${verification.message_en}`);
    }
    if (verification.state === 'machine_mismatch') {
      throw new Error(`LICENSE_MACHINE_MISMATCH: ${verification.message_en}`);
    }
    if (verification.state === 'expired') {
      throw new Error(`LICENSE_EXPIRED: ${verification.message_en}`);
    }

    const allowedRoots = resolveAllowedLicenseTargets();
    const safeHome = input.nexcore_home
      ? assertPathWithinAllowedRoots(input.nexcore_home, allowedRoots, {
          label: 'nexcore_home',
          allowExactRoot: true,
        })
      : undefined;
    const targetPath = input.license_file_path
      ? assertPathWithinAllowedRoots(input.license_file_path, allowedRoots, {
          label: 'license_file_path',
        })
      : resolveLicenseFilePath(safeHome);

    if (!ctx.dryRun) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, `${input.license_key.trim()}\n`, 'utf8');
    }

    const snapshotProvider = new OfflineEd25519LicenseProvider({
      nexcoreHome: safeHome,
      licenseFilePath: targetPath,
      machineIdSeed: effectiveSeed,
      tokenOverride: ctx.dryRun ? input.license_key : undefined,
    });

    return {
      activated: true,
      license_file_path: targetPath,
      status: snapshotProvider.getStatus(),
    };
  },
});
