import type { PluginModule } from '#sdk';
import { serveContent, signedUrl } from './content.ts';
import { abortUpload, beginUpload, completeUpload, sweepUploads, writeChunk } from './uploads.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  beginUpload,
  writeChunk,
  completeUpload,
  abortUpload,
  sweepUploads,
  signedUrl,
  serveContent,
};
