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

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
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
};
