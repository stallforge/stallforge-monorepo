import type { ApiClient } from '../../lib/api.ts';
import type { InstallItem, NoticeInfo, PluginListItem } from './model.ts';

export type UnreviewedSetting = {
  setting_on: boolean;
  node_ok: boolean;
  available: boolean;
  reason: string | null;
  node_version?: string;
};

export type InstalledAnswer = {
  plugins: InstallItem[];
  restart: {
    recommended: boolean;
    reasons: string[];
    old_versions: number;
  };
};

export type PluginsAnswer = {
  plugins: PluginListItem[];
  restart_recommended?: boolean;
  reasons?: string[];
};

export type NoticesAnswer = {
  notices: NoticeInfo[];
};

export type LoadedInstalled = {
  plugins: PluginListItem[];
  installs: InstallItem[];
  notices: NoticeInfo[];
  restart: InstalledAnswer['restart'];
};

export async function loadInstalled(api: ApiClient, signal: AbortSignal): Promise<LoadedInstalled> {
  const [pluginsBody, installedBody, noticesBody] = await Promise.all([
    api.get<PluginsAnswer>('/api/plugins', { signal }),
    api.get<InstalledAnswer>('/api/registry/installed', { signal }),
    api.get<NoticesAnswer>('/api/registry/notices', { signal }).catch((error: { status?: number }) => {
      if (error?.status === 403) return { notices: [] as NoticeInfo[] };
      throw error;
    }),
  ]);
  return {
    plugins: pluginsBody.plugins ?? [],
    installs: installedBody.plugins ?? [],
    notices: noticesBody.notices ?? [],
    restart: {
      recommended: installedBody.restart?.recommended === true,
      reasons: installedBody.restart?.reasons ?? [],
      old_versions: Number(installedBody.restart?.old_versions ?? 0),
    },
  };
}

export async function loadUnreviewedSetting(api: ApiClient, signal: AbortSignal): Promise<UnreviewedSetting | null> {
  try {
    return await api.get<UnreviewedSetting>('/api/plugins/unreviewed-setting', { signal });
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error && (error as { status: number }).status === 403) {
      return null;
    }
    throw error;
  }
}

function idempotencyKey(): string {
  return crypto.randomUUID();
}

export async function setActive(api: ApiClient, name: string, on: boolean, signal?: AbortSignal): Promise<unknown> {
  const path = on
    ? `/api/plugins/${encodeURIComponent(name)}/activate`
    : `/api/plugins/${encodeURIComponent(name)}/deactivate`;
  // Activate/deactivate routes refuse a body.
  return api.post(path, undefined, { idempotencyKey: idempotencyKey(), signal });
}

export async function detach(api: ApiClient, name: string, signal?: AbortSignal): Promise<unknown> {
  return api.post('/api/registry/detach', { name }, { idempotencyKey: idempotencyKey(), signal });
}

export async function attach(
  api: ApiClient,
  name: string,
  confirm: { unreviewed?: boolean } | undefined,
  signal?: AbortSignal,
): Promise<unknown> {
  return api.post(
    '/api/registry/attach',
    { name, ...(confirm === undefined ? {} : { confirm }) },
    { idempotencyKey: idempotencyKey(), signal },
  );
}

export async function removeData(
  api: ApiClient,
  name: string,
  confirmName: string,
  signal?: AbortSignal,
): Promise<unknown> {
  return api.post(
    '/api/registry/remove-data',
    { name, confirm_name: confirmName },
    { idempotencyKey: idempotencyKey(), signal },
  );
}
