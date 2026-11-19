import type {
  ContextBridgeLike,
  IpcActionInvokeRequest,
  IpcRendererLike,
} from './electron-types.js';

export const NEXCORE_IPC_ACTION_CHANNEL = 'nexcore:action:execute';

/**
 * Exposes the minimal read/execute IPC bridge to the renderer under contextIsolation.
 */
export function registerPreloadBridge(
  contextBridge: ContextBridgeLike,
  ipcRenderer: IpcRendererLike,
): void {
  contextBridge.exposeInMainWorld('nexcoreBridge', {
    invokeAction: (request: IpcActionInvokeRequest): Promise<unknown> =>
      ipcRenderer.invoke(NEXCORE_IPC_ACTION_CHANNEL, request),
  });
}
