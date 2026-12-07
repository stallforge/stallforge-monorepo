import type { PluginContext, PluginModule } from '#sdk';
import { issueCreditNoteRoute, issueCreditNoteService } from './credit-notes.ts';
import {
  getDocumentRoute,
  issueInvoiceRoute,
  issueInvoiceService,
  listDocumentsRoute,
  listOrderDocumentsService,
  voidDocumentRoute,
} from './documents.ts';
import { onErasureRequested } from './erasure.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('privacy.erasure_requested', 'onErasureRequested');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  issueInvoiceRoute,
  getDocumentRoute,
  listDocumentsRoute,
  issueCreditNoteRoute,
  voidDocumentRoute,
  issueInvoiceService,
  issueCreditNoteService,
  listOrderDocumentsService,
  onErasureRequested,
};
