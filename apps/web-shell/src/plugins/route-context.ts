import type http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import {
  ThermalPrintWorker,
  createPrintTransportForConfig,
  executeRegisteredAction,
  resolveBranchIdFromPayload,
  resolveHardwarePrintConfig,
  type PrintHardwareConfig,
  type PrintTransport,
  type ThermalPrintRunResult,
} from '@nexcore/core';
import type {
  AgentAutoConnector,
  LocalAgentScanner,
  NexPilotChatOrchestrator,
  NexPilotPluginCreator,
  NexPilotProviderRegistry,
  NexPilotReportCreator,
} from '@nexcore/nexpilot';
import type {
  NexCorePluginHarness,
  NexCorePluginManager,
  NexCorePluginRuntime,
  OfflineEd25519LicenseProvider,
  PluginEntitlementProvider,
} from '@nexcore/plugin-harness';
import type {
  CloudSyncEngine,
  CloudSyncTransport,
  SupabaseResolvedConfig,
} from '@nexcore/sync-engine';
import type { InMemorySessionStore } from '../session-store.js';

export interface WebShellSessionInfo {
  userId: string;
  roleCode: string;
  branchId: string | null;
}

export interface PrintTransportProvider {
  readonly transportId: string;
  getBranchPrintConfig(db: DatabaseSync, branchId: string): unknown;
  getHardwareConfig(db: DatabaseSync, branchId: string): PrintHardwareConfig;
  createTransport(config: PrintHardwareConfig): PrintTransport;
  dispatchQueuedJobs(db: DatabaseSync, branchId: string): Promise<ThermalPrintRunResult>;
}

export function resolvePrintConfig(db: DatabaseSync, branchId: string): Record<string, unknown> {
  const templateData = executeRegisteredAction(
    'core.printTemplate.list',
    { branch_id: branchId },
    { db, actorType: 'system' },
  ).data as Record<string, unknown>;
  const hardwareConfig = executeRegisteredAction(
    'core.printer.getHardwareConfig',
    { branch_id: branchId },
    { db, actorType: 'system' },
  ).data as PrintHardwareConfig;
  return {
    ...templateData,
    hardware: hardwareConfig,
  };
}

export class LocalPrintTransportProvider implements PrintTransportProvider {
  public readonly transportId = 'local_thermal_print_transport';

  public getBranchPrintConfig(db: DatabaseSync, branchId: string): Record<string, unknown> {
    return resolvePrintConfig(db, branchId);
  }

  public getHardwareConfig(db: DatabaseSync, branchId: string): PrintHardwareConfig {
    return resolveHardwarePrintConfig(db, branchId);
  }

  public createTransport(config: PrintHardwareConfig): PrintTransport {
    return createPrintTransportForConfig(config);
  }

  public async dispatchQueuedJobs(
    db: DatabaseSync,
    branchId: string,
  ): Promise<ThermalPrintRunResult> {
    const config = this.getHardwareConfig(db, branchId);
    const transport = this.createTransport(config);
    const worker = new ThermalPrintWorker({
      db,
      transport,
      maxAttempts: 1,
      paperWidth: config.paper_width,
      openCashDrawer: config.open_cash_drawer,
    });
    return worker.tick();
  }
}

export interface BootstrapEnrichContext {
  db: DatabaseSync;
  branchId: string;
  session?: WebShellSessionInfo | { roleCode: string; branchId: string | null; userId?: string };
  harness: NexCorePluginHarness;
  runtime: NexCorePluginRuntime;
  payload: Record<string, unknown>;
}

export interface HttpPreauthContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  pathname: string;
  db: DatabaseSync;
  defaultBranchId: string;
  harness: NexCorePluginHarness;
  ownerPwaDir: string;
  sendJson: (res: http.ServerResponse, statusCode: number, body: unknown) => void;
  sendStaticFile: (res: http.ServerResponse, filePath: string) => void;
}

export interface OrderCompletedHookEvent {
  db: DatabaseSync;
  branchId: string;
  orderId: string;
  customerId: string | null;
  totalPiasters: number;
  actorId: string;
}

export interface OrderFiredHookEvent {
  db: DatabaseSync;
  branchId: string;
  orderId: string;
  actorId: string;
}

export interface WebShellHookLogEntry {
  event: string;
  pluginId: string;
  branchId: string;
  entityId: string;
  timestamp: string;
}

export interface WebShellPluginRouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  pathname: string;
  reqUrl: URL;
  db: DatabaseSync;
  session: WebShellSessionInfo;
  defaultBranchId: string;
  defaultDeviceId: string;
  harness: NexCorePluginHarness;
  pluginManager: NexCorePluginManager;
  runtime: NexCorePluginRuntime;
  licenseProvider?: OfflineEd25519LicenseProvider;
  agentScanner: LocalAgentScanner;
  autoConnector: AgentAutoConnector;
  pluginCreator: NexPilotPluginCreator;
  reportCreator: NexPilotReportCreator;
  reportsDir: string;
  enforceDeveloperPin: boolean;
  allowLegacyTestBypass: boolean;
  getSyncEngine: () => CloudSyncEngine;
  getSupabaseConfig: () => SupabaseResolvedConfig;
  getLastSyncError: () => string | null;
  setLastSyncError: (err: string | null) => void;
  getChatOrchestrator: () => NexPilotChatOrchestrator;
  readJsonBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: http.ServerResponse, statusCode: number, body: unknown) => void;
  requireRole: (roleCode: string, allowedRoles: readonly string[]) => void;
  assertBranchAccess: (
    session: WebShellSessionInfo,
    targetBranchId: string | null | undefined,
  ) => void;
  resolveEffectiveBranchId: (db: DatabaseSync, requestedBranchId: string) => string;
  resolveBranchDeviceId: (db: DatabaseSync, branchId: string, fallbackDeviceId: string) => string;
  sanitizeFilenameSegment: (raw: string) => string;
}

export interface PluginRouteRegistration {
  pluginId: string;
  matches: (method: string, pathname: string) => boolean;
  resolveBranchId?: (ctx: WebShellPluginRouteContext) => Promise<string> | string;
  handle: (ctx: WebShellPluginRouteContext) => Promise<void> | void;
}

export class PluginDisabledHttpError extends Error {
  public readonly statusCode = 403;
  public readonly code = 'PLUGIN_DISABLED';
  public readonly pluginId: string;
  public readonly branchId: string;

  public constructor(pluginId: string, branchId: string) {
    super(`PLUGIN_DISABLED: plugin '${pluginId}' is disabled for branch '${branchId}'`);
    this.name = 'PluginDisabledHttpError';
    this.pluginId = pluginId;
    this.branchId = branchId;
  }
}

export class PluginLicenseHttpError extends Error {
  public readonly statusCode = 403;
  public readonly code: string;
  public readonly pluginId: string;

  public constructor(code: string, pluginId: string, message: string) {
    super(message);
    this.name = 'PluginLicenseHttpError';
    this.code = code;
    this.pluginId = pluginId;
  }
}

export class PluginRouteRegistry {
  private readonly registrations: PluginRouteRegistration[] = [];

  public register(registration: PluginRouteRegistration): () => void {
    this.registrations.push(registration);
    return () => {
      const idx = this.registrations.indexOf(registration);
      if (idx !== -1) {
        this.registrations.splice(idx, 1);
      }
    };
  }

  public listRegisteredPluginIds(): string[] {
    return Array.from(new Set(this.registrations.map((r) => r.pluginId)));
  }

  private async inferTargetBranchId(ctx: WebShellPluginRouteContext): Promise<string> {
    const queryBranch = ctx.reqUrl.searchParams.get('branch_id')?.trim();
    if (queryBranch) {
      return ctx.resolveEffectiveBranchId(ctx.db, queryBranch);
    }

    if (ctx.method === 'POST' || ctx.method === 'PUT' || ctx.method === 'PATCH') {
      const body = await ctx.readJsonBody(ctx.req);
      const resolvedBranch = resolveBranchIdFromPayload(ctx.db, body);
      if (resolvedBranch) {
        return ctx.resolveEffectiveBranchId(ctx.db, resolvedBranch);
      }
    }

    return ctx.resolveEffectiveBranchId(
      ctx.db,
      ctx.session.branchId ?? ctx.defaultBranchId,
    );
  }

  public async dispatch(ctx: WebShellPluginRouteContext): Promise<boolean> {
    for (const reg of this.registrations) {
      if (!reg.matches(ctx.method, ctx.pathname)) {
        continue;
      }
      const targetBranchId = reg.resolveBranchId
        ? await reg.resolveBranchId(ctx)
        : await this.inferTargetBranchId(ctx);

      ctx.assertBranchAccess(ctx.session, targetBranchId);

      if (!ctx.harness.isPluginEnabled(ctx.db, targetBranchId, reg.pluginId)) {
        throw new PluginDisabledHttpError(reg.pluginId, targetBranchId);
      }

      if (ctx.licenseProvider) {
        const manifest = ctx.harness.getManifest(reg.pluginId);
        const licenseCheck = ctx.licenseProvider.checkPluginEntitlement(reg.pluginId, manifest);
        if (!licenseCheck.allowed) {
          throw new PluginLicenseHttpError(
            licenseCheck.errorCode ?? 'LICENSE_EXPIRED',
            reg.pluginId,
            licenseCheck.reason ??
              `LICENSE_EXPIRED: commercial plugin '${reg.pluginId}' is locked`,
          );
        }
      }

      await reg.handle(ctx);
      return true;
    }
    return false;
  }
}

export interface WebShellRuntimeSeamProviders {
  sessionStore: InMemorySessionStore;
  pluginEntitlement: PluginEntitlementProvider;
  cloudSyncTransport: CloudSyncTransport;
  printTransport: PrintTransportProvider;
  nexpilotProvider: NexPilotProviderRegistry;
  licenseProvider?: OfflineEd25519LicenseProvider;
  chatOrchestrator?: NexPilotChatOrchestrator;
}
