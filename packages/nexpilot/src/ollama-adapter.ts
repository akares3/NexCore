import fs from 'node:fs';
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
  type AgentDescriptor,
} from './local-agent-scanner.js';

export interface OllamaProviderAdapterOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  defaultModel?: string;
  defaultTimeoutMs?: number;
  scanner?: LocalAgentScanner;
  pathExists?: (targetPath: string) => boolean;
}

interface OllamaTagEntry {
  name?: unknown;
  model?: unknown;
  details?: {
    family?: unknown;
    families?: unknown;
  };
}

interface OllamaChatChunk {
  message?: {
    role?: unknown;
    content?: unknown;
  };
  response?: unknown;
  done?: unknown;
  error?: unknown;
}

const EMBEDDING_MODEL_RE = /embed|(?:^|[/:-])bge-|minilm/i;

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

function getOllamaDescriptor(): AgentDescriptor {
  const found = LOCAL_AGENT_DESCRIPTORS.find((desc) => desc.id === 'ollama');
  if (!found) {
    throw new Error('Ollama descriptor missing from LOCAL_AGENT_DESCRIPTORS');
  }
  return found;
}

function isEmbeddingModel(entry: OllamaTagEntry, name: string): boolean {
  const details = entry.details;
  const families: string[] = [];
  if (typeof details?.family === 'string') {
    families.push(details.family);
  }
  if (Array.isArray(details?.families)) {
    for (const fam of details.families) {
      if (typeof fam === 'string') {
        families.push(fam);
      }
    }
  }
  if (families.some((fam) => /bert$/i.test(fam))) {
    return true;
  }
  return families.length === 0 && EMBEDDING_MODEL_RE.test(name);
}

function createLinkedAbortController(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { controller: AbortController; cleanup: () => void; isTimedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`TIMEOUT: Ollama exceeded ${timeoutMs}ms`));
  }, Math.max(100, timeoutMs));
  timer.unref?.();

  return {
    controller,
    isTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

/**
 * Clean-room local Ollama HTTP adapter (`/api/tags` + NDJSON `/api/chat` streaming).
 * Offline-safe, injectable `fetchImpl`, zero external SDK dependencies.
 */
export class OllamaProviderAdapter implements NexPilotProviderAdapter {
  public readonly id = 'ollama' as const;
  public readonly displayName: string;
  public readonly displayNameAr: string;
  public readonly kind: NexPilotProviderKind = 'local_llm';
  public readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultModel?: string;
  private readonly defaultTimeoutMs: number;
  private readonly descriptor: AgentDescriptor;
  private readonly scanner: LocalAgentScanner;
  private readonly pathExists: (targetPath: string) => boolean;

  public constructor(options?: OllamaProviderAdapterOptions) {
    this.descriptor = getOllamaDescriptor();
    this.displayName = this.descriptor.displayName;
    this.displayNameAr = this.descriptor.displayNameAr;
    const rawBaseUrl =
      options?.baseUrl ?? process.env['NEXCORE_OLLAMA_URL'] ?? 'http://127.0.0.1:11434';
    this.baseUrl = normalizeBaseUrl(rawBaseUrl);
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.defaultModel = options?.defaultModel?.trim() || undefined;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 60_000;
    this.pathExists = options?.pathExists ?? ((target) => fs.existsSync(target));
    this.scanner =
      options?.scanner ??
      new LocalAgentScanner({
        pathExists: this.pathExists,
      });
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

  public async listModels(): Promise<NexPilotModelDescriptor[]> {
    const { controller, cleanup } = createLinkedAbortController(3000);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) {
        return [];
      }
      const payload = (await response.json()) as { models?: unknown };
      if (!Array.isArray(payload?.models)) {
        return [];
      }

      const seen = new Set<string>();
      const descriptors: NexPilotModelDescriptor[] = [];

      for (const rawEntry of payload.models) {
        if (!rawEntry || typeof rawEntry !== 'object') {
          continue;
        }
        const entry = rawEntry as OllamaTagEntry;
        const nameRaw =
          typeof entry.name === 'string' && entry.name.trim()
            ? entry.name.trim()
            : typeof entry.model === 'string' && entry.model.trim()
              ? entry.model.trim()
              : '';
        if (!nameRaw || seen.has(nameRaw) || isEmbeddingModel(entry, nameRaw)) {
          continue;
        }
        seen.add(nameRaw);
        descriptors.push({
          id: nameRaw,
          name: nameRaw,
          providerId: 'ollama',
          isDefault: descriptors.length === 0,
        });
      }

      return descriptors;
    } catch {
      return [];
    } finally {
      cleanup();
    }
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

    let selectedModel = request.model?.trim() || this.defaultModel;
    if (!selectedModel) {
      const available = await this.listModels();
      selectedModel = available[0]?.id;
    }
    if (!selectedModel) {
      return {
        ok: false,
        outputText: '',
        providerId: this.id,
        error: 'OLLAMA_UNAVAILABLE_OR_NO_MODELS: Ollama server is unreachable or has no pulled chat models',
        latencyMs: Date.now() - start,
      };
    }

    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (request.systemPrompt?.trim()) {
      messages.push({ role: 'system', content: request.systemPrompt.trim() });
    }
    messages.push({ role: 'user', content: request.prompt });

    const timeoutMs = Math.max(100, request.timeoutMs ?? this.defaultTimeoutMs);
    const { controller, cleanup, isTimedOut } = createLinkedAbortController(timeoutMs, request.signal);

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson, application/json',
        },
        body: JSON.stringify({
          model: selectedModel,
          messages,
          stream: true,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        return {
          ok: false,
          outputText: '',
          providerId: this.id,
          error: `OLLAMA_HTTP_${response.status}: ${errBody.trim() || response.statusText || 'Request failed'}`,
          latencyMs: Date.now() - start,
        };
      }

      let outputText = '';
      let streamError: string | undefined;

      const processLine = (rawLine: string): void => {
        const trimmed = rawLine.trim();
        if (!trimmed) {
          return;
        }
        let parsed: OllamaChatChunk;
        try {
          parsed = JSON.parse(trimmed) as OllamaChatChunk;
        } catch {
          return;
        }
        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          streamError = parsed.error.trim();
          return;
        }
        const delta =
          typeof parsed.message?.content === 'string'
            ? parsed.message.content
            : typeof parsed.response === 'string'
              ? parsed.response
              : '';
        if (delta) {
          outputText += delta;
          request.onDelta?.(delta);
        }
      };

      if (response.body) {
        const bodyStream = response.body as ReadableStream<Uint8Array>;
        const reader = bodyStream.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const readResult = await reader.read();
          if (readResult.done) {
            break;
          }
          const chunkValue: Uint8Array | undefined = readResult.value;
          if (chunkValue) {
            buffer += decoder.decode(chunkValue, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              processLine(line);
            }
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          processLine(buffer);
        }
      } else {
        const fullText = await response.text();
        for (const line of fullText.split(/\r?\n/)) {
          processLine(line);
        }
      }

      if (streamError) {
        return {
          ok: false,
          outputText: outputText.trim(),
          providerId: this.id,
          error: `OLLAMA_STREAM_ERROR: ${streamError}`,
          latencyMs: Date.now() - start,
        };
      }

      return {
        ok: true,
        outputText: outputText.trim(),
        providerId: this.id,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const errorMsg = isTimedOut()
        ? `TIMEOUT: Ollama exceeded ${timeoutMs}ms`
        : request.signal?.aborted
          ? 'ABORTED: Ollama turn cancelled'
          : err instanceof Error
            ? `OLLAMA_CONNECTION_ERROR: ${err.message}`
            : `OLLAMA_CONNECTION_ERROR: ${String(err)}`;
      return {
        ok: false,
        outputText: '',
        providerId: this.id,
        error: errorMsg,
        latencyMs: Date.now() - start,
      };
    } finally {
      cleanup();
    }
  }
}
