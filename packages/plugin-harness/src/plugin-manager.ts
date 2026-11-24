import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  BUILTIN_NEXCORE_PLUGINS,
  type NexCorePluginHarness,
  type StoredPluginState,
} from './plugin-registry.js';
import type {
  CatalogPluginItem,
  ExternalPluginManifest,
  NexCorePluginManifest,
} from './types.js';

function sanitizePluginId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new Error(`INVALID_PLUGIN_ID: '${id}'`);
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,63}$/.test(trimmed)) {
    throw new Error(`INVALID_PLUGIN_ID: '${id}'`);
  }
  return trimmed;
}

function sanitizeStoreKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new Error(`INVALID_STORE_KEY: '${key}'`);
  }
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(trimmed)) {
    throw new Error(`INVALID_STORE_KEY: '${key}'`);
  }
  return trimmed;
}

function resolveSafePath(baseDir: string, relativePath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, relativePath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`PATH_TRAVERSAL_DETECTED: '${relativePath}'`);
  }
  return resolvedTarget;
}

export function toNexCorePluginManifest(external: ExternalPluginManifest): NexCorePluginManifest {
  return {
    id: external.id,
    brand_name: external.brand_name,
    title_ar: external.title_ar,
    description_ar: external.description_ar,
    version: external.version,
    vertical: external.vertical ?? 'custom',
    requires: external.requires ?? [],
    actions: external.actions ?? [],
    ui_slots: external.ui_slots ?? [],
    default_enabled: external.default_enabled ?? true,
    availability: external.availability ?? 'installed',
    icon: external.icon ?? 'puzzle',
    ui_schema: external.ui_schema,
    client_entry: external.client_entry,
  };
}

export interface PluginManagerOptions {
  pluginsDir?: string;
  harness?: NexCorePluginHarness;
}

/**
 * Manages persistent external plugin bundles under <NEXCORE_HOME>/plugins/.
 * Supports installation, uninstallation (with Undo via .removed/), restoration,
 * and isolated per-plugin key-value storage without kernel DB table access.
 *
 * Clean-room TypeScript adaptation inspired by deepseek-harness (MIT).
 */
export class NexCorePluginManager {
  public readonly pluginsDir: string;
  public readonly removedDir: string;
  public readonly harness?: NexCorePluginHarness;

  public constructor(options?: PluginManagerOptions) {
    if (options?.pluginsDir) {
      this.pluginsDir = path.resolve(options.pluginsDir);
    } else if (process.env.NEXCORE_HOME) {
      this.pluginsDir = path.resolve(process.env.NEXCORE_HOME, 'plugins');
    } else {
      this.pluginsDir = path.join(os.homedir(), '.nexcore', 'plugins');
    }

    this.removedDir = path.join(this.pluginsDir, '.removed');
    this.harness = options?.harness;

    fs.mkdirSync(this.pluginsDir, { recursive: true });
    fs.mkdirSync(this.removedDir, { recursive: true });
  }

  public installExternalPlugin(
    manifest: ExternalPluginManifest,
    options?: {
      files?: Record<string, string>;
      overwrite?: boolean;
    },
  ): { installedPath: string; manifest: ExternalPluginManifest } {
    const id = sanitizePluginId(manifest.id);
    if (!manifest.brand_name || !manifest.title_ar || !manifest.version) {
      throw new Error(`INVALID_PLUGIN_MANIFEST: missing required fields for '${id}'`);
    }

    const pluginDir = resolveSafePath(this.pluginsDir, id);
    if (fs.existsSync(pluginDir) && !options?.overwrite) {
      throw new Error(`PLUGIN_ALREADY_INSTALLED: '${id}'`);
    }

    // Clean up .removed copy if present
    const removedCopy = resolveSafePath(this.removedDir, id);
    if (fs.existsSync(removedCopy)) {
      fs.rmSync(removedCopy, { recursive: true, force: true });
    }

    fs.mkdirSync(pluginDir, { recursive: true });

    const finalManifest: ExternalPluginManifest = {
      ...manifest,
      id,
      availability: 'installed',
      default_enabled: manifest.default_enabled ?? true,
      vertical: manifest.vertical ?? 'custom',
      requires: manifest.requires ?? [],
      actions: manifest.actions ?? [],
      ui_slots: manifest.ui_slots ?? [],
      icon: manifest.icon ?? 'puzzle',
      created_at: manifest.created_at ?? new Date().toISOString(),
    };

    const manifestPath = path.join(pluginDir, 'plugin.manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(finalManifest, null, 2), 'utf8');

    if (options?.files) {
      for (const [relPath, content] of Object.entries(options.files)) {
        const targetPath = resolveSafePath(pluginDir, relPath);
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, content, 'utf8');
      }
    }

    if (this.harness) {
      if (this.harness.hasManifest(id)) {
        this.harness.unregisterManifest(id);
      }
      this.harness.registerManifest(toNexCorePluginManifest(finalManifest));
    }

    return { installedPath: pluginDir, manifest: finalManifest };
  }

  public uninstallExternalPlugin(pluginId: string): { removedPath: string } {
    const id = sanitizePluginId(pluginId);
    const pluginDir = resolveSafePath(this.pluginsDir, id);
    if (!fs.existsSync(pluginDir)) {
      throw new Error(`PLUGIN_NOT_FOUND: '${id}'`);
    }

    const targetRemoved = resolveSafePath(this.removedDir, id);
    if (fs.existsSync(targetRemoved)) {
      fs.rmSync(targetRemoved, { recursive: true, force: true });
    }

    fs.renameSync(pluginDir, targetRemoved);

    if (this.harness) {
      this.harness.unregisterManifest(id);
    }

    return { removedPath: targetRemoved };
  }

  public restoreExternalPlugin(pluginId: string): {
    restoredPath: string;
    manifest: ExternalPluginManifest;
  } {
    const id = sanitizePluginId(pluginId);
    const removedDir = resolveSafePath(this.removedDir, id);
    if (!fs.existsSync(removedDir)) {
      throw new Error(`REMOVED_PLUGIN_NOT_FOUND: '${id}'`);
    }

    const targetInstalled = resolveSafePath(this.pluginsDir, id);
    if (fs.existsSync(targetInstalled)) {
      fs.rmSync(targetInstalled, { recursive: true, force: true });
    }

    fs.renameSync(removedDir, targetInstalled);

    const manifestPath = path.join(targetInstalled, 'plugin.manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`CORRUPTED_PLUGIN: missing plugin.manifest.json in '${targetInstalled}'`);
    }

    const raw = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw) as ExternalPluginManifest;

    if (this.harness) {
      if (this.harness.hasManifest(id)) {
        this.harness.unregisterManifest(id);
      }
      this.harness.registerManifest(toNexCorePluginManifest(manifest));
    }

    return { restoredPath: targetInstalled, manifest };
  }

  public listExternalPlugins(): ExternalPluginManifest[] {
    if (!fs.existsSync(this.pluginsDir)) {
      return [];
    }

    const entries = fs.readdirSync(this.pluginsDir, { withFileTypes: true });
    const list: ExternalPluginManifest[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) {
        continue;
      }
      const manifestFile = path.join(this.pluginsDir, entry.name, 'plugin.manifest.json');
      if (fs.existsSync(manifestFile)) {
        try {
          const raw = fs.readFileSync(manifestFile, 'utf8');
          const parsed = JSON.parse(raw) as ExternalPluginManifest;
          list.push(parsed);
        } catch {
          // Ignore invalid or corrupted plugin files cleanly
        }
      }
    }

    return list;
  }

  public listRemovedPlugins(): ExternalPluginManifest[] {
    if (!fs.existsSync(this.removedDir)) {
      return [];
    }

    const entries = fs.readdirSync(this.removedDir, { withFileTypes: true });
    const list: ExternalPluginManifest[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const manifestFile = path.join(this.removedDir, entry.name, 'plugin.manifest.json');
      if (fs.existsSync(manifestFile)) {
        try {
          const raw = fs.readFileSync(manifestFile, 'utf8');
          const parsed = JSON.parse(raw) as ExternalPluginManifest;
          list.push(parsed);
        } catch {
          // Ignore invalid or corrupted plugin files cleanly
        }
      }
    }

    return list;
  }

  public readPluginStore(pluginId: string, storeKey = 'store'): Record<string, unknown> {
    const id = sanitizePluginId(pluginId);
    const key = sanitizeStoreKey(storeKey);
    const pluginDir = resolveSafePath(this.pluginsDir, id);
    if (!fs.existsSync(pluginDir)) {
      throw new Error(`PLUGIN_NOT_FOUND: '${id}'`);
    }

    const filePath = resolveSafePath(pluginDir, `${key}.json`);
    if (!fs.existsSync(filePath)) {
      return {};
    }

    try {
      const content = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(content) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  public writePluginStore(
    pluginId: string,
    data: Record<string, unknown>,
    storeKey = 'store',
  ): void {
    const id = sanitizePluginId(pluginId);
    const key = sanitizeStoreKey(storeKey);
    const pluginDir = resolveSafePath(this.pluginsDir, id);
    if (!fs.existsSync(pluginDir)) {
      throw new Error(`PLUGIN_NOT_FOUND: '${id}'`);
    }

    const filePath = resolveSafePath(pluginDir, `${key}.json`);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  }

  public loadAllInstalledToHarness(): void {
    if (!this.harness) {
      return;
    }
    const external = this.listExternalPlugins();
    for (const ext of external) {
      if (this.harness.hasManifest(ext.id)) {
        this.harness.unregisterManifest(ext.id);
      }
      this.harness.registerManifest(toNexCorePluginManifest(ext));
    }
  }

  public listCatalogWithStatus(
    db?: DatabaseSync,
    branchId?: string,
  ): CatalogPluginItem[] {
    const builtins = this.harness
      ? this.harness.getAllManifests()
      : BUILTIN_NEXCORE_PLUGINS;

    const external = this.listExternalPlugins();
    const removed = this.listRemovedPlugins();

    const storedSettings = new Map<string, { is_enabled: boolean; updated_at: string }>();
    if (db && branchId) {
      const rows = db
        .prepare(
          `SELECT key, value_json, updated_at
           FROM settings
           WHERE branch_id = ? AND key LIKE 'plugin_state:%'`,
        )
        .all(branchId) as unknown as Array<{
        key: string;
        value_json: string;
        updated_at: string;
      }>;

      for (const row of rows) {
        const id = row.key.slice('plugin_state:'.length);
        try {
          const parsed = JSON.parse(row.value_json) as StoredPluginState;
          storedSettings.set(id, {
            is_enabled: parsed.is_enabled,
            updated_at: row.updated_at,
          });
        } catch {
          // ignore corrupted setting row
        }
      }
    }

    const items: CatalogPluginItem[] = [];
    const seenIds = new Set<string>();
    const builtinIds = new Set(BUILTIN_NEXCORE_PLUGINS.map((b) => b.id));

    // 1. Registered / Built-in plugins in harness
    for (const b of builtins) {
      seenIds.add(b.id);
      const isComingSoon = b.availability === 'coming_soon';
      const isExternal = !builtinIds.has(b.id);
      const setting = storedSettings.get(b.id);
      const isEnabled = isComingSoon
        ? false
        : setting
          ? setting.is_enabled
          : b.default_enabled;

      items.push({
        id: b.id,
        brand_name: b.brand_name,
        title_ar: b.title_ar,
        description_ar: b.description_ar,
        version: b.version,
        vertical: b.vertical,
        icon: b.icon,
        availability: b.availability ?? (isExternal ? 'installed' : 'builtin'),
        is_installed: !isComingSoon,
        is_enabled: isEnabled,
        is_external: isExternal,
        is_removed: false,
        requires: b.requires,
        ui_slots: b.ui_slots,
        ui_schema: b.ui_schema,
        client_entry: b.client_entry,
        updated_at: setting ? setting.updated_at : null,
      });
    }

    // 2. Installed External Plugins
    for (const ext of external) {
      if (seenIds.has(ext.id)) {
        continue;
      }
      seenIds.add(ext.id);
      const setting = storedSettings.get(ext.id);
      const isEnabled = setting ? setting.is_enabled : ext.default_enabled ?? true;

      items.push({
        id: ext.id,
        brand_name: ext.brand_name,
        title_ar: ext.title_ar,
        description_ar: ext.description_ar,
        version: ext.version,
        vertical: ext.vertical,
        icon: ext.icon,
        availability: 'installed',
        is_installed: true,
        is_enabled: isEnabled,
        is_external: true,
        is_removed: false,
        requires: ext.requires ?? [],
        ui_slots: ext.ui_slots ?? [],
        ui_schema: ext.ui_schema,
        client_entry: ext.client_entry,
        updated_at: setting ? setting.updated_at : null,
      });
    }

    // 3. Removed Plugins (available for Restore / Undo)
    for (const rem of removed) {
      if (seenIds.has(rem.id)) {
        continue;
      }
      seenIds.add(rem.id);

      items.push({
        id: rem.id,
        brand_name: rem.brand_name,
        title_ar: rem.title_ar,
        description_ar: rem.description_ar,
        version: rem.version,
        vertical: rem.vertical,
        icon: rem.icon,
        availability: 'installed',
        is_installed: false,
        is_enabled: false,
        is_external: true,
        is_removed: true,
        requires: rem.requires ?? [],
        ui_slots: rem.ui_slots ?? [],
        ui_schema: rem.ui_schema,
        client_entry: rem.client_entry,
        updated_at: null,
      });
    }

    return items;
  }
}
