import {
  getMaskedDirectApiConfig,
  readDecryptedDirectApiConfig,
  type DirectApiDecryptedConfig,
} from '@nexcore/plugin-harness';
import type {
  NexPilotAuthCheck,
  NexPilotModelDescriptor,
  NexPilotProviderAdapter,
  NexPilotProviderDetection,
  NexPilotTurnRequest,
  NexPilotTurnResult,
} from './provider-adapter.js';

export type DirectApiFetchFn = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export interface OpenAiCompatibleAdapterOptions {
  nexcoreHome?: string;
  configOverride?: DirectApiDecryptedConfig | null;
  fetchImpl?: DirectApiFetchFn;
  defaultTimeoutMs?: number;
}

/**
 * Clean-room OpenAI-compatible HTTP client reading AES-256-GCM encrypted credentials
 * stored strictly outside SQLite via `@nexcore/plugin-harness`.
 */
export class OpenAiCompatibleProviderAdapter implements NexPilotProviderAdapter {
  public readonly id = 'direct-api' as const;
  public readonly displayName = 'Direct HTTP API (OpenAI-Compatible)';
  public readonly displayNameAr = 'واجهة API المباشرة';
  public readonly kind = 'direct_http_api' as const;
  private readonly nexcoreHome?: string;
  private readonly configOverride?: DirectApiDecryptedConfig | null;
  private readonly fetchImpl: DirectApiFetchFn;
  private readonly defaultTimeoutMs: number;

  public constructor(options?: OpenAiCompatibleAdapterOptions) {
    this.nexcoreHome = options?.nexcoreHome;
    this.configOverride = options?.configOverride;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 45_000;
    this.fetchImpl =
      options?.fetchImpl ??
      (async (url, init) => {
        const res = await fetch(url, init);
        return {
          ok: res.ok,
          status: res.status,
          text: () => res.text(),
        };
      });
  }

  private resolveConfig(): DirectApiDecryptedConfig | null {
    if (this.configOverride !== undefined) {
      return this.configOverride;
    }
    return readDecryptedDirectApiConfig(this.nexcoreHome);
  }

  public detect(): NexPilotProviderDetection {
    const masked = this.configOverride
      ? { configured: true, model: this.configOverride.model }
      : getMaskedDirectApiConfig(this.nexcoreHome);
    return {
      installed: masked.configured,
      executablePath: null,
      version: masked.configured ? masked.model : undefined,
      configPaths: [],
    };
  }

  public checkAuthStatus(): NexPilotAuthCheck {
    const masked = this.configOverride
      ? { configured: true, base_url: this.configOverride.base_url }
      : getMaskedDirectApiConfig(this.nexcoreHome);
    if (!masked.configured) {
      return {
        status: 'needs_login',
        details: 'Owner has not configured a Direct HTTP API key yet.',
        detailsAr: 'لم يقم المالك بإعداد مفتاح API المباشر بعد.',
        configExists: false,
      };
    }
    return {
      status: 'ready',
      details: `Configured OpenAI-compatible endpoint (${masked.base_url}).`,
      detailsAr: 'مفتاح API المباشر مُعد ومشفر خارج قاعدة البيانات.',
      configExists: true,
    };
  }

  public listModels(): NexPilotModelDescriptor[] {
    const masked = this.configOverride
      ? { configured: true, model: this.configOverride.model, provider_label: this.configOverride.provider_label }
      : getMaskedDirectApiConfig(this.nexcoreHome);
    if (!masked.configured || !masked.model) {
      return [];
    }
    return [
      {
        id: masked.model,
        name: `${masked.model} (${masked.provider_label})`,
        providerId: 'direct-api',
        isDefault: true,
      },
    ];
  }

  public async runTurn(request: NexPilotTurnRequest): Promise<NexPilotTurnResult> {
    const start = Date.now();
    if (request.signal?.aborted) {
      return {
        ok: false,
        outputText: '',
        providerId: 'direct-api',
        error: 'ABORTED: request cancelled',
        latencyMs: 0,
      };
    }

    const cfg = this.resolveConfig();
    if (!cfg || !cfg.configured || !cfg.api_key) {
      return {
        ok: false,
        outputText: '',
        providerId: 'direct-api',
        error: 'DIRECT_API_NOT_CONFIGURED: configure Direct HTTP API key in Owner settings',
        latencyMs: Date.now() - start,
      };
    }

    const model = request.model?.trim() || cfg.model;
    const baseUrl = cfg.base_url.replace(/\/+$/, '');
    const endpoint = baseUrl.endsWith('/chat/completions')
      ? baseUrl
      : `${baseUrl}/chat/completions`;

    const controller = new AbortController();
    const timeoutMs = Math.max(250, request.timeoutMs ?? this.defaultTimeoutMs);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    const onExternalAbort = (): void => controller.abort();
    request.signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
      if (request.systemPrompt?.trim()) {
        messages.push({ role: 'system', content: request.systemPrompt.trim() });
      }
      messages.push({ role: 'user', content: request.prompt });

      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.api_key}`,
        },
        body: JSON.stringify({
          model,
          messages,
          stream: false,
        }),
        signal: controller.signal,
      });

      const bodyText = await response.text();
      if (!response.ok) {
        return {
          ok: false,
          outputText: '',
          providerId: 'direct-api',
          error: `DIRECT_API_HTTP_${response.status}: upstream provider rejected request`,
          latencyMs: Date.now() - start,
        };
      }

      const parsed = JSON.parse(bodyText) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = parsed.choices?.[0]?.message?.content?.trim() ?? '';
      return {
        ok: content.length > 0,
        outputText: content,
        providerId: 'direct-api',
        error: content.length > 0 ? undefined : 'DIRECT_API_EMPTY_RESPONSE',
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const message =
        err instanceof Error && err.name === 'AbortError'
          ? `TIMEOUT: Direct HTTP API exceeded ${timeoutMs}ms`
          : 'DIRECT_API_NETWORK_ERROR: failed to reach configured endpoint';
      return {
        ok: false,
        outputText: '',
        providerId: 'direct-api',
        error: message,
        latencyMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
