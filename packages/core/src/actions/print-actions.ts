import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { resolveEffectiveBranchId } from '../branch-resolver.js';
import { defineAction } from '../define-action.js';
import {
  buildTestPrintPayload,
  formatEscPosDocument,
  type EscPosArabicCodepage,
  type EscPosPaperWidth,
  type PrinterEndpointProfile,
  type PrintHardwareConfig,
  type PrintTransportMode,
} from '../printing/escpos-formatter.js';
import {
  ThermalPrintWorker,
  type ThermalPrintRunResult,
} from '../printing/print-worker.js';
import {
  assertValidWindowsPrinterName,
  createPrintTransportForConfig,
  InMemoryPrintTransport,
  resolveHardwarePrintConfig,
  resolveProfileForPrintJob,
  saveHardwarePrintConfig,
  type PrintJobRow,
  type PrintTransport,
} from '../printing/transports.js';

function asRecord(raw: unknown, actionName: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${actionName} input must be an object`);
  }
  return raw as Record<string, unknown>;
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new Error(`${field} must be a string`);
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalInt(obj: Record<string, unknown>, field: string): number | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) {
    return undefined;
  }
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(parsed)) {
    throw new Error(`${field} must be an integer`);
  }
  return parsed;
}

function optionalBoolean(obj: Record<string, unknown>, field: string): boolean | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (raw === true || raw === 'true' || raw === 1 || raw === '1') {
    return true;
  }
  if (raw === false || raw === 'false' || raw === 0 || raw === '0') {
    return false;
  }
  throw new Error(`${field} must be a boolean`);
}

function parseTransportMode(raw: string | undefined): PrintTransportMode | undefined {
  if (raw === undefined) return undefined;
  if (raw === 'tcp_9100' || raw === 'windows_spooler' || raw === 'browser_preview') {
    return raw;
  }
  throw new Error(`INVALID_TRANSPORT_MODE: '${raw}'`);
}

function parsePaperWidth(raw: string | undefined): EscPosPaperWidth | undefined {
  if (raw === undefined) return undefined;
  if (raw === '80mm' || raw === '58mm') {
    return raw;
  }
  throw new Error(`INVALID_PAPER_WIDTH: '${raw}'`);
}

function parseArabicCodepage(raw: string | undefined): EscPosArabicCodepage | undefined {
  if (raw === undefined) return undefined;
  if (raw === 'cp1256' || raw === 'cp864' || raw === 'utf8') {
    return raw;
  }
  throw new Error(`INVALID_ARABIC_CODEPAGE: '${raw}'`);
}

function parseProfileInput(raw: unknown): PrinterEndpointProfile | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('printer profile must be an object');
  }
  const obj = raw as Record<string, unknown>;
  const enabled = optionalBoolean(obj, 'enabled') ?? true;
  const transportMode = parseTransportMode(optionalString(obj, 'transport_mode')) ?? 'browser_preview';
  const paperWidth = parsePaperWidth(optionalString(obj, 'paper_width')) ?? '80mm';
  const tcpHost = optionalString(obj, 'tcp_host') ?? '127.0.0.1';
  const tcpPort = optionalInt(obj, 'tcp_port') ?? 9100;
  const winName = optionalString(obj, 'windows_printer_name') ?? 'POS-80';
  const codepage = parseArabicCodepage(optionalString(obj, 'arabic_codepage'));
  return {
    enabled,
    transport_mode: transportMode,
    paper_width: paperWidth,
    tcp_host: tcpHost,
    tcp_port: tcpPort,
    windows_printer_name: winName,
    ...(codepage ? { arabic_codepage: codepage } : {}),
  };
}

function resolvePrinterActorScope(ctx: {
  db: DatabaseSync;
  actorType: 'user' | 'ai_agent' | 'system';
  actorId: string | null;
  subjectUserId?: string | null;
}): { isOwnerOrSystem: boolean; lockedBranchId: string | null } {
  if (ctx.actorType === 'system') {
    return { isOwnerOrSystem: true, lockedBranchId: null };
  }
  if (ctx.actorType === 'ai_agent') {
    if (ctx.subjectUserId) {
      const subj = ctx.db
        .prepare(
          `SELECT u.branch_id, r.code AS role_code
           FROM users u
           JOIN roles r ON r.id = u.role_id
           WHERE u.id = ?`,
        )
        .get(ctx.subjectUserId) as { branch_id: string | null; role_code: string } | undefined;
      if (subj) {
        return {
          isOwnerOrSystem: subj.role_code === 'owner',
          lockedBranchId: subj.branch_id,
        };
      }
    }
    if (ctx.actorId) {
      if (ctx.actorId === 'mcp_token:static' || ctx.actorId === 'mcp_token:local_stdio') {
        return { isOwnerOrSystem: true, lockedBranchId: null };
      }
      const hasTokenPrefix = ctx.actorId.startsWith('mcp_token:');
      const rawTokenId = hasTokenPrefix
        ? ctx.actorId.slice('mcp_token:'.length)
        : ctx.actorId;
      const tokenRow = ctx.db
        .prepare('SELECT id, branch_id FROM mcp_tokens WHERE id = ?')
        .get(rawTokenId) as { id: string; branch_id: string } | undefined;
      if (tokenRow) {
        const metaRow = ctx.db
          .prepare('SELECT value_json FROM settings WHERE key = ? AND branch_id = ?')
          .get(`mcp_token_meta:${tokenRow.id}`, tokenRow.branch_id) as
          | { value_json: string }
          | undefined;
        let allBranches = false;
        if (metaRow) {
          try {
            const parsed = JSON.parse(metaRow.value_json) as { all_branches?: boolean };
            allBranches = parsed.all_branches === true;
          } catch {
            allBranches = false;
          }
        }
        return { isOwnerOrSystem: allBranches, lockedBranchId: tokenRow.branch_id };
      }
      if (hasTokenPrefix) {
        return { isOwnerOrSystem: false, lockedBranchId: null };
      }
    }
    return { isOwnerOrSystem: true, lockedBranchId: null };
  }
  if (ctx.actorId) {
    const row = ctx.db
      .prepare(
        `SELECT u.branch_id, r.code AS role_code
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ?`,
      )
      .get(ctx.actorId) as { branch_id: string | null; role_code: string } | undefined;
    if (row) {
      if (row.role_code === 'owner') {
        return { isOwnerOrSystem: true, lockedBranchId: row.branch_id };
      }
      return {
        isOwnerOrSystem: false,
        lockedBranchId: row.branch_id,
      };
    }
  }
  return { isOwnerOrSystem: false, lockedBranchId: null };
}

function assertPrinterBranchAccess(
  scope: { isOwnerOrSystem: boolean; lockedBranchId: string | null },
  targetBranchId: string | null | undefined,
  label: string,
): void {
  if (scope.isOwnerOrSystem || !targetBranchId) {
    return;
  }
  if (!scope.lockedBranchId || targetBranchId !== scope.lockedBranchId) {
    throw new Error(
      `CROSS_BRANCH_DENIED: ${label} branch '${targetBranchId}' is outside actor branch '${scope.lockedBranchId ?? 'unassigned'}'`,
    );
  }
}

function resolveBranchForPrintJob(db: DatabaseSync, jobId: string): string | null {
  const row = db
    .prepare(
      `SELECT COALESCE(o.branch_id, o2.branch_id) AS branch_id
       FROM print_jobs pj
       LEFT JOIN orders o ON o.id = pj.order_id
       LEFT JOIN kds_tickets kt ON kt.id = pj.ticket_id
       LEFT JOIN orders o2 ON o2.id = kt.order_id
       WHERE pj.id = ?`,
    )
    .get(jobId) as { branch_id: string | null } | undefined;
  return row?.branch_id ?? null;
}

export interface PrinterGetHardwareConfigInput {
  branch_id?: string;
}

export const corePrinterGetHardwareConfigAction = defineAction<
  PrinterGetHardwareConfigInput,
  PrintHardwareConfig
>({
  name: 'core.printer.getHardwareConfig',
  module: 'core',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['core.branch.manage'],
  description: 'Reads branch thermal printer hardware configuration (transport mode, paper width, TCP/USB target).',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'settings',
  validate: (raw) => {
    const obj =
      raw === undefined || raw === null ? {} : asRecord(raw, 'core.printer.getHardwareConfig');
    return {
      branch_id: optionalString(obj, 'branch_id'),
    };
  },
  getEntityId: (input) => input.branch_id ?? 'GLOBAL',
  handler: (ctx, input) => {
    const scope = resolvePrinterActorScope(ctx);
    if (input.branch_id) {
      assertPrinterBranchAccess(scope, input.branch_id, 'printer hardware');
    }
    const requested = input.branch_id ?? scope.lockedBranchId ?? '';
    const branchId = resolveEffectiveBranchId(ctx.db, requested);
    assertPrinterBranchAccess(scope, branchId, 'printer hardware');
    return resolveHardwarePrintConfig(ctx.db, branchId);
  },
});

export interface PrinterSaveHardwareConfigInput {
  branch_id?: string;
  transport_mode?: PrintTransportMode;
  paper_width?: EscPosPaperWidth;
  tcp_host?: string;
  tcp_port?: number;
  windows_printer_name?: string;
  open_cash_drawer?: boolean;
  auto_print_receipt?: boolean;
  auto_print_prep_ticket?: boolean;
  arabic_codepage?: EscPosArabicCodepage;
  profiles?: {
    receipt?: PrinterEndpointProfile;
    kitchen?: PrinterEndpointProfile;
    bar?: PrinterEndpointProfile;
  };
}

export const corePrinterSaveHardwareConfigAction = defineAction<
  PrinterSaveHardwareConfigInput,
  PrintHardwareConfig
>({
  name: 'core.printer.saveHardwareConfig',
  module: 'core',
  permissionCode: 'core.branch.manage',
  description: 'Saves validated branch thermal printer hardware settings (TCP 9100, Windows Spooler, or Browser Preview).',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'settings',
  validate: (raw) => {
    const obj = asRecord(raw, 'core.printer.saveHardwareConfig');
    const rawProfilesSource =
      obj['profiles'] && typeof obj['profiles'] === 'object' && !Array.isArray(obj['profiles'])
        ? (obj['profiles'] as Record<string, unknown>)
        : obj['station_profiles'] &&
            typeof obj['station_profiles'] === 'object' &&
            !Array.isArray(obj['station_profiles'])
          ? (obj['station_profiles'] as Record<string, unknown>)
          : undefined;
    const profiles = rawProfilesSource
      ? {
          ...(rawProfilesSource['receipt']
            ? { receipt: parseProfileInput(rawProfilesSource['receipt']) }
            : {}),
          ...(rawProfilesSource['kitchen']
            ? { kitchen: parseProfileInput(rawProfilesSource['kitchen']) }
            : {}),
          ...(rawProfilesSource['bar'] ? { bar: parseProfileInput(rawProfilesSource['bar']) } : {}),
        }
      : undefined;
    return {
      branch_id: optionalString(obj, 'branch_id'),
      transport_mode: parseTransportMode(optionalString(obj, 'transport_mode')),
      paper_width: parsePaperWidth(optionalString(obj, 'paper_width')),
      tcp_host: optionalString(obj, 'tcp_host'),
      tcp_port: optionalInt(obj, 'tcp_port'),
      windows_printer_name: optionalString(obj, 'windows_printer_name'),
      open_cash_drawer: optionalBoolean(obj, 'open_cash_drawer'),
      auto_print_receipt: optionalBoolean(obj, 'auto_print_receipt'),
      auto_print_prep_ticket: optionalBoolean(obj, 'auto_print_prep_ticket'),
      arabic_codepage: parseArabicCodepage(optionalString(obj, 'arabic_codepage')),
      ...(profiles ? { profiles } : {}),
    };
  },
  getEntityId: (_input, output) => `print_hardware:${output.branch_id}`,
  handler: (ctx, input) => {
    const scope = resolvePrinterActorScope(ctx);
    if (input.branch_id) {
      assertPrinterBranchAccess(scope, input.branch_id, 'printer hardware');
    }
    const requested = input.branch_id ?? scope.lockedBranchId ?? '';
    const branchId = resolveEffectiveBranchId(ctx.db, requested);
    assertPrinterBranchAccess(scope, branchId, 'printer hardware');
    return saveHardwarePrintConfig(ctx.db, branchId, {
      transport_mode: input.transport_mode,
      paper_width: input.paper_width,
      tcp_host: input.tcp_host,
      tcp_port: input.tcp_port,
      windows_printer_name: input.windows_printer_name,
      open_cash_drawer: input.open_cash_drawer,
      auto_print_receipt: input.auto_print_receipt,
      auto_print_prep_ticket: input.auto_print_prep_ticket,
      arabic_codepage: input.arabic_codepage,
      profiles: input.profiles,
    });
  },
});

export interface PrinterTestPrintInput {
  branch_id?: string;
  order_id?: string;
  paper_width?: EscPosPaperWidth;
  open_cash_drawer?: boolean;
  profile?: 'receipt' | 'kitchen' | 'bar';
}

export interface PrinterTestPrintOutput {
  job_id: string;
  branch_id: string;
  order_id: string | null;
  enqueued_in_db: boolean;
  dispatched: boolean;
  preview_only?: boolean;
  profile?: 'receipt' | 'kitchen' | 'bar';
  transport_mode: PrintTransportMode;
  paper_width: EscPosPaperWidth;
  status: 'queued' | 'printed' | 'failed';
  escpos_bytes_base64: string;
  error: string | null;
}

export const corePrinterTestPrintAction = defineAction<
  PrinterTestPrintInput,
  PrinterTestPrintOutput
>({
  name: 'core.printer.testPrint',
  module: 'core',
  permissionCode: 'pos.print.reprint',
  additionalPermissionCodes: ['core.branch.manage'],
  description: 'Enqueues and formats a bilingual AR/EN ESC/POS test print job without crashing if the printer is offline.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'print_jobs',
  validate: (raw) => {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.printer.testPrint');
    const profileRaw = optionalString(obj, 'profile') ?? optionalString(obj, 'station');
    const profile =
      profileRaw === 'receipt' || profileRaw === 'kitchen' || profileRaw === 'bar'
        ? profileRaw
        : undefined;
    return {
      branch_id: optionalString(obj, 'branch_id'),
      order_id: optionalString(obj, 'order_id'),
      paper_width: parsePaperWidth(optionalString(obj, 'paper_width')),
      open_cash_drawer: optionalBoolean(obj, 'open_cash_drawer'),
      profile,
    };
  },
  getEntityId: (_input, output) => output.job_id,
  handler: (ctx, input) => {
    const scope = resolvePrinterActorScope(ctx);
    if (input.branch_id) {
      assertPrinterBranchAccess(scope, input.branch_id, 'test print');
    }
    const requested = input.branch_id ?? scope.lockedBranchId ?? '';
    const branchId = resolveEffectiveBranchId(ctx.db, requested);
    assertPrinterBranchAccess(scope, branchId, 'test print');
    const config = resolveHardwarePrintConfig(ctx.db, branchId);
    const candidateStationProfile = input.profile ? config.profiles?.[input.profile] : undefined;
    const activeProfile =
      candidateStationProfile && candidateStationProfile.enabled !== false
        ? candidateStationProfile
        : {
            transport_mode: config.transport_mode,
            paper_width: config.paper_width,
            tcp_host: config.tcp_host,
            tcp_port: config.tcp_port,
            windows_printer_name: config.windows_printer_name,
            arabic_codepage: config.arabic_codepage,
          };
    const paperWidth = input.paper_width ?? activeProfile.paper_width;
    const openCashDrawer =
      input.open_cash_drawer ?? (input.profile === 'kitchen' || input.profile === 'bar' ? false : config.open_cash_drawer);
    const payload = buildTestPrintPayload(branchId, paperWidth);
    const payloadJson = JSON.stringify(payload);
    const nowIso = new Date().toISOString();
    const jobId = `prt_test_${crypto.randomUUID()}`;
    const printerName =
      activeProfile.transport_mode === 'windows_spooler'
        ? activeProfile.windows_printer_name
        : input.profile
          ? `${input.profile}_printer`
          : 'receipt_printer_1';

    let targetOrderId: string | null = null;
    if (input.order_id) {
      const ord = ctx.db
        .prepare('SELECT id, branch_id FROM orders WHERE id = ?')
        .get(input.order_id) as { id: string; branch_id: string } | undefined;
      if (ord) {
        assertPrinterBranchAccess(scope, ord.branch_id, 'order');
        if (ord.branch_id !== branchId) {
          throw new Error(
            `CROSS_BRANCH_DENIED: order '${input.order_id}' belongs to branch '${ord.branch_id}', not '${branchId}'`,
          );
        }
        targetOrderId = ord.id;
      }
    } else {
      const latestOrd = ctx.db
        .prepare('SELECT id FROM orders WHERE branch_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
        .get(branchId) as { id: string } | undefined;
      targetOrderId = latestOrd?.id ?? null;
    }

    const roundNumber = targetOrderId
      ? Number(
          (
            ctx.db
              .prepare(
                `SELECT COALESCE(MAX(round_number), 0) AS r
                 FROM print_jobs
                 WHERE order_id = ? AND document_type = 'reprint'`,
              )
              .get(targetOrderId) as { r: number } | undefined
          )?.r ?? 0,
        ) + 1
      : 1;

    const jobRow: PrintJobRow = {
      id: jobId,
      order_id: targetOrderId,
      ticket_id: null,
      round_number: roundNumber,
      printer_name: printerName,
      document_type: 'reprint',
      payload_json: payloadJson,
      status: 'queued',
      attempts: 0,
      error: null,
      source_print_job_id: null,
      idempotency_key: ctx.dryRun ? `dry_${ctx.idempotencyKey}` : ctx.idempotencyKey,
      created_by: ctx.actorId ?? 'user_owner_default',
      printing_started_at: null,
      printed_at: null,
      created_at: nowIso,
    };

    const escPosBytes = formatEscPosDocument(jobRow, {
      paperWidth,
      openCashDrawer,
      codepage: activeProfile.arabic_codepage ?? config.arabic_codepage ?? 'utf8',
    });

    let enqueuedInDb = false;
    if (targetOrderId) {
      ctx.db
        .prepare(
          `INSERT INTO print_jobs (
            id, order_id, ticket_id, round_number, printer_name, document_type,
            payload_json, status, attempts, error, source_print_job_id,
            idempotency_key, created_by, printing_started_at, printed_at, created_at
          ) VALUES (?, ?, NULL, ?, ?, 'reprint', ?, 'queued', 0, NULL, NULL, ?, ?, NULL, NULL, ?)`,
        )
        .run(
          jobRow.id,
          targetOrderId,
          roundNumber,
          printerName,
          payloadJson,
          jobRow.idempotency_key,
          jobRow.created_by,
          nowIso,
        );
      enqueuedInDb = true;
    }

    let status: 'queued' | 'printed' | 'failed' = 'queued';
    let dispatched = false;
    let previewOnly = false;
    let error: string | null = null;

    try {
      if (activeProfile.transport_mode === 'browser_preview') {
        const previewTransport = new InMemoryPrintTransport();
        previewTransport.send(jobRow, escPosBytes);
        // P12-02: Do NOT falsely mark DB print_jobs row as physically 'printed' in browser_preview mode
        status = 'queued';
        dispatched = false;
        previewOnly = true;
      } else if (activeProfile.transport_mode === 'windows_spooler') {
        assertValidWindowsPrinterName(activeProfile.windows_printer_name);
      }
    } catch (err: unknown) {
      error = err instanceof Error ? err.message : String(err);
      status = 'failed';
      if (enqueuedInDb) {
        ctx.db
          .prepare(`UPDATE print_jobs SET status = 'failed', error = ? WHERE id = ?`)
          .run(error, jobRow.id);
      }
    }

    return {
      job_id: jobId,
      branch_id: branchId,
      order_id: targetOrderId,
      enqueued_in_db: enqueuedInDb,
      dispatched,
      preview_only: previewOnly,
      ...(input.profile ? { profile: input.profile } : {}),
      transport_mode: activeProfile.transport_mode,
      paper_width: paperWidth,
      status,
      escpos_bytes_base64: escPosBytes.toString('base64'),
      error,
    };
  },
});

export interface PrinterQueueListInput {
  branch_id?: string;
  printer_name?: string;
  status?: 'queued' | 'printing' | 'printed' | 'failed';
  limit?: number;
}

export interface PrinterQueueJobEntry extends PrintJobRow {
  branch_id: string | null;
}

export interface PrinterQueueListOutput {
  jobs: PrinterQueueJobEntry[];
}

export const corePrinterQueueListAction = defineAction<
  PrinterQueueListInput,
  PrinterQueueListOutput
>({
  name: 'core.printer.queueList',
  module: 'core',
  permissionCode: 'pos.order.read',
  additionalPermissionCodes: ['core.branch.manage', 'pos.print.reprint'],
  description: 'Lists recent thermal print jobs for a branch or printer queue.',
  supportsIdempotency: false,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'print_jobs',
  validate: (raw) => {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.printer.queueList');
    const statusRaw = optionalString(obj, 'status');
    if (
      statusRaw !== undefined &&
      statusRaw !== 'queued' &&
      statusRaw !== 'printing' &&
      statusRaw !== 'printed' &&
      statusRaw !== 'failed'
    ) {
      throw new Error(`Invalid print_jobs status filter: '${statusRaw}'`);
    }
    const rawLimit = optionalInt(obj, 'limit') ?? 50;
    return {
      branch_id: optionalString(obj, 'branch_id'),
      printer_name: optionalString(obj, 'printer_name'),
      status: statusRaw,
      limit: Math.max(1, Math.min(200, rawLimit)),
    };
  },
  getEntityId: (input) => input.branch_id ?? 'print_queue',
  handler: (ctx, input) => {
    const scope = resolvePrinterActorScope(ctx);
    if (input.branch_id) {
      assertPrinterBranchAccess(scope, input.branch_id, 'print queue');
    }
    let branchId: string | null;
    if (scope.isOwnerOrSystem) {
      branchId = input.branch_id ? resolveEffectiveBranchId(ctx.db, input.branch_id) : null;
    } else {
      const effectiveTarget = input.branch_id ?? scope.lockedBranchId;
      if (!effectiveTarget) {
        throw new Error('CROSS_BRANCH_DENIED: branch scope is required to list print queue');
      }
      branchId = resolveEffectiveBranchId(ctx.db, effectiveTarget);
      assertPrinterBranchAccess(scope, branchId, 'print queue');
    }
    const printerName = input.printer_name ?? null;
    const statusFilter = input.status ?? null;

    const jobs = ctx.db
      .prepare(
        `SELECT pj.id, pj.order_id, pj.ticket_id, pj.round_number, pj.printer_name,
                pj.document_type, pj.payload_json, pj.status, pj.attempts, pj.error,
                pj.source_print_job_id, pj.idempotency_key, pj.created_by,
                pj.printing_started_at, pj.printed_at, pj.created_at,
                COALESCE(o.branch_id, o2.branch_id) AS branch_id
         FROM print_jobs pj
         LEFT JOIN orders o ON o.id = pj.order_id
         LEFT JOIN kds_tickets kt ON kt.id = pj.ticket_id
         LEFT JOIN orders o2 ON o2.id = kt.order_id
         WHERE (? IS NULL OR COALESCE(o.branch_id, o2.branch_id) = ?)
           AND (? IS NULL OR pj.printer_name = ?)
           AND (? IS NULL OR pj.status = ?)
         ORDER BY pj.created_at DESC, pj.rowid DESC
         LIMIT ?`,
      )
      .all(
        branchId,
        branchId,
        printerName,
        printerName,
        statusFilter,
        statusFilter,
        input.limit ?? 50,
      ) as unknown as PrinterQueueJobEntry[];

    return { jobs };
  },
});

export interface PrinterRetryFailedInput {
  branch_id?: string;
  job_id?: string;
  printer_name?: string;
}

export interface PrinterRetryFailedOutput {
  retried_count: number;
  retried_job_ids: string[];
}

export const corePrinterRetryFailedAction = defineAction<
  PrinterRetryFailedInput,
  PrinterRetryFailedOutput
>({
  name: 'core.printer.retryFailed',
  module: 'core',
  permissionCode: 'pos.print.reprint',
  additionalPermissionCodes: ['core.branch.manage'],
  description: 'Resets failed print_jobs rows back to queued with attempts = 0 for idempotent retry.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: true,
  entityType: 'print_jobs',
  validate: (raw) => {
    const obj = raw === undefined || raw === null ? {} : asRecord(raw, 'core.printer.retryFailed');
    return {
      branch_id: optionalString(obj, 'branch_id'),
      job_id: optionalString(obj, 'job_id'),
      printer_name: optionalString(obj, 'printer_name'),
    };
  },
  getEntityId: (input) => input.job_id ?? input.branch_id ?? 'print_retry',
  handler: (ctx, input) => {
    const scope = resolvePrinterActorScope(ctx);
    if (input.branch_id) {
      assertPrinterBranchAccess(scope, input.branch_id, 'print retry');
    }
    let branchId: string | null;
    if (scope.isOwnerOrSystem) {
      branchId = input.branch_id ? resolveEffectiveBranchId(ctx.db, input.branch_id) : null;
    } else {
      const effectiveTarget = input.branch_id ?? scope.lockedBranchId;
      if (!effectiveTarget) {
        throw new Error('CROSS_BRANCH_DENIED: branch scope is required to retry failed print jobs');
      }
      branchId = resolveEffectiveBranchId(ctx.db, effectiveTarget);
      assertPrinterBranchAccess(scope, branchId, 'print retry');
    }
    const jobId = input.job_id ?? null;
    if (jobId) {
      const jobBranch = resolveBranchForPrintJob(ctx.db, jobId);
      if (jobBranch) {
        assertPrinterBranchAccess(scope, jobBranch, 'print job');
        if (branchId && jobBranch !== branchId) {
          throw new Error(
            `CROSS_BRANCH_DENIED: print job '${jobId}' belongs to branch '${jobBranch}', not '${branchId}'`,
          );
        }
      }
    }
    const printerName = input.printer_name ?? null;

    const matchingRows = ctx.db
      .prepare(
        `SELECT pj.id
         FROM print_jobs pj
         LEFT JOIN orders o ON o.id = pj.order_id
         LEFT JOIN kds_tickets kt ON kt.id = pj.ticket_id
         LEFT JOIN orders o2 ON o2.id = kt.order_id
         WHERE pj.status = 'failed'
           AND (? IS NULL OR pj.id = ?)
           AND (? IS NULL OR pj.printer_name = ?)
           AND (? IS NULL OR COALESCE(o.branch_id, o2.branch_id) = ?)
         ORDER BY pj.created_at ASC, pj.rowid ASC`,
      )
      .all(jobId, jobId, printerName, printerName, branchId, branchId) as Array<{ id: string }>;

    if (matchingRows.length === 0) {
      return { retried_count: 0, retried_job_ids: [] };
    }

    const resetStmt = ctx.db.prepare(
      `UPDATE print_jobs
       SET status = 'queued',
           attempts = 0,
           printing_started_at = NULL,
           error = NULL
       WHERE id = ? AND status = 'failed'`,
    );

    const retriedIds: string[] = [];
    for (const row of matchingRows) {
      const res = resetStmt.run(row.id);
      if (Number(res.changes) === 1) {
        retriedIds.push(row.id);
      }
    }

    return {
      retried_count: retriedIds.length,
      retried_job_ids: retriedIds,
    };
  },
});

/**
 * Dispatches queued print jobs for a branch asynchronously via `ThermalPrintWorker`
 * without throwing if the configured hardware transport is offline or unreachable.
 */
export async function dispatchQueuedPrintJob(
  db: DatabaseSync,
  options: {
    branchId: string;
    transport?: PrintTransport;
    maxAttempts?: number;
  },
): Promise<ThermalPrintRunResult> {
  const config = resolveHardwarePrintConfig(db, options.branchId);
  const transport = options.transport ?? createPrintTransportForConfig(config);
  const worker = new ThermalPrintWorker({
    db,
    transport,
    maxAttempts: options.maxAttempts ?? 1,
    paperWidth: config.paper_width,
    codepage: config.arabic_codepage ?? 'utf8',
    openCashDrawer: config.open_cash_drawer,
    previewOnly: !options.transport && config.transport_mode === 'browser_preview',
    resolveJobRoute: options.transport
      ? undefined
      : (job, station) => {
          const profile = resolveProfileForPrintJob(config, job, station);
          return {
            transport: createPrintTransportForConfig(profile),
            paperWidth: profile.paper_width,
            codepage: profile.arabic_codepage ?? config.arabic_codepage ?? 'utf8',
            openCashDrawer: config.open_cash_drawer && job.document_type === 'receipt',
            previewOnly: profile.transport_mode === 'browser_preview',
          };
        },
  });
  return worker.tick();
}
