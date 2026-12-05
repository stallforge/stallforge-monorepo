// Reference plugin for the cdn slot: accepts a purge and says it is done.
const purges = new Map();
let counter = 0;
const fail = (code, message) => Object.assign(new Error(message), { code });

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async purge({ urls = [], tags = [], everything = false }) {
    if (urls.length === 0 && tags.length === 0 && !everything) throw fail('bad_input', 'give urls, tags or everything');
    counter += 1;
    const id = `p${counter}`;
    purges.set(id, 'done');
    return { accepted: true, purge_id: id };
  },
  async purgeStatus({ purge_id }) {
    if (!purges.has(purge_id)) throw fail('not_found', `purge ${purge_id} was not found`);
    return { status: purges.get(purge_id) };
  },
};
