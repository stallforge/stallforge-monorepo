// Reference plugin for the tax slot: it has no rules, so every destination is taxed at zero.
export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async calculate({ lines }) {
    return {
      lines: lines.map((line) => ({
        line_id: line.line_id,
        tax: '0',
        rate_bps: 0,
        name: 'No tax rule',
      })),
      shipping_tax: '0',
      total_tax: '0',
    };
  },
  async record() {
    return { recorded: true };
  },
};
