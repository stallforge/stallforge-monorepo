import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as SdkRuntime from '#sdk';

const mediaDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fileLocalDir = path.resolve(mediaDir, '../file-local');

export const SIGNING_KEY = 'test-media-signing-key-not-a-secret';

type LoadResult = { state: string; errors: string[]; plugin?: { name: string } };
type Host = {
  setSetting(plugin: string, key: string, value: unknown): void;
  setSecret(plugin: string, key: string, value: unknown): void;
  callRoute(
    plugin: string,
    request: Record<string, unknown>,
  ): Promise<{ status: number; headers?: Record<string, string>; body: unknown }>;
};
type SdkLoad = {
  createHost: () => Host;
  createLoopbackTransport: (host: Host) => unknown;
  loadPlugin: (input: {
    dir: string;
    host: Host;
    transport: unknown;
    scanProfile?: string;
    allowRelative?: boolean;
  }) => Promise<LoadResult>;
  unloadPlugin: (entry: LoadResult, host: Host) => Promise<unknown>;
};

const { createHost, createLoopbackTransport, loadPlugin, unloadPlugin } = SdkRuntime as unknown as SdkLoad;

export type MediaHost = {
  host: Host;
  call: (
    method: string,
    pathName: string,
    params?: Record<string, string>,
    body?: unknown,
    query?: Record<string, string | number | boolean | null>,
  ) => Promise<{ status: number; headers: Record<string, string>; body: unknown }>;
  loadExtra: (dir: string, options?: { scanProfile?: string }) => Promise<LoadResult>;
  unload: (name: string) => Promise<void>;
  close: () => Promise<void>;
};

export function pngBytes(width = 1, height = 1): Buffer {
  const buffer = Buffer.alloc(33);
  buffer.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer[24] = 8;
  buffer[25] = 2;
  return buffer;
}

export function pdfBytes(): Buffer {
  return Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
}

export function svgBytes(): Buffer {
  return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
}

export async function mediaHost(options: { setSigningKey?: boolean } = {}): Promise<MediaHost> {
  const setSigningKey = options.setSigningKey !== false;
  const root = await mkdtemp(path.join(tmpdir(), 'media-file-local-'));
  const host = createHost();
  const transport = createLoopbackTransport(host);
  const loaded: LoadResult[] = [];

  const fileLocal = await loadPlugin({
    dir: fileLocalDir,
    host,
    transport,
    scanProfile: 'storage',
    allowRelative: true,
  });
  if (fileLocal.state !== 'active') {
    await rm(root, { recursive: true, force: true });
    throw new Error(`file-local failed to load: ${fileLocal.errors.join('; ')}`);
  }
  loaded.push(fileLocal);
  host.setSetting('file-local', 'root', root);

  const media = await loadPlugin({
    dir: mediaDir,
    host,
    transport,
    allowRelative: true,
  });
  if (media.state !== 'active') {
    for (const item of loaded) await unloadPlugin(item, host).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
    throw new Error(`media failed to load: ${media.errors.join('; ')}`);
  }
  loaded.push(media);
  if (setSigningKey) host.setSecret('media', 'signing_key', SIGNING_KEY);

  const call: MediaHost['call'] = async (method, pathName, params = {}, body = null, query = {}) => {
    const answer = await host.callRoute('media', {
      method,
      path: pathName,
      params,
      query,
      headers: {},
      body,
    });
    return {
      status: answer.status,
      headers: (answer.headers ?? {}) as Record<string, string>,
      body: answer.body,
    };
  };

  return {
    host,
    call,
    async loadExtra(dir, options = {}) {
      const result = await loadPlugin({
        dir,
        host,
        transport,
        allowRelative: true,
        ...(options.scanProfile !== undefined ? { scanProfile: options.scanProfile } : {}),
      });
      if (result.state !== 'active') {
        throw new Error(`extra plugin failed to load: ${result.errors.join('; ')}`);
      }
      loaded.push(result);
      return result;
    },
    async unload(name) {
      const index = loaded.findIndex((item) => item.plugin?.name === name);
      if (index < 0) return;
      const [entry] = loaded.splice(index, 1);
      await unloadPlugin(entry, host);
    },
    async close() {
      for (const item of [...loaded].reverse()) {
        await unloadPlugin(item, host).catch(() => undefined);
      }
      await rm(root, { recursive: true, force: true });
    },
  };
}

export async function uploadPng(
  call: MediaHost['call'],
  { isPrivate = true, bytes = pngBytes(1, 1) }: { isPrivate?: boolean; bytes?: Buffer } = {},
) {
  const begun = await call('POST', '/uploads', {}, { is_private: isPrivate });
  if (begun.status !== 201) throw new Error(`begin failed: ${JSON.stringify(begun.body)}`);
  const uploadId = (begun.body as { upload_id: string }).upload_id;
  const chunk = await call(
    'POST',
    `/uploads/${uploadId}/chunks`,
    { id: uploadId },
    { offset: 0, content_base64: bytes.toString('base64') },
  );
  if (chunk.status !== 200) throw new Error(`chunk failed: ${JSON.stringify(chunk.body)}`);
  const done = await call('POST', `/uploads/${uploadId}/complete`, { id: uploadId }, {});
  if (done.status !== 201) throw new Error(`complete failed: ${JSON.stringify(done.body)}`);
  return { uploadId, asset: done.body as Record<string, unknown>, bytes };
}
