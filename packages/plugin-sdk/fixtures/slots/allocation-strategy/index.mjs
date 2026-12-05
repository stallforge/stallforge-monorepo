// Reference plugin for the allocation-strategy slot: the default strategy, lowest priority number first, no split lines.
export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async allocate({ lines, locations }) {
    const ordered = [...locations].sort((a, b) => a.priority - b.priority);
    const stock = new Map(ordered.map((location) => [location.location_id, { ...location.available }]));
    const allocations = [];
    const unfulfilled = [];
    for (const line of lines) {
      const spot = ordered.find((location) => (stock.get(location.location_id)[line.sku] ?? 0) >= line.quantity);
      if (spot) {
        stock.get(spot.location_id)[line.sku] -= line.quantity;
        allocations.push({
          line_id: line.line_id,
          location_id: spot.location_id,
          quantity: line.quantity,
        });
      } else {
        allocations.push({ line_id: line.line_id, location_id: null, quantity: 0 });
        unfulfilled.push(line.line_id);
      }
    }
    return { allocations, unfulfilled };
  },
};
