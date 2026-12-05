import type { Plain, PluginModule } from '#sdk';

type TaxLineIn = {
  line_id: string;
  amount: string;
  tax_class?: string | null;
  quantity: number;
};

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async calculate(input: Record<string, unknown>) {
    const lines = Array.isArray(input.lines) ? (input.lines as TaxLineIn[]) : [];
    const taxed = lines.map((line) => ({
      line_id: String(line.line_id),
      tax: '0',
      rate_bps: 0,
      name: 'No tax',
      jurisdiction: null,
      rounding: 'half_up' as const,
    }));
    return {
      lines: taxed,
      shipping_tax: '0',
      total_tax: '0',
    } satisfies Plain;
  },

  async record(_input: Record<string, unknown>) {
    return { recorded: true };
  },
};
