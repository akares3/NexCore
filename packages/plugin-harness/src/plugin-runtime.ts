/**
 * Pure TypeScript "Everything-is-a-Plugin" runtime adapted cleanly from the Cordis / deepseek-harness (MIT)
 * reversible plugin context pattern:
 * - Topological `inject` dependency verification on load & reverse-dependency protection on unload
 * - Reversible `ctx.effect(disposer)` LIFO teardown
 * - Scoped `ctx.provide(key, service)` / `ctx.get(key)` service registry
 * - Typed hooks (`emit`, `waterfall`, `bail`)
 * - Pluggable `CapabilitySeam` registry (`defineSeam`, `registerProvider`, `resolveProvider`)
 */

export type Disposer = () => void;

export interface CapabilitySeamDescriptor {
  name: string;
  description: string;
  providers: string[];
}

interface RegisteredSeamProvider {
  providerId: string;
  priority: number;
  pluginId: string | null;
  implementation: unknown;
}

interface SeamDefinitionEntry {
  name: string;
  description: string;
  providers: RegisteredSeamProvider[];
}

export const DEFAULT_CAPABILITY_SEAMS: ReadonlyArray<{ name: string; description: string }> = [
  {
    name: 'printTransport',
    description: 'Thermal receipt and kitchen ticket print transport capability seam',
  },
  {
    name: 'cloudSyncTransport',
    description: 'Offline-first cloud outbox sync transport capability seam',
  },
  {
    name: 'nexpilotProvider',
    description: 'NexPilot AI assistant inference provider capability seam',
  },
  {
    name: 'sessionStore',
    description: 'Authenticated web-shell session persistence capability seam',
  },
  {
    name: 'pluginEntitlement',
    description: 'Developer entitlement and PIN verification capability seam for plugin management',
  },
];

export interface PluginContext {
  readonly pluginId: string;
  provide: <T>(key: string, service: T) => void;
  get: <T>(key: string) => T;
  tryGet: <T>(key: string) => T | undefined;
  has: (key: string) => boolean;
  effect: (disposer: Disposer) => Disposer;
  on: <Args extends unknown[], R = unknown>(
    event: string,
    listener: (...args: Args) => R,
  ) => Disposer;
  emit: (event: string, ...args: unknown[]) => void;
  waterfall: <T>(event: string, initialValue: T, ...args: unknown[]) => T;
  bail: <R = unknown>(event: string, ...args: unknown[]) => R | undefined;
  registerProvider: <T>(
    seamName: string,
    providerId: string,
    implementation: T,
    options?: { priority?: number },
  ) => Disposer;
  resolveProvider: <T>(seamName: string) => T;
}

export interface RuntimePluginDefinition {
  id: string;
  inject?: readonly string[];
  setup: (ctx: PluginContext) => void | Disposer;
}

interface LoadedPluginEntry {
  definition: RuntimePluginDefinition;
  dependencies: string[];
  providedServices: Set<string>;
  disposers: Disposer[];
}

interface StoredHookEntry {
  id: symbol;
  fn: (args: unknown[]) => unknown;
}

function runDisposersLifo(disposers: Disposer[]): void {
  for (let i = disposers.length - 1; i >= 0; i -= 1) {
    const fn = disposers[i];
    if (fn) {
      fn();
    }
  }
}

export class NexCorePluginRuntime {
  private readonly services = new Map<string, { value: unknown; ownerPluginId: string | null }>();
  private readonly plugins = new Map<string, LoadedPluginEntry>();
  private readonly hooks = new Map<string, StoredHookEntry[]>();
  private readonly seams = new Map<string, SeamDefinitionEntry>();

  public constructor(includeDefaultSeams = true) {
    if (includeDefaultSeams) {
      for (const seam of DEFAULT_CAPABILITY_SEAMS) {
        this.defineSeam(seam.name, seam.description);
      }
    }
  }

  public provide<T>(key: string, service: T): void {
    const existing = this.services.get(key);
    if (existing && existing.ownerPluginId !== null) {
      throw new Error(
        `SERVICE_ALREADY_PROVIDED: service '${key}' is already owned by plugin '${existing.ownerPluginId}'`,
      );
    }
    this.services.set(key, { value: service, ownerPluginId: null });
  }

  public get<T>(key: string): T {
    const entry = this.services.get(key);
    if (!entry) {
      throw new Error(`SERVICE_NOT_PROVIDED: '${key}'`);
    }
    return entry.value as T;
  }

  public tryGet<T>(key: string): T | undefined {
    const entry = this.services.get(key);
    return entry ? (entry.value as T) : undefined;
  }

  public has(key: string): boolean {
    return this.services.has(key);
  }

  public isLoaded(pluginId: string): boolean {
    return this.plugins.has(pluginId);
  }

  public listLoadedPlugins(): string[] {
    return Array.from(this.plugins.keys());
  }

  public use(plugin: RuntimePluginDefinition): this {
    if (!plugin.id || plugin.id.trim() === '') {
      throw new Error('PLUGIN_INVALID_ID: plugin.id must be non-empty');
    }
    if (this.plugins.has(plugin.id)) {
      throw new Error(`PLUGIN_ALREADY_LOADED: '${plugin.id}'`);
    }

    const dependencies = [...(plugin.inject ?? [])];
    for (const dep of dependencies) {
      if (!this.services.has(dep) && !this.plugins.has(dep)) {
        throw new Error(
          `PLUGIN_MISSING_DEPENDENCY: plugin '${plugin.id}' requires '${dep}' to be loaded or provided first`,
        );
      }
    }

    const disposers: Disposer[] = [];
    const providedServices = new Set<string>();

    const registerEffect = (disposer: Disposer): Disposer => {
      let active = true;
      const wrapped: Disposer = () => {
        if (!active) return;
        active = false;
        disposer();
      };
      disposers.push(wrapped);
      return wrapped;
    };

    const ctx: PluginContext = {
      pluginId: plugin.id,
      provide: <T>(key: string, service: T): void => {
        const existing = this.services.get(key);
        if (existing) {
          throw new Error(
            `SERVICE_ALREADY_PROVIDED: service '${key}' is already registered${
              existing.ownerPluginId ? ` by '${existing.ownerPluginId}'` : ''
            }`,
          );
        }
        this.services.set(key, { value: service, ownerPluginId: plugin.id });
        providedServices.add(key);
        registerEffect(() => {
          const current = this.services.get(key);
          if (current && current.ownerPluginId === plugin.id) {
            this.services.delete(key);
          }
          providedServices.delete(key);
        });
      },
      get: <T>(key: string): T => this.get<T>(key),
      tryGet: <T>(key: string): T | undefined => this.tryGet<T>(key),
      has: (key: string): boolean => this.has(key),
      effect: registerEffect,
      on: <Args extends unknown[], R = unknown>(
        event: string,
        listener: (...args: Args) => R,
      ): Disposer => {
        const unsub = this.on(event, listener);
        return registerEffect(unsub);
      },
      emit: (event: string, ...args: unknown[]): void => {
        this.emit(event, ...args);
      },
      waterfall: <T>(event: string, initialValue: T, ...args: unknown[]): T =>
        this.waterfall(event, initialValue, ...args),
      bail: <R = unknown>(event: string, ...args: unknown[]): R | undefined =>
        this.bail<R>(event, ...args),
      registerProvider: <T>(
        seamName: string,
        providerId: string,
        implementation: T,
        options?: { priority?: number },
      ): Disposer => {
        const unreg = this.registerProvider(seamName, providerId, implementation, {
          priority: options?.priority,
          pluginId: plugin.id,
        });
        return registerEffect(unreg);
      },
      resolveProvider: <T>(seamName: string): T => this.resolveProvider<T>(seamName),
    };

    try {
      const maybeDisposer = plugin.setup(ctx);
      if (typeof maybeDisposer === 'function') {
        registerEffect(maybeDisposer);
      }
    } catch (err) {
      runDisposersLifo(disposers);
      throw err;
    }

    this.plugins.set(plugin.id, {
      definition: plugin,
      dependencies,
      providedServices,
      disposers,
    });

    return this;
  }

  public unload(pluginId: string): void {
    const entry = this.plugins.get(pluginId);
    if (!entry) {
      throw new Error(`PLUGIN_NOT_LOADED: '${pluginId}'`);
    }

    const dependents: string[] = [];
    for (const [otherId, otherEntry] of this.plugins.entries()) {
      if (otherId === pluginId) continue;
      const dependsOnPlugin = otherEntry.dependencies.includes(pluginId);
      const dependsOnProvidedService = otherEntry.dependencies.some((dep) =>
        entry.providedServices.has(dep),
      );
      if (dependsOnPlugin || dependsOnProvidedService) {
        dependents.push(otherId);
      }
    }

    if (dependents.length > 0) {
      throw new Error(
        `PLUGIN_HAS_ACTIVE_DEPENDENTS: cannot unload '${pluginId}' while active dependent(s) rely on it: ${dependents.join(', ')}`,
      );
    }

    this.plugins.delete(pluginId);
    runDisposersLifo(entry.disposers);
  }

  public on<Args extends unknown[], R = unknown>(
    event: string,
    listener: (...args: Args) => R,
  ): Disposer {
    const id = Symbol(event);
    const list = this.hooks.get(event) ?? [];
    list.push({
      id,
      fn: (args: unknown[]) => listener(...(args as Args)),
    });
    this.hooks.set(event, list);

    return () => {
      const current = this.hooks.get(event);
      if (!current) return;
      const next = current.filter((item) => item.id !== id);
      if (next.length === 0) {
        this.hooks.delete(event);
      } else {
        this.hooks.set(event, next);
      }
    };
  }

  public emit(event: string, ...args: unknown[]): void {
    const list = this.hooks.get(event);
    if (!list) return;
    for (const handler of [...list]) {
      handler.fn(args);
    }
  }

  public waterfall<T>(event: string, initialValue: T, ...args: unknown[]): T {
    const list = this.hooks.get(event);
    if (!list) return initialValue;
    let currentValue = initialValue;
    for (const handler of [...list]) {
      currentValue = handler.fn([currentValue, ...args]) as T;
    }
    return currentValue;
  }

  public bail<R = unknown>(event: string, ...args: unknown[]): R | undefined {
    const list = this.hooks.get(event);
    if (!list) return undefined;
    for (const handler of [...list]) {
      const result = handler.fn(args);
      if (result !== undefined) {
        return result as R;
      }
    }
    return undefined;
  }

  public defineSeam(name: string, description: string): void {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('CAPABILITY_SEAM_INVALID_NAME: seam name must be non-empty');
    }
    if (!this.seams.has(trimmed)) {
      this.seams.set(trimmed, {
        name: trimmed,
        description,
        providers: [],
      });
    }
  }

  public registerProvider<T>(
    seamName: string,
    providerId: string,
    implementation: T,
    options?: { priority?: number; pluginId?: string },
  ): Disposer {
    const seam = this.seams.get(seamName);
    if (!seam) {
      throw new Error(`CAPABILITY_SEAM_NOT_DEFINED: '${seamName}'`);
    }
    if (!providerId.trim()) {
      throw new Error('CAPABILITY_SEAM_INVALID_PROVIDER_ID: providerId must be non-empty');
    }

    const priority = options?.priority ?? 0;
    const pluginId = options?.pluginId ?? null;
    seam.providers = seam.providers.filter((p) => p.providerId !== providerId);
    seam.providers.push({
      providerId,
      priority,
      pluginId,
      implementation,
    });
    seam.providers.sort((a, b) => b.priority - a.priority);

    return () => {
      const target = this.seams.get(seamName);
      if (!target) return;
      target.providers = target.providers.filter((p) => p.providerId !== providerId);
    };
  }

  public resolveProvider<T>(seamName: string): T {
    const seam = this.seams.get(seamName);
    if (!seam) {
      throw new Error(`CAPABILITY_SEAM_NOT_DEFINED: '${seamName}'`);
    }
    const chosen = seam.providers[0];
    if (!chosen) {
      throw new Error(`CAPABILITY_SEAM_NO_PROVIDER: no provider registered for '${seamName}'`);
    }
    return chosen.implementation as T;
  }

  public tryResolveProvider<T>(seamName: string): T | undefined {
    const seam = this.seams.get(seamName);
    const chosen = seam?.providers[0];
    return chosen ? (chosen.implementation as T) : undefined;
  }

  public listSeams(): CapabilitySeamDescriptor[] {
    return Array.from(this.seams.values()).map((seam) => ({
      name: seam.name,
      description: seam.description,
      providers: seam.providers.map((p) => p.providerId),
    }));
  }
}
