export type UnitSystem = 'metric' | 'imperial';
const GRAMS_PER_OUNCE = 28.349523125;
const MM_PER_INCH = 25.4;
const round2 = (value: number): number => Math.round(value * 100) / 100;

export const unitSystemOf = (raw: unknown): UnitSystem => (raw === 'imperial' ? 'imperial' : 'metric');

export function weightDisplay(grams: number, system: UnitSystem): { value: number; unit: string } {
  return system === 'imperial' ? { value: round2(grams / GRAMS_PER_OUNCE), unit: 'oz' } : { value: grams, unit: 'g' };
}

export function lengthDisplay(mm: number, system: UnitSystem): { value: number; unit: string } {
  return system === 'imperial'
    ? { value: round2(mm / MM_PER_INCH), unit: 'in' }
    : { value: round2(mm / 10), unit: 'cm' };
}
