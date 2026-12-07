import { parseMinor } from '#sdk/money';

export type Destination = { country: string; region?: string | null };

export type ZoneRow = {
  id: string;
  name: string;
  countries: string[];
  regions: string[];
  active: boolean;
};

export type OptionType = 'flat' | 'free_over' | 'pickup' | 'weight_tier';

export type OptionRow = {
  id: string;
  zone_id: string;
  type: OptionType;
  label: string;
  amount: string;
  currency: string;
  estimated_days: number | null;
  tax_class: string;
  threshold: string | null;
  location_id: string | null;
  sort: number;
  active: boolean;
};

export type TierRow = {
  option_id: string;
  min_weight_grams: number;
  max_weight_grams: number | null;
  amount: string;
};

export type CartMoney = { subtotal: string; currency: string };

export type Rate = {
  rate_id: string;
  label: string;
  amount: string;
  currency: string;
  estimated_days: number | null;
};

const countryOf = (value: string): string => value.trim().toUpperCase();

/** A zone covers a destination when the country is listed and regions is empty or lists the region. */
export function zoneCovers(zone: ZoneRow, destination: Destination): boolean {
  if (!zone.active) return false;
  const country = countryOf(destination.country);
  if (!zone.countries.map(countryOf).includes(country)) return false;
  if (zone.regions.length === 0) return true;
  const region =
    destination.region === null || destination.region === undefined || destination.region === ''
      ? null
      : String(destination.region).trim().toUpperCase();
  if (region === null) return false;
  return zone.regions.map((item) => item.trim().toUpperCase()).includes(region);
}

/**
 * Region-specific zones beat country-only zones; ties go to the lowest id.
 * Exactly one zone supplies rates, or null when none cover the destination.
 */
export function pickZone(zones: ZoneRow[], destination: Destination): ZoneRow | null {
  let best: ZoneRow | null = null;
  for (const zone of zones) {
    if (!zoneCovers(zone, destination)) continue;
    if (best === null || beats(zone, best)) best = zone;
  }
  return best;
}

function beats(a: ZoneRow, b: ZoneRow): boolean {
  const aRegion = a.regions.length > 0;
  const bRegion = b.regions.length > 0;
  if (aRegion !== bRegion) return aRegion;
  return a.id < b.id;
}

export function tierFor(tiers: TierRow[], weight: number): TierRow | null {
  return (
    tiers.find(
      (tier) => weight >= tier.min_weight_grams && (tier.max_weight_grams === null || weight < tier.max_weight_grams),
    ) ?? null
  );
}

/**
 * Price one option. Returns null when the cart currency is known and the option
 * currency differs (omit from the rate list). Without a cart, free_over keeps its amount.
 */
export function priceOption(
  option: OptionRow,
  cart: CartMoney | null,
  weight = 0,
  tiers: TierRow[] = [],
): string | null {
  if (cart !== null && option.currency !== cart.currency) return null;
  if (option.type === 'pickup') return '0';
  if (option.type === 'weight_tier') return tierFor(tiers, weight)?.amount ?? null;
  if (option.type === 'free_over' && cart !== null && option.threshold !== null) {
    const subtotal = parseMinor(cart.subtotal, 'subtotal');
    const threshold = parseMinor(option.threshold, 'threshold');
    if (subtotal >= threshold) return '0';
  }
  return option.amount;
}

/** Active options of the winning zone, in sort order, priced for an optional cart. */
export function ratesForZone(
  zone: ZoneRow | null,
  options: OptionRow[],
  cart: CartMoney | null,
  weight = 0,
  tiersByOption = new Map<string, TierRow[]>(),
): Rate[] {
  if (zone === null) return [];
  return options
    .filter((option) => option.active && option.zone_id === zone.id)
    .slice()
    .sort((a, b) => (a.sort !== b.sort ? a.sort - b.sort : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((option) => {
      const amount = priceOption(option, cart, weight, tiersByOption.get(option.id) ?? []);
      if (amount === null) return null;
      return {
        rate_id: option.id,
        label: option.label,
        amount,
        currency: option.currency,
        estimated_days: option.estimated_days,
      };
    })
    .filter((rate): rate is Rate => rate !== null);
}

export function listRatesFor(
  zones: ZoneRow[],
  options: OptionRow[],
  destination: Destination,
  cart: CartMoney | null,
  weight = 0,
  tiersByOption = new Map<string, TierRow[]>(),
): Rate[] {
  return ratesForZone(pickZone(zones, destination), options, cart, weight, tiersByOption);
}
