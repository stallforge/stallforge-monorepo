import type { ApiClient } from '../../lib/api.ts';
import type { Confirm, Review } from './model.ts';

export type InstallAnswer = {
  plugin: string;
  version: string;
  state: string;
  configure: { plugin: string; has_settings: boolean };
  installed: { name: string; version: string }[];
  restart?: boolean;
};

export async function getReview(
  api: ApiClient,
  registryId: string,
  name: string,
  version: string,
  signal: AbortSignal,
): Promise<Review> {
  const path = `/api/registry/review/${encodeURIComponent(registryId)}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;
  return api.get<Review>(path, { signal });
}

export async function getUpgradeReview(api: ApiClient, name: string, signal: AbortSignal): Promise<Review> {
  return api.get<Review>(`/api/registry/upgrade/${encodeURIComponent(name)}`, { signal });
}

export async function install(
  api: ApiClient,
  body: { registry_id: string; name: string; version: string; confirm: Confirm },
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<InstallAnswer> {
  return api.post<InstallAnswer>('/api/registry/install', body, { idempotencyKey, signal });
}

export async function upgrade(
  api: ApiClient,
  body: { name: string; version: string; registry_id: string; confirm: Confirm },
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<InstallAnswer> {
  return api.post<InstallAnswer>('/api/registry/upgrade', body, { idempotencyKey, signal });
}

export async function checkUpload(api: ApiClient, fileBase64: string, signal?: AbortSignal): Promise<Review> {
  return api.post<Review>('/api/registry/upload/check', { file_base64: fileBase64 }, { signal });
}

export async function installUpload(
  api: ApiClient,
  body: { file_base64: string; confirm: Confirm },
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<InstallAnswer> {
  // Upload confirm schema allows capabilities, network_domains and unreviewed only.
  const confirm = {
    capabilities: body.confirm.capabilities,
    network_domains: body.confirm.network_domains,
    unreviewed: body.confirm.unreviewed,
  };
  return api.post<InstallAnswer>(
    '/api/registry/upload/install',
    { file_base64: body.file_base64, confirm },
    { idempotencyKey, signal },
  );
}

export function idempotencyKey(): string {
  return crypto.randomUUID();
}
