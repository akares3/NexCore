import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  NexPilotAuthCheck,
  NexPilotModelDescriptor,
  NexPilotProviderAdapter,
  NexPilotProviderDetection,
  NexPilotProviderKind,
  NexPilotTurnRequest,
  NexPilotTurnResult,
} from './provider-adapter.js';
import {
  LOCAL_AGENT_DESCRIPTORS,
  LocalAgentScanner,
  hasUnsafeWindowsShimArg,
  resolveNpmCmdShimToNodeScript,
  sanitizeSubprocessEnv,
  type AgentDescriptor,
} from './local-agent-scanner.js';

export type AcpAgentId = 'opencode' | 'agy';

export interface AcpSpawnProcess {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  stdin: NodeJS.WritableStream | null;
  killed: boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: 'error', listener: (err: Error) => void): this;
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
}

export interface AcpSpawnOptions {
  env: Record<string, string>;
  shell: false;
  windowsHide: true;
  stdio: ['pipe', 'pipe', 'pipe'];
}

export type AcpSpawnFn = (
  command: string,
  args: readonly string[],
  options: AcpSpawnOptions,
) => AcpSpawnProcess;

export type AcpModelProbeFn = (
  command: string,
  args: readonly string[],
  env: Record<string, string>,
) => string | null;

export interface AcpCliProviderAdapterOptions {
  agentId: AcpAgentId;
  scanner?: LocalAgentScanner;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  pathExists?: (targetPath: string) => boolean;
  spawnFn?: AcpSpawnFn;
  probeModelsFn?: AcpModelProbeFn;
  enableModelProbe?: boolean;
  defaultTimeoutMs?: number;
  postOutputIdleMs?: number;
  models?: readonly NexPilotModelDescriptor[];
}

export interface AntigravityWindowsTempCacheReport {
  exists: boolean;
  matched_dirs: string[];
  file_count: number;
  total_bytes: number;
  needs_cleanup_hint: boolean;
}

const DEFAULT_ACP_MODELS: Record<AcpAgentId, readonly NexPilotModelDescriptor[]> = {
  opencode: [
    {
      id: 'opencode/default',
      name: 'OpenCode Default',
      providerId: 'opencode',
      isDefault: true,
    },
    {
      id: 'anthropic/claude-sonnet-4-5',
      name: 'Claude Sonnet 4.5 (OpenCode)',
      providerId: 'opencode',
    },
    {
      id: 'openai/gpt-5',
      name: 'GPT-5 (OpenCode)',
      providerId: 'opencode',
    },
  ],
  agy: [
    {
      id: 'gemini-2.5-pro',
      name: 'Gemini 2.5 Pro (Antigravity)',
      providerId: 'agy',
      isDefault: true,
    },
    {
      id: 'gemini-2.5-flash',
      name: 'Gemini 2.5 Flash (Antigravity)',
      providerId: 'agy',
    },
    {
      id: 'claude-sonnet-4-5',
      name: 'Claude Sonnet 4.5 (Antigravity)',
      providerId: 'agy',
    },
  ],
};

const MAX_STDERR_BYTES = 64 * 1024;
const MAX_TEMP_WALK_DEPTH = 16;
const TEMP_CACHE_DIR_RE = /^(_MEI|agy-?acp)/i;
const OPENCODE_MODELS_CACHE_TTL_MS = 60_000;
const OPENCODE_DEFAULT_MODEL_ALIASES = new Set(['opencode/default', 'default']);
const VALID_OPENCODE_MODEL_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._:@-]+$/;
export const DEFAULT_ACP_IDLE_TIMEOUT_MS = 180_000;
export const DEFAULT_OPENCODE_POST_OUTPUT_IDLE_MS = 12_000;
export const ACP_TIMEOUT_PARTIAL_NOTE_AR =
  '> ملاحظة: انتهت مهلة الانتظار؛ تم حفظ الجزء الذي وصل من الرد.';

/**
 * Strips ANSI terminal escape codes (CSI color/cursor sequences, OSC hyperlinks/titles,
 * and stray ESC codes) so CLI error messages and responses render cleanly in the UI.
 */
export function stripAnsiEscapeCodes(input: string): string {
  if (!input) {
    return '';
  }
  const esc = String.fromCharCode(27);
  const bel = String.fromCharCode(7);
  const csiPattern = new RegExp(`${esc}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
  const oscPattern = new RegExp(`${esc}\\][^${bel}${esc}]*(?:${bel}|${esc}\\\\)`, 'g');
  const singleEscPattern = new RegExp(`${esc}[@-Z\\\\-_]`, 'g');
  return input
    .replace(oscPattern, '')
    .replace(csiPattern, '')
    .replace(singleEscPattern, '');
}

/**
 * Parses `opencode models` stdout into clean `NexPilotModelDescriptor` entries,
 * always keeping `opencode/default` first so users can rely on OpenCode's configured default.
 */
export function parseOpenCodeModelsOutput(rawOutput: string): NexPilotModelDescriptor[] {
  const cleaned = stripAnsiEscapeCodes(rawOutput);
  const seen = new Set<string>(['opencode/default']);
  const discovered: NexPilotModelDescriptor[] = [];

  for (const rawLine of cleaned.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    const candidate = trimmed.split(/\s+/)[0] ?? '';
    if (
      !candidate ||
      candidate.length > 128 ||
      !VALID_OPENCODE_MODEL_RE.test(candidate) ||
      hasUnsafeWindowsShimArg(candidate) ||
      seen.has(candidate)
    ) {
      continue;
    }
    seen.add(candidate);
    discovered.push({
      id: candidate,
      name: candidate,
      providerId: 'opencode',
    });
    if (discovered.length >= 100) {
      break;
    }
  }

  if (discovered.length === 0) {
    return [];
  }

  return [
    {
      id: 'opencode/default',
      name: 'OpenCode Default',
      providerId: 'opencode',
      isDefault: true,
    },
    ...discovered,
  ];
}

function defaultProbeModels(
  command: string,
  args: readonly string[],
  env: Record<string, string>,
): string | null {
  try {
    return execFileSync(command, [...args], {
      env,
      shell: false,
      windowsHide: true,
      timeout: 3000,
      maxBuffer: 512 * 1024,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

/**
 * Guards against CLI binaries printing `--help` / usage banners instead of answering the prompt.
 */
export function looksLikeCliHelpBanner(stdoutText: string): boolean {
  const trimmed = stdoutText.trim();
  if (!trimmed) return false;
  const startsWithUsage = /^(Usage|USAGE):/i.test(trimmed);
  const hasCommandsAndOptions = /\bCommands:\b/i.test(trimmed) && /\bOptions:\b/i.test(trimmed);
  const hasHelpFlagLine = /^\s*-h,\s*--help\b/m.test(trimmed);
  return startsWithUsage || hasCommandsAndOptions || (hasHelpFlagLine && trimmed.length < 4000);
}

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: AcpSpawnOptions,
): AcpSpawnProcess {
  return spawn(command, [...args], {
    env: options.env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function getAcpDescriptor(agentId: AcpAgentId): AgentDescriptor {
  const found = LOCAL_AGENT_DESCRIPTORS.find((desc) => desc.id === agentId);
  if (!found) {
    throw new Error(`Unsupported ACP agent: ${agentId}`);
  }
  return found;
}

function validateModelArg(model: string | undefined): string | undefined {
  if (!model) {
    return undefined;
  }
  const trimmed = model.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length > 128 || /\s/.test(trimmed) || hasUnsafeWindowsShimArg(trimmed)) {
    throw new Error('INVALID_ACP_MODEL: model identifier contains unsafe characters');
  }
  return trimmed;
}

/**
 * Clean-room Apache-2.0 (`OpenMausBot`-inspired) + MIT (`t3code`-inspired) ACP CLI adapter
 * for `opencode` and `agy` (`Antigravity`). Uses `shell: false`, sanitized env, stdin prompt
 * delivery, streaming stdout chunks, and deterministic timeout/abort termination.
 */
export class AcpCliProviderAdapter implements NexPilotProviderAdapter {
  public readonly id: AcpAgentId;
  public readonly displayName: string;
  public readonly displayNameAr: string;
  public readonly kind: NexPilotProviderKind;
  private readonly descriptor: AgentDescriptor;
  private readonly scanner: LocalAgentScanner;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly pathExists: (targetPath: string) => boolean;
  private readonly spawnFn: AcpSpawnFn;
  private readonly probeModelsFn: AcpModelProbeFn;
  private readonly enableModelProbe: boolean;
  private readonly defaultTimeoutMs: number;
  private readonly postOutputIdleMs: number | null;
  private readonly customModels?: readonly NexPilotModelDescriptor[];
  private cachedProbedModels: { expiresAt: number; models: NexPilotModelDescriptor[] } | null = null;

  public constructor(
    agentId: AcpAgentId,
    options?: Omit<AcpCliProviderAdapterOptions, 'agentId'>,
  );
  public constructor(options: AcpCliProviderAdapterOptions);
  public constructor(
    agentIdOrOptions: AcpAgentId | AcpCliProviderAdapterOptions,
    maybeOptions?: Omit<AcpCliProviderAdapterOptions, 'agentId'>,
  ) {
    const resolvedOptions: AcpCliProviderAdapterOptions =
      typeof agentIdOrOptions === 'string'
        ? { agentId: agentIdOrOptions, ...maybeOptions }
        : agentIdOrOptions;

    this.id = resolvedOptions.agentId;
    this.descriptor = getAcpDescriptor(this.id);
    this.displayName = this.descriptor.displayName;
    this.displayNameAr = this.descriptor.displayNameAr;
    this.kind = this.descriptor.kind;
    this.platform = resolvedOptions.platform ?? process.platform;
    this.env = resolvedOptions.env ?? process.env;
    this.pathExists = resolvedOptions.pathExists ?? ((target) => fs.existsSync(target));
    this.scanner =
      resolvedOptions.scanner ??
      new LocalAgentScanner({
        platform: this.platform,
        env: this.env,
        pathExists: this.pathExists,
      });
    this.spawnFn = resolvedOptions.spawnFn ?? defaultSpawn;
    this.probeModelsFn = resolvedOptions.probeModelsFn ?? defaultProbeModels;
    const isTestEnv = process.env['VITEST'] === 'true' || process.env['NODE_ENV'] === 'test';
    this.enableModelProbe =
      resolvedOptions.enableModelProbe ??
      (resolvedOptions.probeModelsFn !== undefined || !isTestEnv);
    this.defaultTimeoutMs = resolvedOptions.defaultTimeoutMs ?? DEFAULT_ACP_IDLE_TIMEOUT_MS;
    this.postOutputIdleMs =
      resolvedOptions.postOutputIdleMs !== undefined
        ? resolvedOptions.postOutputIdleMs > 0
          ? resolvedOptions.postOutputIdleMs
          : null
        : this.id === 'opencode'
          ? DEFAULT_OPENCODE_POST_OUTPUT_IDLE_MS
          : null;
    this.customModels = resolvedOptions.models;
  }

  public detect(): NexPilotProviderDetection {
    const info = this.scanner.scanAgent(this.descriptor, { probeVersion: false });
    return {
      installed: info.installed,
      executablePath: info.executablePath,
      version: info.version,
      configPaths: info.configPaths,
    };
  }

  public checkAuthStatus(): NexPilotAuthCheck {
    const info = this.scanner.scanAgent(this.descriptor, { probeVersion: false });
    return {
      status: info.status,
      details: info.authDetails,
      detailsAr: info.authDetailsAr,
      configExists: info.configPaths.some((p) => this.pathExists(p)),
    };
  }

  public listModels(): NexPilotModelDescriptor[] {
    if (this.customModels) {
      return this.customModels.map((m) => ({ ...m }));
    }
    if (this.id === 'opencode' && this.enableModelProbe) {
      const now = Date.now();
      if (this.cachedProbedModels && this.cachedProbedModels.expiresAt > now) {
        return this.cachedProbedModels.models.map((m) => ({ ...m }));
      }
      const scan = this.scanner.scanAgent(this.descriptor, { probeVersion: false });
      if (scan.installed && scan.executablePath) {
        const sanitizedEnv = sanitizeSubprocessEnv(this.env, this.descriptor.authEnvKeys);
        const launchSpec = this.resolveLaunchCommand(scan.executablePath, ['models'], sanitizedEnv);
        if (launchSpec.ok) {
          const raw = this.probeModelsFn(launchSpec.command, launchSpec.args, sanitizedEnv);
          if (typeof raw === 'string' && raw.trim().length > 0) {
            const parsed = parseOpenCodeModelsOutput(raw);
            if (parsed.length > 0) {
              this.cachedProbedModels = {
                expiresAt: now + OPENCODE_MODELS_CACHE_TTL_MS,
                models: parsed,
              };
              return parsed.map((m) => ({ ...m }));
            }
          }
        }
      }
    }
    const models = DEFAULT_ACP_MODELS[this.id];
    return models.map((m) => ({ ...m }));
  }

  public runTurn(request: NexPilotTurnRequest): Promise<NexPilotTurnResult> {
    return this.streamTurn(request);
  }

  public async streamTurn(
    request: NexPilotTurnRequest & {
      model?: string;
      onDelta?: (chunk: string) => void;
    },
  ): Promise<NexPilotTurnResult> {
    const start = Date.now();
    if (request.signal?.aborted) {
      return {
        ok: false,
        outputText: '',
        providerId: this.id,
        error: 'ABORTED: request was cancelled before launch',
        latencyMs: 0,
      };
    }

    const scan = this.scanner.scanAgent(this.descriptor, { probeVersion: false });
    if (!scan.installed || !scan.executablePath) {
      return {
        ok: false,
        outputText: '',
        providerId: this.id,
        error: `AGENT_NOT_INSTALLED: ${this.id}`,
        latencyMs: Date.now() - start,
      };
    }

    let safeModel: string | undefined;
    try {
      safeModel = validateModelArg(request.model);
    } catch (err) {
      return {
        ok: false,
        outputText: '',
        providerId: this.id,
        error: err instanceof Error ? err.message : String(err),
        latencyMs: Date.now() - start,
      };
    }

    const effectiveCliModel =
      this.id === 'opencode' && safeModel && OPENCODE_DEFAULT_MODEL_ALIASES.has(safeModel)
        ? undefined
        : safeModel;
    const cliArgs =
      this.id === 'opencode'
        ? effectiveCliModel
          ? ['run', '--model', effectiveCliModel]
          : ['run']
        : effectiveCliModel
          ? ['-p', '--model', effectiveCliModel]
          : ['-p'];
    const sanitizedEnv = sanitizeSubprocessEnv(this.env, this.descriptor.authEnvKeys);
    const launchSpec = this.resolveLaunchCommand(scan.executablePath, cliArgs, sanitizedEnv);
    if (!launchSpec.ok) {
      return {
        ok: false,
        outputText: '',
        providerId: this.id,
        error: launchSpec.error,
        latencyMs: Date.now() - start,
      };
    }

    const stdinText = request.systemPrompt?.trim()
      ? `${request.systemPrompt.trim()}\n\n${request.prompt}`
      : request.prompt;
    const timeoutMs = Math.max(100, request.timeoutMs ?? this.defaultTimeoutMs);
    const effectivePostOutputIdleMs =
      this.postOutputIdleMs !== null ? Math.min(this.postOutputIdleMs, timeoutMs) : null;

    return await new Promise<NexPilotTurnResult>((resolvePromise) => {
      let settled = false;
      let timedOut = false;
      let idleSettledAfterOutput = false;
      let aborted = false;
      let spawnErrorMessage: string | undefined;
      let stdoutText = '';
      let stderrText = '';
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
      let postOutputTimer: ReturnType<typeof setTimeout> | null = null;
      let stdoutEndTimer: ReturnType<typeof setTimeout> | null = null;
      let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
      let finalizeFallbackTimer: ReturnType<typeof setTimeout> | null = null;
      let child: AcpSpawnProcess;

      try {
        child = this.spawnFn(launchSpec.command, launchSpec.args, {
          env: sanitizedEnv,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        resolvePromise({
          ok: false,
          outputText: '',
          providerId: this.id,
          error: err instanceof Error ? err.message : String(err),
          latencyMs: Date.now() - start,
        });
        return;
      }

      const cleanup = (): void => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (postOutputTimer) {
          clearTimeout(postOutputTimer);
          postOutputTimer = null;
        }
        if (stdoutEndTimer) {
          clearTimeout(stdoutEndTimer);
          stdoutEndTimer = null;
        }
        if (forceKillTimer) {
          clearTimeout(forceKillTimer);
          forceKillTimer = null;
        }
        if (finalizeFallbackTimer) {
          clearTimeout(finalizeFallbackTimer);
          finalizeFallbackTimer = null;
        }
        if (request.signal) {
          request.signal.removeEventListener('abort', onAbort);
        }
      };

      const terminateChild = (fallbackExitCode: number): void => {
        if (settled) {
          return;
        }
        if (!child.killed) {
          try {
            child.kill('SIGTERM');
          } catch {
            // Child may already be closed
          }
          forceKillTimer = setTimeout(() => {
            try {
              if (!settled && !child.killed) {
                child.kill('SIGKILL');
              }
            } catch {
              // Child already closed
            }
          }, 1000);
          forceKillTimer.unref?.();
        }
        // On Windows, orphaned grandchild handles can delay Node's 'close' event indefinitely
        if (finalizeFallbackTimer) {
          clearTimeout(finalizeFallbackTimer);
        }
        finalizeFallbackTimer = setTimeout(() => {
          finalize(fallbackExitCode);
        }, 1500);
        finalizeFallbackTimer.unref?.();
      };

      const armIdleTimeout = (): void => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
        }
        timeoutTimer = setTimeout(() => {
          timedOut = true;
          const hasValidOut = (() => {
            const cleaned = stripAnsiEscapeCodes(stdoutText).trim();
            return cleaned.length > 0 && !looksLikeCliHelpBanner(cleaned);
          })();
          terminateChild(hasValidOut ? 0 : 1);
        }, timeoutMs);
        timeoutTimer.unref?.();
      };

      const armPostOutputIdleTimer = (): void => {
        if (effectivePostOutputIdleMs === null) {
          return;
        }
        if (postOutputTimer) {
          clearTimeout(postOutputTimer);
        }
        const cleanedNow = stripAnsiEscapeCodes(stdoutText).trim();
        if (!cleanedNow || looksLikeCliHelpBanner(cleanedNow)) {
          return;
        }
        postOutputTimer = setTimeout(() => {
          idleSettledAfterOutput = true;
          terminateChild(0);
        }, effectivePostOutputIdleMs);
        postOutputTimer.unref?.();
      };

      const onAbort = (): void => {
        aborted = true;
        terminateChild(1);
      };

      const finalize = (code: number | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        let ok = code === 0 && !timedOut && !aborted && !spawnErrorMessage;
        let error: string | undefined;
        let trimmedOutput = stripAnsiEscapeCodes(stdoutText).trim();
        const cleanedStderr = stripAnsiEscapeCodes(stderrText).trim();
        const hasRealOutput = trimmedOutput.length > 0 && !looksLikeCliHelpBanner(trimmedOutput);

        if (ok && looksLikeCliHelpBanner(trimmedOutput)) {
          ok = false;
          trimmedOutput = '';
          error = `PROVIDER_CLI_PROTOCOL_ERROR: ${this.id} printed a CLI help banner instead of model output`;
        } else if (
          idleSettledAfterOutput &&
          hasRealOutput &&
          !aborted &&
          !spawnErrorMessage
        ) {
          // OpenCode printed its answer and lingered silently on Windows: preserve cleanly with no warning
          ok = true;
          error = undefined;
        } else if (
          timedOut &&
          hasRealOutput &&
          !aborted &&
          !spawnErrorMessage
        ) {
          // Full inactivity timeout expired after real output arrived: preserve output + append light note
          ok = true;
          error = undefined;
          const noteSuffix = `\n\n${ACP_TIMEOUT_PARTIAL_NOTE_AR}`;
          trimmedOutput = `${trimmedOutput}${noteSuffix}`;
          request.onDelta?.(noteSuffix);
        } else if (!ok) {
          if (timedOut) {
            error = `TIMEOUT: ${this.id} exceeded ${timeoutMs}ms`;
            trimmedOutput = '';
          } else if (aborted) {
            error = `ABORTED: ${this.id} turn cancelled`;
            if (!hasRealOutput) {
              trimmedOutput = '';
            }
          } else if (spawnErrorMessage) {
            error = stripAnsiEscapeCodes(spawnErrorMessage).trim();
            if (!hasRealOutput) {
              trimmedOutput = '';
            }
          } else {
            error =
              cleanedStderr ||
              trimmedOutput ||
              `CLI execution failed with exit code ${code ?? 1}`;
            trimmedOutput = '';
          }
        }
        resolvePromise({
          ok,
          outputText: trimmedOutput,
          providerId: this.id,
          error,
          latencyMs: Date.now() - start,
        });
      };

      if (request.signal) {
        request.signal.addEventListener('abort', onAbort, { once: true });
      }

      armIdleTimeout();

      child.stdout?.on('data', (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        if (!text) {
          return;
        }
        stdoutText += text;
        armIdleTimeout();
        armPostOutputIdleTimer();
        const cleanChunk = stripAnsiEscapeCodes(text);
        if (cleanChunk) {
          request.onDelta?.(cleanChunk);
        }
      });

      child.stdout?.on('end', () => {
        const cleanedNow = stripAnsiEscapeCodes(stdoutText).trim();
        if (cleanedNow && !looksLikeCliHelpBanner(cleanedNow) && !settled && !stdoutEndTimer) {
          stdoutEndTimer = setTimeout(() => {
            if (!settled) {
              idleSettledAfterOutput = true;
              terminateChild(0);
            }
          }, 500);
          stdoutEndTimer.unref?.();
        }
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (stderrText.length >= MAX_STDERR_BYTES) {
          return;
        }
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        stderrText += text.slice(0, MAX_STDERR_BYTES - stderrText.length);
        armIdleTimeout();
      });

      child.on('error', (err) => {
        spawnErrorMessage = err.message;
        finalize(1);
      });

      child.on('close', (code) => {
        finalize(code);
      });

      if (child.stdin) {
        child.stdin.on('error', () => {
          // Ignore EPIPE when child exits before reading stdin
        });
        child.stdin.end(stdinText, 'utf8');
      }
    });
  }

  private resolveLaunchCommand(
    executablePath: string,
    args: readonly string[],
    sanitizedEnv: Record<string, string>,
  ): { ok: true; command: string; args: readonly string[] } | { ok: false; error: string } {
    const isWinShim = this.platform === 'win32' && /\.(cmd|bat)$/i.test(executablePath);
    if (!isWinShim) {
      return { ok: true, command: executablePath, args };
    }

    const resolvedShim = resolveNpmCmdShimToNodeScript(executablePath);
    if (resolvedShim) {
      return {
        ok: true,
        command: resolvedShim.nodeExe,
        args: [resolvedShim.scriptPath, ...args],
      };
    }

    if (hasUnsafeWindowsShimArg(executablePath) || args.some((a) => hasUnsafeWindowsShimArg(a))) {
      return {
        ok: false,
        error: 'UNSAFE_WINDOWS_SHIM_ARGUMENT: shell metacharacters rejected for .cmd/.bat shim',
      };
    }

    const comSpec = sanitizedEnv['ComSpec'] ?? this.env['ComSpec'] ?? 'cmd.exe';
    return {
      ok: true,
      command: comSpec,
      args: ['/d', '/s', '/c', executablePath, ...args],
    };
  }
}

function collectDirectoryStats(rootDir: string): { fileCount: number; totalBytes: number } {
  let fileCount = 0;
  let totalBytes = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || current.depth > MAX_TEMP_WALK_DEPTH) {
      continue;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const entryPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        stack.push({ dir: entryPath, depth: current.depth + 1 });
        continue;
      }
      if (entry.isFile()) {
        fileCount += 1;
        try {
          const stat = fs.lstatSync(entryPath);
          if (!stat.isSymbolicLink()) {
            totalBytes += stat.size;
          }
        } catch {
          // Ignore transient/locked temp file
        }
      }
    }
  }

  return { fileCount, totalBytes };
}

/**
 * Read-only Windows diagnostic inspecting PyInstaller / Antigravity temp unpack folders (`_MEI*`)
 * without deleting or mutating any files.
 */
export function inspectAntigravityWindowsTempCache(
  overrideTempDirs?: string[],
): AntigravityWindowsTempCacheReport {
  const rawDirs =
    overrideTempDirs !== undefined
      ? overrideTempDirs
      : [process.env['TEMP'], process.env['TMP'], os.tmpdir()];

  const candidateDirs = Array.from(
    new Set(
      rawDirs
        .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
        .map((d) => path.resolve(d.trim())),
    ),
  );

  const matchedDirs: string[] = [];
  let fileCount = 0;
  let totalBytes = 0;

  for (const tempDir of candidateDirs) {
    try {
      if (!fs.existsSync(tempDir)) {
        continue;
      }
      const rootStat = fs.lstatSync(tempDir);
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        continue;
      }
      const entries = fs.readdirSync(tempDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) {
          continue;
        }
        if (!TEMP_CACHE_DIR_RE.test(entry.name)) {
          continue;
        }
        const matchedPath = path.join(tempDir, entry.name);
        matchedDirs.push(matchedPath);
        const stats = collectDirectoryStats(matchedPath);
        fileCount += stats.fileCount;
        totalBytes += stats.totalBytes;
      }
    } catch {
      // Never fail diagnostic scan on inaccessible temp folder
    }
  }

  return {
    exists: matchedDirs.length > 0,
    matched_dirs: matchedDirs,
    file_count: fileCount,
    total_bytes: totalBytes,
    needs_cleanup_hint: matchedDirs.length > 0,
  };
}
