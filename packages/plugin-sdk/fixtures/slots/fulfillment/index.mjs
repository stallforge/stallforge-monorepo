// Reference plugin for the fulfillment slot: one flat rate and in-memory shipments.
const shipments = new Map();
let counter = 0;
const AT = '2026-01-01T00:00:00Z';
const fail = (code, message) => Object.assign(new Error(message), { code });
const need = (id) => {
  if (!shipments.has(id)) throw fail('not_found', `shipment ${id} was not found`);
  return shipments.get(id);
};

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async listRates() {
    return {
      rates: [
        {
          rate_id: 'flat',
          label: 'Flat rate',
          amount: '500',
          currency: 'USD',
          estimated_days: 3,
        },
      ],
    };
  },
  async createShipment() {
    counter += 1;
    const id = `sh${counter}`;
    shipments.set(id, { status: 'created', events: [{ at: AT, status: 'created', note: null }] });
    return { shipment_id: id, status: 'created', tracking_number: null, label_url: null };
  },
  async cancelShipment({ shipment_id }) {
    const shipment = need(shipment_id);
    if (shipment.status !== 'created') throw fail('conflict', 'the shipment already left');
    shipment.status = 'canceled';
    shipment.events.push({ at: AT, status: 'canceled', note: null });
    return { status: 'canceled' };
  },
  async getTracking({ shipment_id }) {
    const shipment = need(shipment_id);
    return { status: shipment.status, events: shipment.events };
  },
};
