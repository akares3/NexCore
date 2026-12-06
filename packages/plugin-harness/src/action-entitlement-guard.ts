import type { DatabaseSync } from 'node:sqlite';
import {
  registerActionPluginGuard,
  registerActionVisibilityFilter,
  resolveBranchIdFromPayload,
  type ActionPluginGuardContext,
  type ActionVisibilityFilterFn,
} from '@nexcore/core';
import {
  OfflineEd25519LicenseProvider,
  registerSharedLicenseProviderInstance,
} from './offline-license.js';
import { BUILTIN_NEXCORE_PLUGINS, NexCorePluginHarness } from './plugin-registry.js';
import type { NexCorePluginManifest } from './types.js';

const KERNEL_ALWAYS_ALLOWED_ACTIONS: ReadonlySet<string> = new Set([
  'system.ping',
  'inventory.branch.setup',
]);

interface ActionPluginLookupIndex {
  explicitMap: Map<string, string>;
  sortedPrefixes: Array<{ prefix: string; pluginId: string }>;
}

function getManifestPriorityScore(pluginId: string): number {
  if (pluginId === 'nexcore.plugin.nexkitchen') return 0;
  if (pluginId === 'nexcore.plugin.nexcash') return 2;
  return 1;
}

function buildActionPluginLookupIndex(
  manifests: readonly NexCorePluginManifest[],
): ActionPluginLookupIndex {
  const orderedManifests = [...manifests].sort(
    (a, b) => getManifestPriorityScore(a.id) - getManifestPriorityScore(b.id),
  );
  const explicitMap = new Map<string, string>();
  const prefixEntries: Array<{ prefix: string; pluginId: string; priority: number }> = [];

  for (const manifest of orderedManifests) {
    const priority = getManifestPriorityScore(manifest.id);
    for (const action of manifest.explicit_actions ?? []) {
      if (!explicitMap.has(action)) {
        explicitMap.set(action, manifest.id);
      }
    }
    for (const prefix of manifest.action_prefixes ?? []) {
      if (prefix) {
        prefixEntries.push({ prefix, pluginId: manifest.id, priority });
      }
    }
  }

  prefixEntries.sort(
    (a, b) => b.prefix.length - a.prefix.length || a.priority - b.priority,
  );

  return {
    explicitMap,
    sortedPrefixes: prefixEntries.map(({ prefix, pluginId }) => ({ prefix, pluginId })),
  };
}

const sharedEntitlementRegistry = new NexCorePluginHarness();
let sharedActionLicenseProvider = new OfflineEd25519LicenseProvider();
registerSharedLicenseProviderInstance(sharedActionLicenseProvider);

export function getSharedActionLicenseProvider(): OfflineEd25519LicenseProvider {
  return sharedActionLicenseProvider;
}

export function setSharedActionLicenseProvider(provider: OfflineEd25519LicenseProvider): void {
  sharedActionLicenseProvider = provider;
  registerSharedLicenseProviderInstance(provider);
}

/**
 * Declarative, precedence-preserving mapping from any registered action name to its owning plugin ID.
 * Returns `null` for Core Kernel actions (always allowed regardless of plugin toggles or commercial license).
 *
 * Precedence:
 * 1. `KERNEL_ALWAYS_ALLOWED_ACTIONS`, `core.*`, `system.*` -> `null`
 * 2. Manifest `explicit_actions` (`nexkitchen` prioritized before `nexcash`)
 * 3. Longest-prefix match over manifest `action_prefixes` (`kds.`, `pos.delivery.`, etc. before `pos.`)
 */
export function resolvePluginIdForAction(
  actionName: string,
  manifests: readonly NexCorePluginManifest[] = sharedEntitlementRegistry.getAllManifests(),
): string | null {
  const normalized = actionName.trim();
  if (!normalized || KERNEL_ALWAYS_ALLOWED_ACTIONS.has(normalized)) {
    return null;
  }
  if (normalized.startsWith('core.') || normalized.startsWith('system.')) {
    return null;
  }

  const effectiveManifests = manifests.length > 0 ? manifests : BUILTIN_NEXCORE_PLUGINS;
  const index = buildActionPluginLookupIndex(effectiveManifests);

  const explicitOwner = index.explicitMap.get(normalized);
  if (explicitOwner) {
    return explicitOwner;
  }

  for (const entry of index.sortedPrefixes) {
    if (normalized.startsWith(entry.prefix)) {
      return entry.pluginId;
    }
  }

  return null;
}

function parsePluginStateFlag(valueJson: string): boolean | null {
  try {
    const parsed = JSON.parse(valueJson) as { is_enabled?: boolean; enabled?: boolean };
    if (typeof parsed.is_enabled === 'boolean') {
      return parsed.is_enabled;
    }
    if (typeof parsed.enabled === 'boolean') {
      return parsed.enabled;
    }
  } catch {
    // ignore invalid JSON
  }
  return null;
}

function hasExplicitPluginDisableRow(
  db: DatabaseSync,
  branchId: string,
  pluginId: string,
): boolean {
  for (const key of [`plugin_state:${pluginId}`, `plugin_enabled:${pluginId}`]) {
    const row = db
      .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
      .get(key, branchId) as { value_json: string } | undefined;
    if (!row) continue;
    const state = parsePluginStateFlag(row.value_json);
    if (state !== null) {
      return !state;
    }
  }
  return false;
}

function assertCommercialLicenseAllowed(
  licenseProvider: OfflineEd25519LicenseProvider,
  pluginId: string,
  manifest: NexCorePluginManifest | undefined,
): void {
  const check = licenseProvider.checkPluginEntitlement(pluginId, manifest);
  if (!check.allowed) {
    throw new Error(
      check.reason ?? `LICENSE_EXPIRED: commercial plugin '${pluginId}' is locked`,
    );
  }
}

export function createActionPluginEntitlementGuard(
  registry: NexCorePluginHarness = sharedEntitlementRegistry,
  licenseProvider?: OfflineEd25519LicenseProvider,
): (ctx: ActionPluginGuardContext) => void {
  return (ctx: ActionPluginGuardContext): void => {
    const pluginId = resolvePluginIdForAction(ctx.actionName, registry.getAllManifests());
    if (!pluginId) {
      return;
    }

    const manifest =
      registry.getManifest(pluginId) ??
      BUILTIN_NEXCORE_PLUGINS.find((m) => m.id === pluginId);
    const brand = manifest?.brand_name ?? pluginId;
    const activeLicenseProvider = licenseProvider ?? sharedActionLicenseProvider;
    let branchId = resolveBranchIdFromPayload(ctx.db, ctx.rawInput, ctx.branchId);

    if (!branchId) {
      const activeBranches = ctx.db
        .prepare('SELECT id FROM branches WHERE is_active = 1 ORDER BY rowid ASC')
        .all() as Array<{ id: string }>;

      if (ctx.mode === 'explicit_only') {
        if (activeBranches.length === 0) {
          assertCommercialLicenseAllowed(activeLicenseProvider, pluginId, manifest);
          return;
        }
        if (activeBranches.length === 1) {
          const singleBranchId = activeBranches[0]!.id;
          if (hasExplicitPluginDisableRow(ctx.db, singleBranchId, pluginId)) {
            throw new Error(
              `PLUGIN_DISABLED: plugin '${brand}' (${pluginId}) is disabled for branch '${singleBranchId}'`,
            );
          }
          assertCommercialLicenseAllowed(activeLicenseProvider, pluginId, manifest);
          return;
        }
        const allDisabled = activeBranches.every((b) =>
          hasExplicitPluginDisableRow(ctx.db, b.id, pluginId),
        );
        if (allDisabled) {
          throw new Error(
            `PLUGIN_DISABLED: plugin '${brand}' (${pluginId}) is disabled across all active branches`,
          );
        }
        assertCommercialLicenseAllowed(activeLicenseProvider, pluginId, manifest);
        return;
      }

      if (activeBranches.length === 1) {
        branchId = activeBranches[0]!.id;
      } else {
        throw new Error(
          `PLUGIN_DISABLED: branch_id is required to verify '${brand}' (${pluginId}) entitlement`,
        );
      }
    }

    if (ctx.mode === 'explicit_only') {
      if (hasExplicitPluginDisableRow(ctx.db, branchId, pluginId)) {
        throw new Error(
          `PLUGIN_DISABLED: plugin '${brand}' (${pluginId}) is disabled for branch '${branchId}'`,
        );
      }
      assertCommercialLicenseAllowed(activeLicenseProvider, pluginId, manifest);
      return;
    }

    const enabled = registry.isPluginEnabled(ctx.db, branchId, pluginId);
    if (!enabled) {
      const defaultEnabled = manifest?.default_enabled ?? false;
      throw new Error(
        `PLUGIN_DISABLED: plugin '${brand}' (${pluginId}) is disabled for branch '${branchId}' (default_enabled=${String(defaultEnabled)})`,
      );
    }

    assertCommercialLicenseAllowed(activeLicenseProvider, pluginId, manifest);
  };
}

export function createActionVisibilityFilter(
  registry: NexCorePluginHarness = sharedEntitlementRegistry,
  licenseProvider?: OfflineEd25519LicenseProvider,
): ActionVisibilityFilterFn {
  return (db: DatabaseSync, actionName: string, branchId: string): boolean => {
    const pluginId = resolvePluginIdForAction(actionName, registry.getAllManifests());
    if (!pluginId) {
      return true;
    }
    if (!registry.isPluginEnabled(db, branchId, pluginId)) {
      return false;
    }
    const manifest =
      registry.getManifest(pluginId) ??
      BUILTIN_NEXCORE_PLUGINS.find((m) => m.id === pluginId);
    return (licenseProvider ?? sharedActionLicenseProvider).isPluginAllowed(pluginId, manifest);
  };
}

export function installActionPluginEntitlementGuard(
  registry: NexCorePluginHarness = sharedEntitlementRegistry,
  licenseProvider?: OfflineEd25519LicenseProvider,
): void {
  if (licenseProvider) {
    sharedActionLicenseProvider = licenseProvider;
  }
  registerActionPluginGuard(createActionPluginEntitlementGuard(registry, licenseProvider));
  registerActionVisibilityFilter(createActionVisibilityFilter(registry, licenseProvider));
}

// Auto-register the authoritative plugin entitlement guard and visibility filter whenever @nexcore/plugin-harness is loaded.
installActionPluginEntitlementGuard(sharedEntitlementRegistry);
