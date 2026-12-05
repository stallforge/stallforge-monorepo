// Reference plugin for the search slot: whole-word, case-insensitive matching over in-memory documents.
const indexes = new Map();
const fail = (code, message) => Object.assign(new Error(message), { code });
const words = (text) =>
  String(text)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async index({ index, documents }) {
    if (!indexes.has(index)) indexes.set(index, new Map());
    for (const document of documents) indexes.get(index).set(document.id, words(document.text));
    return { indexed: documents.length };
  },
  async remove({ index, ids }) {
    let removed = 0;
    for (const id of ids) if (indexes.get(index)?.delete(id)) removed += 1;
    return { removed };
  },
  async search({ index, query, limit = 20, offset = 0 }) {
    const documents = indexes.get(index);
    if (!documents) throw fail('not_found', `index ${index} was never created`);
    const terms = words(query);
    const hits = [...documents]
      .map(([id, list]) => ({ id, score: terms.filter((term) => list.includes(term)).length }))
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
    return { hits: hits.slice(offset, offset + limit), total: hits.length };
  },
};
