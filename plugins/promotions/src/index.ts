import type { PluginModule } from '#sdk';
import { createCode, deleteCode, getCode, listCodes, updateCode } from './admin.ts';
import { applyCodeService, applyStoreCode, removeCodeService, removeStoreCode } from './apply.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  createCode,
  listCodes,
  getCode,
  updateCode,
  deleteCode,
  applyStoreCode,
  removeStoreCode,
  applyCodeService,
  removeCodeService,
};
