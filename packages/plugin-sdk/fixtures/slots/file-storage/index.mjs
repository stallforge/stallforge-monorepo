// Reference plugin for the file-storage slot: files and open uploads in memory.
const files = new Map();
const uploads = new Map();
let counter = 0;
let uploadCounter = 0;
const fail = (code, message) => Object.assign(new Error(message), { code });

function assertPath(path) {
  if (typeof path !== 'string' || path.split('/').includes('..'))
    throw fail('bad_input', 'a path may not leave the storage root');
}

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async put({ path, content_base64, content_type }) {
    assertPath(path);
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
  async beginUpload({ path_hint, content_type } = {}) {
    if (path_hint !== undefined) assertPath(path_hint);
    uploadCounter += 1;
    const upload_id = `up_${uploadCounter}`;
    uploads.set(upload_id, {
      path_hint: path_hint ?? null,
      content_type: content_type ?? null,
      chunks: Buffer.alloc(0),
    });
    return { upload_id };
  },
  async writeChunk({ upload_id, offset, content_base64 }) {
    const upload = uploads.get(upload_id);
    if (!upload) throw fail('not_found', `upload ${upload_id} was not found`);
    if (offset !== upload.chunks.length) throw fail('bad_input', 'chunk offset must equal bytes already received');
    const piece = Buffer.from(content_base64, 'base64');
    upload.chunks = Buffer.concat([upload.chunks, piece]);
    return { received: upload.chunks.length };
  },
  async commitUpload({ upload_id, expected_size }) {
    const upload = uploads.get(upload_id);
    if (!upload) throw fail('not_found', `upload ${upload_id} was not found`);
    if (expected_size !== undefined && expected_size !== upload.chunks.length)
      throw fail('bad_input', 'expected_size does not match received bytes');
    counter += 1;
    const path = upload.path_hint ?? `uploads/${upload_id}`;
    assertPath(path);
    const file = {
      content_base64: upload.chunks.toString('base64'),
      content_type: upload.content_type,
      size: upload.chunks.length,
      etag: `e${counter}`,
    };
    files.set(path, file);
    uploads.delete(upload_id);
    return { path, size: file.size, etag: file.etag };
  },
  async abortUpload({ upload_id }) {
    return { aborted: uploads.delete(upload_id) };
  },
  async readChunk({ path, offset, length }) {
    if (!files.has(path)) throw fail('not_found', `file ${path} was not found`);
    const file = files.get(path);
    const bytes = Buffer.from(file.content_base64, 'base64');
    if (offset >= bytes.length) {
      return {
        content_base64: '',
        size: file.size,
        etag: file.etag,
        content_type: file.content_type,
      };
    }
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + length));
    return {
      content_base64: slice.toString('base64'),
      size: file.size,
      etag: file.etag,
      content_type: file.content_type,
    };
  },
};
