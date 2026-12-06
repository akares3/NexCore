import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  EscPosArabicCodepage,
  EscPosPaperWidth,
  PrinterEndpointProfile,
  PrintHardwareConfig,
  PrintTransportMode,
} from './escpos-formatter.js';

export interface PrintJobRow {
  id: string;
  order_id: string | null;
  ticket_id: string | null;
  round_number: number;
  printer_name: string;
  document_type: 'receipt' | 'prep_ticket' | 'reprint' | 'z_report';
  payload_json: string;
  status: 'queued' | 'printing' | 'printed' | 'failed';
  attempts: number;
  error: string | null;
  source_print_job_id: string | null;
  idempotency_key: string;
  created_by: string | null;
  printing_started_at: string | null;
  printed_at: string | null;
  created_at: string;
}

export interface PrintTransport {
  send(job: PrintJobRow, escPosBytes: Buffer): Promise<void> | void;
}

export interface RecordedPrintDelivery {
  jobId: string;
  documentType: PrintJobRow['document_type'];
  printerName: string;
  payloadBytes: Buffer;
  deliveredAt: string;
}

export const WINDOWS_PRINTER_NAME_REGEX = /^[a-zA-Z0-9 _().-]{1,64}$/;

/**
 * Enforces strict Windows spooler printer-name allowlist to prevent command/device injection.
 */
export function assertValidWindowsPrinterName(printerName: string): string {
  const trimmed = printerName.trim();
  if (!WINDOWS_PRINTER_NAME_REGEX.test(trimmed)) {
    throw new Error(
      `INVALID_PRINTER_NAME: printer name '${printerName}' must match ${WINDOWS_PRINTER_NAME_REGEX.source}`,
    );
  }
  return trimmed;
}

/**
 * Deterministic in-memory thermal transport for offline verification without hardware printers.
 */
export class InMemoryPrintTransport implements PrintTransport {
  public readonly deliveries: RecordedPrintDelivery[] = [];
  private failOnceJobIds = new Set<string>();

  public failNextAttemptForJob(jobId: string): void {
    this.failOnceJobIds.add(jobId);
  }

  public send(job: PrintJobRow, escPosBytes: Buffer): void {
    if (this.failOnceJobIds.has(job.id)) {
      this.failOnceJobIds.delete(job.id);
      throw new Error(`THERMAL_PRINTER_OFFLINE: simulated failure for job '${job.id}'`);
    }
    this.deliveries.push({
      jobId: job.id,
      documentType: job.document_type,
      printerName: job.printer_name,
      payloadBytes: Buffer.from(escPosBytes),
      deliveredAt: new Date().toISOString(),
    });
  }
}

export interface TcpThermalPrintTransportOptions {
  host: string;
  port?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Raw TCP port-9100 ESC/POS transport for offline branch thermal printers over LAN
 * with configurable timeout and exponential backoff retries.
 */
export class TcpThermalPrintTransport implements PrintTransport {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;

  constructor(options: TcpThermalPrintTransportOptions) {
    const trimmedHost = options.host.trim();
    if (!trimmedHost) {
      throw new Error('TCP_PRINTER_HOST_REQUIRED: host must be a non-empty string');
    }
    const port = options.port ?? 9100;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`INVALID_TCP_PORT: port must be between 1 and 65535 (got ${String(port)})`);
    }
    this.host = trimmedHost;
    this.port = port;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 150);
  }

  private sendOnce(escPosBytes: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      socket.setTimeout(this.timeoutMs);
      let settled = false;

      const finishOk = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const finishErr = (err: Error): void => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(err);
        }
      };

      socket.once('connect', () => {
        socket.write(escPosBytes, (err) => {
          if (err) {
            finishErr(err);
            return;
          }
          socket.end();
        });
      });

      socket.once('close', (hadError) => {
        if (!hadError) {
          finishOk();
        }
      });

      socket.once('timeout', () => {
        finishErr(new Error(`TCP print timeout connecting to ${this.host}:${this.port}`));
      });

      socket.once('error', (err) => {
        finishErr(err);
      });
    });
  }

  public async send(_job: PrintJobRow, escPosBytes: Buffer): Promise<void> {
    let lastError: unknown;
    const totalAttempts = 1 + this.maxRetries;

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      try {
        await this.sendOnce(escPosBytes);
        return;
      } catch (err: unknown) {
        lastError = err;
        if (attempt < totalAttempts - 1) {
          const delayMs = this.retryBaseDelayMs * 2 ** attempt;
          await sleepMs(delayMs);
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

export type SpoolerCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<void> | void;

export interface WindowsSpoolerPrintTransportOptions {
  printerName?: string;
  timeoutMs?: number;
  runCommand?: SpoolerCommandRunner;
}

const WINDOWS_RAW_SPOOLER_PS_SCRIPT = [
  '$printerName = $env:NEXCORE_SPOOLER_PRINTER',
  '$filePath = $env:NEXCORE_SPOOLER_FILE',
  '$bytes = [System.IO.File]::ReadAllBytes($filePath)',
  '$typeDef = @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class NexCoreRawPrinter {',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]',
  '  public class DOCINFOA {',
  '    [MarshalAs(UnmanagedType.LPStr)] public string pDocName;',
  '    [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;',
  '    [MarshalAs(UnmanagedType.LPStr)] public string pDataType;',
  '  }',
  '  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)]',
  '  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);',
  '  [DllImport("winspool.Drv", SetLastError = true, ExactSpelling = true)]',
  '  public static extern bool ClosePrinter(IntPtr hPrinter);',
  '  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)]',
  '  public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In] DOCINFOA di);',
  '  [DllImport("winspool.Drv", SetLastError = true, ExactSpelling = true)]',
  '  public static extern bool EndDocPrinter(IntPtr hPrinter);',
  '  [DllImport("winspool.Drv", SetLastError = true, ExactSpelling = true)]',
  '  public static extern bool StartPagePrinter(IntPtr hPrinter);',
  '  [DllImport("winspool.Drv", SetLastError = true, ExactSpelling = true)]',
  '  public static extern bool EndPagePrinter(IntPtr hPrinter);',
  '  [DllImport("winspool.Drv", SetLastError = true, ExactSpelling = true)]',
  '  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);',
  '}',
  '"@',
  'Add-Type -TypeDefinition $typeDef -ErrorAction Stop',
  '$hPrinter = [IntPtr]::Zero',
  'if (-not [NexCoreRawPrinter]::OpenPrinter($printerName, [ref]$hPrinter, [IntPtr]::Zero)) { throw "OpenPrinter failed for $printerName" }',
  'try {',
  '  $di = New-Object NexCoreRawPrinter+DOCINFOA',
  '  $di.pDocName = "NexCore Receipt"',
  '  $di.pDataType = "RAW"',
  '  if (-not [NexCoreRawPrinter]::StartDocPrinter($hPrinter, 1, $di)) { throw "StartDocPrinter failed" }',
  '  try {',
  '    if (-not [NexCoreRawPrinter]::StartPagePrinter($hPrinter)) { throw "StartPagePrinter failed" }',
  '    $ptr = [System.Runtime.InteropServices.Marshal]::AllocCoTaskMem($bytes.Length)',
  '    try {',
  '      [System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)',
  '      $written = 0',
  '      if (-not [NexCoreRawPrinter]::WritePrinter($hPrinter, $ptr, $bytes.Length, [ref]$written)) { throw "WritePrinter failed" }',
  '    } finally { [System.Runtime.InteropServices.Marshal]::FreeCoTaskMem($ptr) }',
  '    [void][NexCoreRawPrinter]::EndPagePrinter($hPrinter)',
  '  } finally { [void][NexCoreRawPrinter]::EndDocPrinter($hPrinter) }',
  '} finally { [void][NexCoreRawPrinter]::ClosePrinter($hPrinter) }',
].join('\n');

function buildSanitizedSpoolerEnv(
  printerName: string,
  tempFilePath: string,
): Record<string, string> {
  const cleanEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.toUpperCase().startsWith('NEXCORE_')) continue;
    cleanEnv[key] = value;
  }
  cleanEnv['NEXCORE_SPOOLER_PRINTER'] = printerName;
  cleanEnv['NEXCORE_SPOOLER_FILE'] = tempFilePath;
  return cleanEnv;
}

function execFileSpoolerCommand(
  command: string,
  args: readonly string[],
  timeoutMs: number,
  printerName: string,
  tempFilePath: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      {
        shell: false,
        timeout: timeoutMs,
        windowsHide: true,
        env: buildSanitizedSpoolerEnv(printerName, tempFilePath),
      },
      (err, _stdout, stderr) => {
        if (err) {
          const detail = stderr ? `${err.message}: ${stderr.trim()}` : err.message;
          reject(new Error(`WINDOWS_SPOOLER_PRINT_FAILED: ${detail}`));
          return;
        }
        resolve();
      },
    );
  });
}

/**
 * Windows USB/Spooler raw ESC/POS transport using `shell: false`, strict printer-name allowlist,
 * temp `.bin` file in `os.tmpdir()`, and guaranteed temp cleanup in `finally`.
 */
export class WindowsSpoolerPrintTransport implements PrintTransport {
  private readonly printerName: string | undefined;
  private readonly timeoutMs: number;
  private readonly runCommand?: SpoolerCommandRunner;

  constructor(options: WindowsSpoolerPrintTransportOptions) {
    if (options.printerName !== undefined) {
      this.printerName = assertValidWindowsPrinterName(options.printerName);
    }
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.runCommand = options.runCommand;
  }

  public async send(job: PrintJobRow, escPosBytes: Buffer): Promise<void> {
    const targetPrinter = assertValidWindowsPrinterName(this.printerName ?? job.printer_name);
    const tempFilePath = path.join(os.tmpdir(), `nexcore-spool-${crypto.randomUUID()}.bin`);

    fs.writeFileSync(tempFilePath, escPosBytes);
    try {
      const command = process.platform === 'win32' ? 'powershell.exe' : 'lp';
      const args =
        process.platform === 'win32'
          ? ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_RAW_SPOOLER_PS_SCRIPT]
          : ['-d', targetPrinter, '-o', 'raw', tempFilePath];

      if (this.runCommand) {
        await Promise.resolve(this.runCommand(command, args));
      } else {
        await execFileSpoolerCommand(command, args, this.timeoutMs, targetPrinter, tempFilePath);
      }
    } finally {
      try {
        if (fs.existsSync(tempFilePath)) {
          fs.unlinkSync(tempFilePath);
        }
      } catch {
        // Ignore cleanup failures after print attempt
      }
    }
  }
}

const PRINT_HARDWARE_KEY_PREFIX = 'print_hardware:';

function defaultHardwarePrintConfig(branchId: string): PrintHardwareConfig {
  return {
    branch_id: branchId,
    transport_mode: 'browser_preview',
    paper_width: '80mm',
    tcp_host: '127.0.0.1',
    tcp_port: 9100,
    windows_printer_name: 'POS-80',
    open_cash_drawer: false,
    auto_print_receipt: true,
    auto_print_prep_ticket: true,
    arabic_codepage: 'cp1256',
    updated_at: new Date(0).toISOString(),
  };
}

function isValidArabicCodepage(val: unknown): val is EscPosArabicCodepage {
  return val === 'cp1256' || val === 'cp864' || val === 'utf8';
}

function normalizePrinterProfile(
  raw: unknown,
  fallback: PrinterEndpointProfile,
  strictValidation = false,
): PrinterEndpointProfile | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Partial<PrinterEndpointProfile>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true;
  const shouldStrictlyValidate = strictValidation && enabled;
  const transportMode = isValidTransportMode(obj.transport_mode)
    ? obj.transport_mode
    : fallback.transport_mode;
  const paperWidth = isValidPaperWidth(obj.paper_width) ? obj.paper_width : fallback.paper_width;
  const tcpHost =
    typeof obj.tcp_host === 'string' && obj.tcp_host.trim().length > 0
      ? obj.tcp_host.trim()
      : fallback.tcp_host;
  if (shouldStrictlyValidate && transportMode === 'tcp_9100' && !tcpHost) {
    throw new Error('TCP_PRINTER_HOST_REQUIRED: profile tcp_host must be non-empty');
  }
  const tcpPort =
    typeof obj.tcp_port === 'number' &&
    Number.isInteger(obj.tcp_port) &&
    obj.tcp_port >= 1 &&
    obj.tcp_port <= 65535
      ? obj.tcp_port
      : fallback.tcp_port;
  const windowsPrinterName =
    typeof obj.windows_printer_name === 'string' && obj.windows_printer_name.trim().length > 0
      ? shouldStrictlyValidate && transportMode === 'windows_spooler'
        ? assertValidWindowsPrinterName(obj.windows_printer_name)
        : WINDOWS_PRINTER_NAME_REGEX.test(obj.windows_printer_name.trim())
          ? obj.windows_printer_name.trim()
          : fallback.windows_printer_name
      : fallback.windows_printer_name;
  const arabicCodepage = isValidArabicCodepage(obj.arabic_codepage)
    ? obj.arabic_codepage
    : fallback.arabic_codepage;

  return {
    enabled,
    transport_mode: transportMode,
    paper_width: paperWidth,
    tcp_host: tcpHost,
    tcp_port: tcpPort,
    windows_printer_name: windowsPrinterName,
    ...(arabicCodepage ? { arabic_codepage: arabicCodepage } : {}),
  };
}

function isValidTransportMode(val: unknown): val is PrintTransportMode {
  return val === 'tcp_9100' || val === 'windows_spooler' || val === 'browser_preview';
}

function isValidPaperWidth(val: unknown): val is EscPosPaperWidth {
  return val === '80mm' || val === '58mm';
}

/**
 * Resolves persisted hardware thermal printer configuration for `branchId` from `settings`.
 */
export function resolveHardwarePrintConfig(
  db: DatabaseSync,
  branchId: string,
): PrintHardwareConfig {
  const defaults = defaultHardwarePrintConfig(branchId);
  const row = db
    .prepare('SELECT value_json, updated_at FROM settings WHERE key = ? AND branch_id = ?')
    .get(`${PRINT_HARDWARE_KEY_PREFIX}${branchId}`, branchId) as
    | { value_json: string; updated_at: string }
    | undefined;

  if (!row) {
    return defaults;
  }

  try {
    const parsed = JSON.parse(row.value_json) as Partial<PrintHardwareConfig> & {
      station_profiles?: PrintHardwareConfig['profiles'];
    };
    const baseProfile: PrinterEndpointProfile = {
      transport_mode: isValidTransportMode(parsed.transport_mode)
        ? parsed.transport_mode
        : defaults.transport_mode,
      paper_width: isValidPaperWidth(parsed.paper_width)
        ? parsed.paper_width
        : defaults.paper_width,
      tcp_host:
        typeof parsed.tcp_host === 'string' && parsed.tcp_host.trim().length > 0
          ? parsed.tcp_host.trim()
          : defaults.tcp_host,
      tcp_port:
        typeof parsed.tcp_port === 'number' &&
        Number.isInteger(parsed.tcp_port) &&
        parsed.tcp_port >= 1 &&
        parsed.tcp_port <= 65535
          ? parsed.tcp_port
          : defaults.tcp_port,
      windows_printer_name:
        typeof parsed.windows_printer_name === 'string' &&
        WINDOWS_PRINTER_NAME_REGEX.test(parsed.windows_printer_name.trim())
          ? parsed.windows_printer_name.trim()
          : defaults.windows_printer_name,
      arabic_codepage: isValidArabicCodepage(parsed.arabic_codepage)
        ? parsed.arabic_codepage
        : defaults.arabic_codepage,
    };

    const rawProfiles =
      typeof parsed.profiles === 'object' && parsed.profiles !== null
        ? parsed.profiles
        : typeof parsed.station_profiles === 'object' && parsed.station_profiles !== null
          ? parsed.station_profiles
          : undefined;
    const receiptProfile = normalizePrinterProfile(rawProfiles?.receipt, baseProfile);
    const kitchenProfile = normalizePrinterProfile(rawProfiles?.kitchen, baseProfile);
    const barProfile = normalizePrinterProfile(rawProfiles?.bar, baseProfile);

    return {
      branch_id: branchId,
      transport_mode: baseProfile.transport_mode,
      paper_width: baseProfile.paper_width,
      tcp_host: baseProfile.tcp_host,
      tcp_port: baseProfile.tcp_port,
      windows_printer_name: baseProfile.windows_printer_name,
      open_cash_drawer:
        typeof parsed.open_cash_drawer === 'boolean'
          ? parsed.open_cash_drawer
          : defaults.open_cash_drawer,
      auto_print_receipt:
        typeof parsed.auto_print_receipt === 'boolean'
          ? parsed.auto_print_receipt
          : defaults.auto_print_receipt,
      auto_print_prep_ticket:
        typeof parsed.auto_print_prep_ticket === 'boolean'
          ? parsed.auto_print_prep_ticket
          : defaults.auto_print_prep_ticket,
      arabic_codepage: baseProfile.arabic_codepage,
      ...(receiptProfile || kitchenProfile || barProfile
        ? {
            profiles: {
              ...(receiptProfile ? { receipt: receiptProfile } : {}),
              ...(kitchenProfile ? { kitchen: kitchenProfile } : {}),
              ...(barProfile ? { bar: barProfile } : {}),
            },
          }
        : {}),
      updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : row.updated_at,
    };
  } catch {
    return defaults;
  }
}

/**
 * Validates and persists branch hardware printer configuration into `settings`.
 */
export function saveHardwarePrintConfig(
  db: DatabaseSync,
  branchId: string,
  config: Partial<Omit<PrintHardwareConfig, 'branch_id' | 'updated_at'>>,
): PrintHardwareConfig {
  const current = resolveHardwarePrintConfig(db, branchId);
  const nextTransport = config.transport_mode ?? current.transport_mode;
  if (!isValidTransportMode(nextTransport)) {
    throw new Error(`INVALID_TRANSPORT_MODE: '${String(config.transport_mode)}'`);
  }

  const nextPaperWidth = config.paper_width ?? current.paper_width;
  if (!isValidPaperWidth(nextPaperWidth)) {
    throw new Error(`INVALID_PAPER_WIDTH: '${String(config.paper_width)}'`);
  }

  const nextHost =
    config.tcp_host !== undefined ? config.tcp_host.trim() : current.tcp_host;
  if (nextTransport === 'tcp_9100' && !nextHost) {
    throw new Error('TCP_PRINTER_HOST_REQUIRED: tcp_host must be non-empty for tcp_9100 mode');
  }

  const nextPort = config.tcp_port ?? current.tcp_port;
  if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) {
    throw new Error(`INVALID_TCP_PORT: tcp_port must be 1..65535 (got ${String(nextPort)})`);
  }

  const nextWinPrinter =
    config.windows_printer_name !== undefined
      ? assertValidWindowsPrinterName(config.windows_printer_name)
      : nextTransport === 'windows_spooler'
        ? assertValidWindowsPrinterName(current.windows_printer_name)
        : current.windows_printer_name;

  const nextCodepage = config.arabic_codepage ?? current.arabic_codepage ?? 'cp1256';
  const baseProfile: PrinterEndpointProfile = {
    transport_mode: nextTransport,
    paper_width: nextPaperWidth,
    tcp_host: nextHost || current.tcp_host,
    tcp_port: nextPort,
    windows_printer_name: nextWinPrinter,
    arabic_codepage: nextCodepage,
  };

  const mergedProfiles = {
    ...(current.profiles ?? {}),
    ...(config.profiles ?? {}),
  };
  const nextReceipt = mergedProfiles.receipt
    ? normalizePrinterProfile(mergedProfiles.receipt, baseProfile, true)
    : undefined;
  const nextKitchen = mergedProfiles.kitchen
    ? normalizePrinterProfile(mergedProfiles.kitchen, baseProfile, true)
    : undefined;
  const nextBar = mergedProfiles.bar
    ? normalizePrinterProfile(mergedProfiles.bar, baseProfile, true)
    : undefined;

  const nowIso = new Date().toISOString();
  const nextConfig: PrintHardwareConfig = {
    branch_id: branchId,
    transport_mode: nextTransport,
    paper_width: nextPaperWidth,
    tcp_host: nextHost || current.tcp_host,
    tcp_port: nextPort,
    windows_printer_name: nextWinPrinter,
    open_cash_drawer: config.open_cash_drawer ?? current.open_cash_drawer,
    auto_print_receipt: config.auto_print_receipt ?? current.auto_print_receipt,
    auto_print_prep_ticket: config.auto_print_prep_ticket ?? current.auto_print_prep_ticket,
    arabic_codepage: nextCodepage,
    ...(nextReceipt || nextKitchen || nextBar
      ? {
          profiles: {
            ...(nextReceipt ? { receipt: nextReceipt } : {}),
            ...(nextKitchen ? { kitchen: nextKitchen } : {}),
            ...(nextBar ? { bar: nextBar } : {}),
          },
        }
      : {}),
    updated_at: nowIso,
  };

  db.prepare(
    `INSERT INTO settings (key, branch_id, value_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key, branch_id) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(
    `${PRINT_HARDWARE_KEY_PREFIX}${branchId}`,
    branchId,
    JSON.stringify(nextConfig),
    nowIso,
  );

  return nextConfig;
}

/**
 * Resolves the target endpoint profile for a print job based on `printer_name`, `document_type`, or `station`.
 */
export function resolveProfileForPrintJob(
  config: PrintHardwareConfig,
  job: Pick<PrintJobRow, 'document_type' | 'printer_name'>,
  stationOverride?: string | null,
): PrinterEndpointProfile {
  const baseProfile: PrinterEndpointProfile = {
    transport_mode: config.transport_mode,
    paper_width: config.paper_width,
    tcp_host: config.tcp_host,
    tcp_port: config.tcp_port,
    windows_printer_name: config.windows_printer_name,
    arabic_codepage: config.arabic_codepage ?? 'cp1256',
  };
  const pickEnabled = (candidate?: PrinterEndpointProfile): PrinterEndpointProfile | undefined =>
    candidate && candidate.enabled !== false ? candidate : undefined;

  const station = (stationOverride ?? '').toLowerCase();
  const pName = job.printer_name.toLowerCase();
  if (station === 'bar' || pName.includes('bar')) {
    return pickEnabled(config.profiles?.bar) ?? pickEnabled(config.profiles?.kitchen) ?? baseProfile;
  }
  if (job.document_type === 'prep_ticket' || station === 'kitchen' || pName.includes('kitchen')) {
    return pickEnabled(config.profiles?.kitchen) ?? baseProfile;
  }
  return pickEnabled(config.profiles?.receipt) ?? baseProfile;
}

/**
 * Instantiates the appropriate `PrintTransport` for a branch `PrintHardwareConfig` or profile.
 */
export function createPrintTransportForConfig(
  config: Pick<
    PrintHardwareConfig,
    'transport_mode' | 'tcp_host' | 'tcp_port' | 'windows_printer_name'
  >,
): PrintTransport {
  switch (config.transport_mode) {
    case 'tcp_9100':
      return new TcpThermalPrintTransport({
        host: config.tcp_host,
        port: config.tcp_port,
      });
    case 'windows_spooler':
      return new WindowsSpoolerPrintTransport({
        printerName: config.windows_printer_name,
      });
    case 'browser_preview':
      return new InMemoryPrintTransport();
  }
}
