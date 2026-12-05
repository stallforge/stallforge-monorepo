// Reference plugin for the media-transform slot. It reads the size from a GIF header (little endian at bytes 6 to 9)
// and tracks the size and the content type through the operations; it changes no pixels. A real plugin would.
const fail = (code, message) => Object.assign(new Error(message), { code });

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async transform({ content_base64, content_type, operations }) {
    if (operations.length === 0) throw fail('bad_input', 'give at least one operation');
    const bytes = Buffer.from(content_base64, 'base64');
    if (bytes.length < 10 || bytes.toString('latin1', 0, 3) !== 'GIF')
      throw fail('bad_input', 'the reference plugin reads GIF input only');
    let width = bytes.readUInt16LE(6);
    let height = bytes.readUInt16LE(8);
    let type = content_type;
    for (const operation of operations) {
      if (operation.op === 'resize') {
        width = operation.width ?? width;
        height = operation.height ?? height;
      } else {
        if (!operation.format) throw fail('bad_input', 'convert needs a format');
        type = `image/${operation.format}`;
      }
    }
    return { content_base64, content_type: type, width, height };
  },
};
