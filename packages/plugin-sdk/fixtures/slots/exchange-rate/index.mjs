// Reference plugin for the exchange-rate slot: a tiny fixed table. The date argument is ignored.
const RATES = { 'EUR:USD': '1.1', 'USD:EUR': '0.91' };
const AS_OF = '2026-01-01';
const fail = (code, message) => Object.assign(new Error(message), { code });

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async getRate({ base, quote }) {
    if (base === quote) return { base, quote, rate: '1', as_of: AS_OF, source: 'reference' };
    const rate = RATES[`${base}:${quote}`];
    if (rate === undefined) throw fail('not_found', `there is no rate for ${base} to ${quote}`);
    return { base, quote, rate, as_of: AS_OF, source: 'reference' };
  },
  async listRates({ base }) {
    return {
      rates: Object.entries(RATES)
        .filter(([pair]) => pair.startsWith(`${base}:`))
        .map(([pair, rate]) => ({ quote: pair.slice(4), rate, as_of: AS_OF })),
    };
  },
};
