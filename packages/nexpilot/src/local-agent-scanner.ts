import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  LocalCliAgentId,
  NexPilotAgentStatus,
  NexPilotProviderAdapter,
  NexPilotProviderDetection,
  NexPilotProviderKind,
  NexPilotTurnRequest,
  NexPilotTurnResult,
} from './provider-adapter.js';
import { LocalTrainedModelAdapter, NexPilotProviderRegistry } from './provider-adapter.js';

export interface AgentDescriptor {
  id: LocalCliAgentId;
  displayName: string;
  displayNameAr: string;
  kind: NexPilotProviderKind;
  commandNames: readonly string[];
  configPathsRelativeToHome: readonly string[];
  authPathsRelativeToHome: readonly string[];
  authEnvKeys: readonly string[];
  supportsAutoConnect: boolean;
}

export const LOCAL_AGENT_DESCRIPTORS: readonly AgentDescriptor[] = [
  {
    id: 'claude',
    displayName: 'Claude Code CLI',
    displayNameAr: 'مساعد Claude Code المحلي',
    kind: 'cli_agent',
    commandNames: ['claude'],
    configPathsRelativeToHome: ['.claude.json', '.claude/settings.json'],
    authPathsRelativeToHome: ['.claude/.credentials.json', '.claude/settings.json', '.claude.json'],
    authEnvKeys: ['ANTHROPIC_API_KEY'],
    supportsAutoConnect: true,
  },
  {
    id: 'codex',
    displayName: 'OpenAI Codex CLI',
    displayNameAr: 'مساعد Codex المحلي',
    kind: 'cli_agent',
    commandNames: ['codex'],
    configPathsRelativeToHome: ['.codex/config.toml'],
    authPathsRelativeToHome: ['.codex/auth.json', '.codex/config.toml'],
    authEnvKeys: ['OPENAI_API_KEY'],
    supportsAutoConnect: true,
  },
  {
    id: 'gemini',
    displayName: 'Google Gemini CLI',
    displayNameAr: 'مساعد Gemini CLI المحلي',
    kind: 'cli_agent',
    commandNames: ['gemini'],
    configPathsRelativeToHome: ['.gemini/settings.json'],
    authPathsRelativeToHome: ['.gemini/oauth_creds.json', '.gemini/settings.json'],
    authEnvKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    supportsAutoConnect: true,
  },
  {
    id: 'opencode',
    displayName: 'OpenCode CLI',
    displayNameAr: 'مساعد OpenCode CLI المحلي',
    kind: 'cli_agent',
    commandNames: ['opencode'],
    configPathsRelativeToHome: ['.config/opencode/opencode.json', '.opencode/config.json'],
    authPathsRelativeToHome: ['.local/share/opencode/auth.json', '.config/opencode/opencode.json'],
    authEnvKeys: ['OPENCODE_API_KEY'],
    supportsAutoConnect: true,
  },
  {
    id: 'agy',
    displayName: 'Antigravity CLI',
    displayNameAr: 'مساعد Antigravity المحلي',
    kind: 'cli_agent',
    commandNames: ['agy'],
    configPathsRelativeToHome: ['.gemini/config/mcp_config.json', '.gemini/config/config.json'],
    authPathsRelativeToHome: [
      '.gemini/config/config.json',
      '.gemini/antigravity/antigravity_state.pbtxt',
      '.gemini/antigravity/installation_id',
      '.gemini/config/mcp_config.json',
      '.gemini/oauth_creds.json',
    ],
    authEnvKeys: [],
    supportsAutoConnect: true,
  },
  {
    id: 'ollama',
    displayName: 'Ollama Local LLM',
    displayNameAr: 'محرك Ollama المحلي (بدون إنترنت)',
    kind: 'local_llm',
    commandNames: ['ollama'],
    configPathsRelativeToHome: ['.ollama'],
    authPathsRelativeToHome: ['.ollama/models', '.ollama'],
    authEnvKeys: ['OLLAMA_HOST'],
    supportsAutoConnect: false,
  },
];

const SAFE_OS_ENV_KEYS = new Set([
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'ComSpec',
  'WINDIR',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'HOMEPATH',
  'HOMEDRIVE',
  'LANG',
  'LC_ALL',
  'TERM',
  'NODE_ENV',
  'SSL_CERT_FILE',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
]);

const FORBIDDEN_SECRET_PATTERNS = [
  /^NEXCORE_/i,
  /^DATABASE_/i,
  /SECRET/i,
  /PASSWORD/i,
  /PASSPHRASE/i,
  /PRIVATE_KEY/i,
  /_PIN/i,
];

/**
 * Strips all NexCore kernel secrets, PIN hashes, DB paths, and MCP secrets from subprocess environments.
 */
export function sanitizeSubprocessEnv(
  rawEnv: NodeJS.ProcessEnv = process.env,
  allowedExtraKeys: readonly string[] = [],
): Record<string, string> {
  const extraSet = new Set(allowedExtraKeys);
  const clean: Record<string, string> = {};

  for (const [key, value] of Object.entries(rawEnv)) {
    if (typeof value !== 'string') continue;
    if (FORBIDDEN_SECRET_PATTERNS.some((pattern) => pattern.test(key))) {
      continue;
    }
    if (SAFE_OS_ENV_KEYS.has(key) || extraSet.has(key)) {
      clean[key] = value;
    }
  }

  return clean;
}

export interface CommandRunnerResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ScannerDependencies {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  appDataDir?: string;
  pathExists?: (targetPath: string) => boolean;
  runCommand?: (
    executablePath: string,
    args: readonly string[],
    options: { env: Record<string, string>; stdinText?: string; timeoutMs?: number },
  ) => CommandRunnerResult;
}

export interface ScannedAgentInfo {
  id: LocalCliAgentId;
  displayName: string;
  displayNameAr: string;
  kind: NexPilotProviderKind;
  installed: boolean;
  status: NexPilotAgentStatus;
  executablePath: string | null;
  isWindowsShim: boolean;
  configPaths: string[];
  version?: string;
  authDetails: string;
  authDetailsAr: string;
  supportsAutoConnect: boolean;
}

export const UNSAFE_WINDOWS_SHIM_ARG_RE = /[&|<>^%\r\n"!`]/;

export function hasUnsafeWindowsShimArg(arg: string): boolean {
  return UNSAFE_WINDOWS_SHIM_ARG_RE.test(arg);
}

/**
 * Resolves an npm-generated `.cmd` shim on Windows to its underlying Node entrypoint script
 * so CLI invocations bypass `cmd.exe /c` completely (`shell: false`).
 */
export function resolveNpmCmdShimToNodeScript(
  cmdPath: string,
  readFileFn: (target: string) => string = (target) => fs.readFileSync(target, 'utf8'),
  existsFn: (target: string) => boolean = (target) => fs.existsSync(target),
): { nodeExe: string; scriptPath: string } | null {
  try {
    if (!/\.(cmd|bat)$/i.test(cmdPath)) {
      return null;
    }
    const raw = readFileFn(cmdPath);
    const match = /(?:%dp0%|%~dp0)[\\/]+([^"\r\n]+\.(?:js|mjs|cjs))/i.exec(raw);
    if (!match?.[1]) {
      return null;
    }
    const relTarget = match[1].replace(/[\\/]+/g, path.sep);
    const scriptPath = path.resolve(path.dirname(cmdPath), relTarget);
    if (!existsFn(scriptPath)) {
      return null;
    }
    return { nodeExe: process.execPath, scriptPath };
  } catch {
    return null;
  }
}

function defaultRunCommand(
  executablePath: string,
  args: readonly string[],
  options: { env: Record<string, string>; stdinText?: string; timeoutMs?: number },
  platform: NodeJS.Platform,
): CommandRunnerResult {
  const timeout = options.timeoutMs ?? 5000;
  try {
    const isWinShim =
      platform === 'win32' && /\.(cmd|bat)$/i.test(executablePath);
    if (isWinShim) {
      const resolvedNodeShim = resolveNpmCmdShimToNodeScript(executablePath);
      if (resolvedNodeShim) {
        const proc = spawnSync(resolvedNodeShim.nodeExe, [resolvedNodeShim.scriptPath, ...args], {
          env: options.env,
          input: options.stdinText,
          encoding: 'utf8',
          timeout,
          shell: false,
          windowsHide: true,
        });
        return {
          ok: proc.status === 0,
          stdout: proc.stdout ?? '',
          stderr: proc.stderr ?? '',
          exitCode: proc.status ?? 1,
        };
      }

      if (hasUnsafeWindowsShimArg(executablePath) || args.some((arg) => hasUnsafeWindowsShimArg(arg))) {
        return {
          ok: false,
          stdout: '',
          stderr: 'UNSAFE_WINDOWS_SHIM_ARGUMENT: shell metacharacters rejected for .cmd/.bat shim',
          exitCode: 1,
        };
      }

      const comSpec = options.env['ComSpec'] ?? process.env['ComSpec'] ?? 'cmd.exe';
      const proc = spawnSync(comSpec, ['/d', '/s', '/c', executablePath, ...args], {
        env: options.env,
        input: options.stdinText,
        encoding: 'utf8',
        timeout,
        shell: false,
        windowsHide: true,
      });
      return {
        ok: proc.status === 0,
        stdout: proc.stdout ?? '',
        stderr: proc.stderr ?? '',
        exitCode: proc.status ?? 1,
      };
    }

    const proc = spawnSync(executablePath, [...args], {
      env: options.env,
      input: options.stdinText,
      encoding: 'utf8',
      timeout,
      shell: false,
      windowsHide: true,
    });
    return {
      ok: proc.status === 0,
      stdout: proc.stdout ?? '',
      stderr: proc.stderr ?? '',
      exitCode: proc.status ?? 1,
    };
  } catch (err) {
    return {
      ok: false,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
      exitCode: 1,
    };
  }
}

/**
 * Windows-safe local CLI detector (resolves .cmd/.exe/.bat shims and sanitizes subprocess environment).
 * Clean-room TypeScript implementation inspired by t3code & codegraph (MIT).
 */
export class LocalAgentScanner {
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly appDataDir: string;
  private readonly pathExists: (targetPath: string) => boolean;
  private readonly runCmd: (
    executablePath: string,
    args: readonly string[],
    options: { env: Record<string, string>; stdinText?: string; timeoutMs?: number },
  ) => CommandRunnerResult;

  public constructor(deps?: ScannerDependencies) {
    this.platform = deps?.platform ?? process.platform;
    this.env = deps?.env ?? process.env;
    this.homeDir = deps?.homeDir ?? os.homedir();
    this.appDataDir =
      deps?.appDataDir ??
      this.env['APPDATA'] ??
      path.join(this.homeDir, 'AppData', 'Roaming');
    this.pathExists = deps?.pathExists ?? ((target) => fs.existsSync(target));
    this.runCmd =
      deps?.runCommand ??
      ((exe, args, opt) => defaultRunCommand(exe, args, opt, this.platform));
  }

  public getSanitizedEnv(allowedExtraKeys: readonly string[] = []): Record<string, string> {
    return sanitizeSubprocessEnv(this.env, allowedExtraKeys);
  }

  public resolveExecutable(commandName: string): { path: string | null; isWindowsShim: boolean } {
    const rawPath = this.env['PATH'] ?? this.env['Path'] ?? '';
    const pathSep = this.platform === 'win32' ? ';' : ':';
    const pathDirs = rawPath
      .split(pathSep)
      .map((d) => d.trim())
      .filter((d) => d.length > 0);

    // Include common npm global shim folder and local AppData CLI bins on Windows, and ~/.local/bin on POSIX
    if (this.platform === 'win32') {
      const npmBin = path.join(this.appDataDir, 'npm');
      if (!pathDirs.includes(npmBin)) {
        pathDirs.push(npmBin);
      }
      const localAppData =
        this.env['LOCALAPPDATA'] ?? path.join(this.homeDir, 'AppData', 'Local');
      const agyBin = path.join(localAppData, 'agy', 'bin');
      if (!pathDirs.includes(agyBin)) {
        pathDirs.push(agyBin);
      }
    } else {
      const localBin = path.join(this.homeDir, '.local', 'bin');
      if (!pathDirs.includes(localBin)) {
        pathDirs.push(localBin);
      }
    }

    const candidates =
      this.platform === 'win32'
        ? [`${commandName}.exe`, `${commandName}.cmd`, `${commandName}.bat`, commandName]
        : [commandName];

    for (const dir of pathDirs) {
      for (const candidate of candidates) {
        const full = path.join(dir, candidate);
        if (this.pathExists(full)) {
          return {
            path: full,
            isWindowsShim: this.platform === 'win32' && /\.(cmd|bat)$/i.test(full),
          };
        }
      }
    }

    // Fallback to OS locator (`where` on Windows, `which` on POSIX) using sanitized env
    try {
      const locator = this.platform === 'win32' ? 'where' : 'which';
      const out = execFileSync(locator, [commandName], {
        env: sanitizeSubprocessEnv(this.env),
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
      })
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

      // On Windows, prefer .exe/.cmd/.bat over extensionless POSIX shell shims
      const preferred =
        this.platform === 'win32'
          ? (out.find((p) => /\.(exe|cmd|bat)$/i.test(p)) ?? out[0])
          : out[0];

      if (preferred) {
        return {
          path: preferred,
          isWindowsShim: this.platform === 'win32' && /\.(cmd|bat)$/i.test(preferred),
        };
      }
    } catch {
      // Locator did not find the command cleanly
    }

    return { path: null, isWindowsShim: false };
  }

  public scanAgent(descriptor: AgentDescriptor, options?: { probeVersion?: boolean }): ScannedAgentInfo {
    let resolved: { path: string | null; isWindowsShim: boolean } = {
      path: null,
      isWindowsShim: false,
    };
    for (const cmd of descriptor.commandNames) {
      const found = this.resolveExecutable(cmd);
      if (found.path) {
        resolved = found;
        break;
      }
    }

    const configPaths = descriptor.configPathsRelativeToHome.map((rel) =>
      path.join(this.homeDir, ...rel.split('/')),
    );
    const authPaths = descriptor.authPathsRelativeToHome.map((rel) =>
      path.join(this.homeDir, ...rel.split('/')),
    );

    if (!resolved.path) {
      return {
        id: descriptor.id,
        displayName: descriptor.displayName,
        displayNameAr: descriptor.displayNameAr,
        kind: descriptor.kind,
        installed: false,
        status: 'not_installed',
        executablePath: null,
        isWindowsShim: false,
        configPaths,
        authDetails: `${descriptor.displayName} is not installed in PATH.`,
        authDetailsAr: `${descriptor.displayNameAr} غير مثبّت حالياً على الجهاز.`,
        supportsAutoConnect: descriptor.supportsAutoConnect,
      };
    }

    let version: string | undefined;
    if (options?.probeVersion !== false) {
      const verRes = this.runCmd(resolved.path, ['--version'], {
        env: sanitizeSubprocessEnv(this.env),
        timeoutMs: 2500,
      });
      if (verRes.ok && verRes.stdout.trim()) {
        version = verRes.stdout.trim().split(/\r?\n/)[0]?.slice(0, 64);
      }
    }

    const hasAuthFile = authPaths.some((p) => this.pathExists(p));
    const hasAuthEnv = descriptor.authEnvKeys.some(
      (k) => typeof this.env[k] === 'string' && this.env[k].trim().length > 0,
    );

    const isReady =
      descriptor.id === 'ollama' ? true : hasAuthFile || hasAuthEnv;

    const status: NexPilotAgentStatus = isReady ? 'ready' : 'needs_login';

    return {
      id: descriptor.id,
      displayName: descriptor.displayName,
      displayNameAr: descriptor.displayNameAr,
      kind: descriptor.kind,
      installed: true,
      status,
      executablePath: resolved.path,
      isWindowsShim: resolved.isWindowsShim,
      configPaths,
      version,
      authDetails:
        status === 'ready'
          ? `${descriptor.displayName} detected and ready.`
          : `${descriptor.displayName} is installed but requires sign-in/API key configuration.`,
      authDetailsAr:
        status === 'ready'
          ? 'مثبّت وجاهز للربط المباشر بضغطة زر.'
          : 'مثبّت على الجهاز لكنه يحتاج تسجيل دخول أولاً.',
      supportsAutoConnect: descriptor.supportsAutoConnect,
    };
  }

  public scanAll(options?: { probeVersion?: boolean }): ScannedAgentInfo[] {
    return LOCAL_AGENT_DESCRIPTORS.map((desc) => this.scanAgent(desc, options));
  }

  public executeAgentCommand(
    agentId: LocalCliAgentId,
    args: readonly string[],
    options?: { stdinText?: string; timeoutMs?: number },
  ): CommandRunnerResult {
    const descriptor = LOCAL_AGENT_DESCRIPTORS.find((d) => d.id === agentId);
    if (!descriptor) {
      return { ok: false, stdout: '', stderr: `Unknown agent: ${agentId}`, exitCode: 1 };
    }
    const scan = this.scanAgent(descriptor, { probeVersion: false });
    if (!scan.installed || !scan.executablePath) {
      return { ok: false, stdout: '', stderr: `Agent not installed: ${agentId}`, exitCode: 1 };
    }
    const sanitizedEnv = sanitizeSubprocessEnv(this.env, descriptor.authEnvKeys);
    return this.runCmd(scan.executablePath, args, {
      env: sanitizedEnv,
      stdinText: options?.stdinText,
      timeoutMs: options?.timeoutMs,
    });
  }
}

export class CliAgentProviderAdapter implements NexPilotProviderAdapter {
  public readonly id: LocalCliAgentId;
  public readonly displayName: string;
  public readonly displayNameAr: string;
  public readonly kind: NexPilotProviderKind;
  private readonly descriptor: AgentDescriptor;
  private readonly scanner: LocalAgentScanner;

  public constructor(descriptor: AgentDescriptor, scanner: LocalAgentScanner) {
    this.descriptor = descriptor;
    this.scanner = scanner;
    this.id = descriptor.id;
    this.displayName = descriptor.displayName;
    this.displayNameAr = descriptor.displayNameAr;
    this.kind = descriptor.kind;
  }

  public detect(): NexPilotProviderDetection {
    const info = this.scanner.scanAgent(this.descriptor);
    return {
      installed: info.installed,
      executablePath: info.executablePath,
      version: info.version,
      configPaths: info.configPaths,
    };
  }

  public checkAuthStatus() {
    const info = this.scanner.scanAgent(this.descriptor, { probeVersion: false });
    return {
      status: info.status,
      details: info.authDetails,
      detailsAr: info.authDetailsAr,
      configExists: info.configPaths.some((p) => fs.existsSync(p)),
    };
  }

  public runTurn(request: NexPilotTurnRequest): Promise<NexPilotTurnResult> {
    const start = Date.now();
    // Pass prompt via stdin (never raw CLI argv) to eliminate shell-shim argument injection
    const res = this.scanner.executeAgentCommand(this.id, ['-p'], {
      stdinText: request.prompt,
      timeoutMs: request.timeoutMs ?? 15000,
    });
    return Promise.resolve({
      ok: res.ok,
      outputText: res.stdout.trim(),
      providerId: this.id,
      error: res.ok ? undefined : res.stderr || 'CLI execution failed',
      latencyMs: Date.now() - start,
    });
  }
}

export function createDefaultProviderRegistry(scanner?: LocalAgentScanner): NexPilotProviderRegistry {
  const effectiveScanner = scanner ?? new LocalAgentScanner();
  const cliAdapters = LOCAL_AGENT_DESCRIPTORS.map(
    (desc) => new CliAgentProviderAdapter(desc, effectiveScanner),
  );
  return new NexPilotProviderRegistry([...cliAdapters, new LocalTrainedModelAdapter()]);
}
