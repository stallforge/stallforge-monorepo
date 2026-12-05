// Reference plugin for the file-storage slot: files in memory. The listing ignores the cursor and returns one page.
const files = new Map();
let counter = 0;
const fail = (code, message) => Object.assign(new Error(message), { code });

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async put({ path, content_base64, content_type }) {
    if (path.split('/').includes('..')) throw fail('bad_input', 'a path may not leave the storage root');
    counter += 1;
    const file = {
      content_base64,
      content_type: content_type ?? null,
      size: Buffer.from(content_base64, 'base64').length,
      etag: `e${counter}`,
    };
    files.set(path, file);
    return { path, size: file.size, etag: file.etag };
  },
  async get({ path }) {
    if (!files.has(path)) throw fail('not_found', `file ${path} was not found`);
    return { ...files.get(path) };
  },
  async delete({ path }) {
    return { deleted: files.delete(path) };
  },
  async list({ prefix = '', limit = 100 }) {
    const items = [...files.keys()]
      .sort()
      .filter((path) => path.startsWith(prefix))
      .slice(0, limit)
      .map((path) => ({ path, size: files.get(path).size, etag: files.get(path).etag }));
    return { items, next_cursor: null };
  },
};
