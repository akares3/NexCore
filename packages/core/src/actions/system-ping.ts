import { defineAction } from '../define-action.js';

export interface SystemPingInput {
  message?: string;
}

export interface SystemPingOutput {
  pong: true;
  message: string;
  timestamp: string;
}

function parseSystemPingInput(raw: unknown): SystemPingInput {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('system.ping input must be an object');
  }
  const record = raw as Record<string, unknown>;
  const message = record['message'];
  if (message !== undefined && typeof message !== 'string') {
    throw new Error('system.ping.message must be a string when provided');
  }
  return message !== undefined ? { message } : {};
}

export const systemPingAction = defineAction<SystemPingInput, SystemPingOutput>({
  name: 'system.ping',
  module: 'core',
  permissionCode: 'system.ping.exec',
  description: 'Executes a system health ping through defineAction with audit and idempotency support.',
  supportsIdempotency: true,
  supportsDryRun: true,
  isWrite: false,
  entityType: 'system',
  validate: parseSystemPingInput,
  getEntityId: () => 'system_ping',
  handler: (_ctx, input) => ({
    pong: true,
    message: input.message ?? 'pong',
    timestamp: new Date().toISOString(),
  }),
});
