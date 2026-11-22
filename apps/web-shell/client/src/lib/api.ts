import type { AuthUser, BootstrapData } from './types';

export interface ApiEnvelope {
  ok: boolean;
  error?: string;
}

async function parseJsonResponse<T extends ApiEnvelope>(res: Response): Promise<T> {
  const json = (await res.json()) as T;
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
  return json;
}

export async function apiGet<T extends ApiEnvelope>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  return parseJsonResponse<T>(res);
}

export async function apiPost<T extends ApiEnvelope>(
  url: string,
  body: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<T>(res);
}

export async function apiPut<T extends ApiEnvelope>(
  url: string,
  body: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<T>(res);
}

export async function loginWithPin(params: {
  pinCode: string;
  userId?: string;
  branchId?: string;
}): Promise<AuthUser> {
  const json = await apiPost<{ ok: boolean; error?: string; user: AuthUser }>('/api/auth/login', {
    pin_code: params.pinCode,
    user_id: params.userId,
    branch_id: params.branchId,
  });
  return json.user;
}

export async function fetchBootstrap(branchId: string): Promise<BootstrapData> {
  const json = await apiGet<{ ok: boolean; error?: string; data: BootstrapData }>(
    `/api/bootstrap?branch_id=${encodeURIComponent(branchId)}`,
  );
  return json.data;
}

export async function callKernelAction<T>(params: {
  action: string;
  payload: Record<string, unknown>;
  actorId: string;
  deviceId: string;
  overrideByUserId?: string;
  managerPin?: string;
  reason?: string;
}): Promise<T> {
  const json = await apiPost<{ ok: boolean; error?: string; result: { data: T } }>('/api/action', {
    action: params.action,
    payload: params.payload,
    actor_id: params.actorId,
    device_id: params.deviceId,
    override_by_user_id: params.overrideByUserId,
    manager_pin: params.managerPin,
    reason: params.reason,
  });
  return json.result.data;
}
