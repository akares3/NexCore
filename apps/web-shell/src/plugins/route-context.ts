import type http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { executeRegisteredAction } from '@nexcore/core';
import type {
  AgentAutoConnector,
  LocalAgentScanner,
  NexPilotPluginCreator,
  NexPilotProviderRegistry,
  NexPilotReportCreator,
} from '@nexcore/nexpilot';
import type {
  NexCorePluginHarness,
  NexCorePluginManager,
  NexCorePluginRuntime,
  PluginEntitlementProvider,
} from '@nexcore/plugin-harness';
import type { CloudSyncEngine, InMemoryCloudSyncTransport } from '@nexcore/sync-engine';
import type { InMemorySessionStore } from '../session-store.js';

export interface WebShellSessionInfo {
  userId: string;
  roleCode: string;
  branchId: string | null;
}

export interface PrintTransportProvider {
  readonly transportId: string;
  getBranchPrintConfig(db: DatabaseSync, branchId: string): unknown;
}

export class LocalPrintTransportProvider implements PrintTransportProvider {
  public readonly transportId = 'local_html_thermal_config';

  public getBranchPrintConfig(db: DatabaseSync, branchId: string): unknown {
    return executeRegisteredAction(
      'core.printTemplate.list',
      { branch_id: branchId },
      { db, actorType: 'system' },
    ).data;
  }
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
  agentScanner: LocalAgentScanner;
  autoConnector: AgentAutoConnector;
  pluginCreator: NexPilotPluginCreator;
  reportCreator: NexPilotReportCreator;
  reportsDir: string;
  enforceDeveloperPin: boolean;
  allowLegacyTestBypass: boolean;
  getSyncEngine: () => CloudSyncEngine;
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
      const readStr = (key: string): string | null => {
        const val = body[key];
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
      };

      const bodyBranch = readStr('branch_id');
      if (bodyBranch) {
        return ctx.resolveEffectiveBranchId(ctx.db, bodyBranch);
      }

      const warehouseId =
        readStr('warehouse_id') ??
        readStr('opening_warehouse_id') ??
        readStr('from_warehouse_id');
      if (warehouseId) {
        const wh = ctx.db.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(warehouseId) as
          | { branch_id: string }
          | undefined;
        if (wh?.branch_id) return wh.branch_id;
      }

      const purchaseId = readStr('purchase_invoice_id');
      if (purchaseId) {
        const inv = ctx.db
          .prepare('SELECT branch_id FROM purchase_invoices WHERE id = ?')
          .get(purchaseId) as { branch_id: string } | undefined;
        if (inv?.branch_id) return inv.branch_id;
      }

      const proposalId = readStr('proposal_id');
      if (proposalId) {
        const prop = ctx.db
          .prepare('SELECT branch_id FROM settings WHERE key = ?')
          .get(`nexpilot_proposal:${proposalId}`) as { branch_id: string } | undefined;
        if (prop?.branch_id) return prop.branch_id;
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

      await reg.handle(ctx);
      return true;
    }
    return false;
  }
}

export interface WebShellRuntimeSeamProviders {
  sessionStore: InMemorySessionStore;
  pluginEntitlement: PluginEntitlementProvider;
  cloudSyncTransport: InMemoryCloudSyncTransport;
  printTransport: PrintTransportProvider;
  nexpilotProvider: NexPilotProviderRegistry;
}
