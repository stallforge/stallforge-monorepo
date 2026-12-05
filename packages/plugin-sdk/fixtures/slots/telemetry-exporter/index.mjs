// Reference plugin for the telemetry-exporter slot: accepts everything and sends nothing.
export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async exportSpans({ spans }) {
    return { accepted: spans.length, dropped: 0 };
  },
  async exportMetrics({ metrics }) {
    return { accepted: metrics.length, dropped: 0 };
  },
  async flush() {
    return { flushed: true };
  },
};
