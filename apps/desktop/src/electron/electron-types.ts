export interface IpcActionInvokeRequest {
  action: string;
  payload: Record<string, unknown>;
  actorId?: string | null;
  deviceId?: string | null;
  idempotencyKey?: string;
  dryRun?: boolean;
  reason?: string | null;
  overrideByUserId?: string | null;
}

export interface IpcMainLike {
  handle(
    channel: string,
    listener: (_event: unknown, request: IpcActionInvokeRequest) => unknown,
  ): void;
}

export interface IpcRendererLike {
  invoke(channel: string, request: IpcActionInvokeRequest): Promise<unknown>;
}

export interface ContextBridgeLike {
  exposeInMainWorld(apiKey: string, api: Record<string, unknown>): void;
}

export interface BrowserWindowLike {
  loadFile(filePath: string): Promise<void>;
}
