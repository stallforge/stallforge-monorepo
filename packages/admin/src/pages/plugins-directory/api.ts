import type { ApiClient } from '../../lib/api.ts';
import type { DirectoryEntry, RegistryState } from './model.ts';

export type DirectoryRegistry = {
  id: string;
  kind: 'official' | 'added' | string;
  enabled: boolean;
  name?: string;
  state: RegistryState;
};

export type DirectoryAnswer = {
  entries: DirectoryEntry[];
  registries: DirectoryRegistry[];
};

export async function loadDirectory(api: ApiClient, signal: AbortSignal): Promise<DirectoryAnswer> {
  const body = await api.get<DirectoryAnswer>('/api/registry/directory', { signal });
  return {
    entries: body.entries ?? [],
    registries: body.registries ?? [],
  };
}

export async function refreshRegistry(api: ApiClient, id: string, signal?: AbortSignal): Promise<unknown> {
  return api.post(`/api/registries/${encodeURIComponent(id)}/refresh`, undefined, {
    idempotencyKey: crypto.randomUUID(),
    signal,
  });
}
