export type LocalCliAgentId =
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'opencode'
  | 'agy'
  | 'ollama';

export type NexPilotAgentId = LocalCliAgentId | 'local-trained-model' | 'direct-api';

export type NexPilotProviderKind = 'cli_agent' | 'local_llm' | 'local_trained_model' | 'direct_http_api';

export type NexPilotAgentStatus = 'ready' | 'needs_login' | 'not_installed';

export interface NexPilotProviderDetection {
  installed: boolean;
  executablePath: string | null;
  version?: string;
  configPaths: string[];
}

export interface NexPilotAuthCheck {
  status: NexPilotAgentStatus;
  details: string;
  detailsAr: string;
  configExists: boolean;
}

export interface NexPilotTurnRequest {
  prompt: string;
  systemPrompt?: string;
  branchId?: string;
  timeoutMs?: number;
  model?: string;
  signal?: AbortSignal;
}

export interface NexPilotTurnResult {
  ok: boolean;
  outputText: string;
  providerId: NexPilotAgentId;
  error?: string;
  latencyMs: number;
}

export interface NexPilotModelDescriptor {
  id: string;
  name: string;
  providerId: NexPilotAgentId;
  isDefault?: boolean;
}

export interface NexPilotStreamChunk {
  type: 'delta' | 'proposal' | 'done' | 'error';
  text?: string;
  error?: string;
}

/**
 * Unified provider contract for NexPilot AI backends (local CLIs, Ollama, and Phase 12 trained models).
 * Clean-room TypeScript design inspired by t3code (MIT).
 */
export interface NexPilotProviderAdapter {
  readonly id: NexPilotAgentId;
  readonly displayName: string;
  readonly displayNameAr: string;
  readonly kind: NexPilotProviderKind;
  detect(): NexPilotProviderDetection;
  checkAuthStatus(): NexPilotAuthCheck;
  runTurn(request: NexPilotTurnRequest): Promise<NexPilotTurnResult>;
  listModels?(): Promise<NexPilotModelDescriptor[]> | NexPilotModelDescriptor[];
  streamTurn?(
    request: NexPilotTurnRequest & {
      model?: string;
      onDelta?: (chunk: string) => void;
    },
  ): Promise<NexPilotTurnResult>;
}

/**
 * Phase 12 reserved slot for a locally trained domain model adapter (e.g., LoRA/Ollama fine-tuned weights).
 * Kept cleanly inactive during Phase 9 so post-launch local training plugs in without core refactors.
 */
export class LocalTrainedModelAdapter implements NexPilotProviderAdapter {
  public readonly id = 'local-trained-model' as const;
  public readonly displayName = 'NexPilot Local Trained Model (Phase 12 Reserved)';
  public readonly displayNameAr = 'نموذج محلي مدرّب (محجوز للمرحلة 12)';
  public readonly kind = 'local_trained_model' as const;

  public detect(): NexPilotProviderDetection {
    return {
      installed: false,
      executablePath: null,
      configPaths: [],
    };
  }

  public checkAuthStatus(): NexPilotAuthCheck {
    return {
      status: 'not_installed',
      details: 'Reserved adapter slot for Phase 12 fine-tuned local model inference.',
      detailsAr: 'فتحة محجوزة لتشغيل نموذج محلي مخصص في المرحلة 12.',
      configExists: false,
    };
  }

  public runTurn(): Promise<NexPilotTurnResult> {
    return Promise.resolve({
      ok: false,
      outputText: '',
      providerId: this.id,
      error: 'PHASE_12_RESERVED_SLOT: local-trained-model is not active yet',
      latencyMs: 0,
    });
  }
}

export class NexPilotProviderRegistry {
  private readonly adapters = new Map<NexPilotAgentId, NexPilotProviderAdapter>();

  public constructor(initialAdapters: readonly NexPilotProviderAdapter[] = []) {
    for (const adapter of initialAdapters) {
      this.register(adapter);
    }
    if (!this.adapters.has('local-trained-model')) {
      this.adapters.set('local-trained-model', new LocalTrainedModelAdapter());
    }
  }

  public register(adapter: NexPilotProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  public get(id: NexPilotAgentId): NexPilotProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  public list(): NexPilotProviderAdapter[] {
    return Array.from(this.adapters.values());
  }
}
