import type { ApiClient } from '../../lib/api.ts';
import type { RegistryRow } from './model.ts';

export type RegistriesAnswer = { registries: RegistryRow[] };

export type PreviewAnswer = {
  ok: boolean;
  reason?: string;
  fingerprint: string;
  index_version?: number;
  plugin_count?: number;
};

function idempotencyKey(): string {
  return crypto.randomUUID();
}

export async function listRegistries(api: ApiClient, signal: AbortSignal): Promise<RegistriesAnswer> {
  const body = await api.get<RegistriesAnswer>('/api/registries', { signal });
  return { registries: body.registries ?? [] };
}

export async function previewRegistry(
  api: ApiClient,
  body: { url: string; root_public_key: string; root_key_id: string },
  signal?: AbortSignal,
): Promise<PreviewAnswer> {
  return api.post<PreviewAnswer>('/api/registries/fingerprint', body, { signal });
}

export async function addRegistry(
  api: ApiClient,
  body: {
    name: string;
    url: string;
    root_public_key: string;
    root_key_id: string;
    confirm_fingerprint: string;
  },
  signal?: AbortSignal,
): Promise<RegistryRow> {
  return api.post<RegistryRow>('/api/registries', body, { idempotencyKey: idempotencyKey(), signal });
}

export async function updateRegistry(
  api: ApiClient,
  id: string,
  body: { enabled?: boolean; url?: string; name?: string },
  signal?: AbortSignal,
): Promise<RegistryRow> {
  return api.patch<RegistryRow>(`/api/registries/${encodeURIComponent(id)}`, body, {
    idempotencyKey: idempotencyKey(),
    signal,
  });
}

export async function removeRegistry(api: ApiClient, id: string, signal?: AbortSignal): Promise<unknown> {
  return api.delete(`/api/registries/${encodeURIComponent(id)}`, {
    idempotencyKey: idempotencyKey(),
    signal,
  });
}

export async function refreshRegistry(api: ApiClient, id: string, signal?: AbortSignal): Promise<unknown> {
  return api.post(`/api/registries/${encodeURIComponent(id)}/refresh`, undefined, {
    idempotencyKey: idempotencyKey(),
    signal,
  });
}
