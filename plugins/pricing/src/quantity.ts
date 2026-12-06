export type QuantityRule = { min: number; max: number | null; increment: number };
export type QuantityFailure = 'not_positive' | 'below_min' | 'above_max' | 'not_increment';

/**
 * A quantity is valid when quantity >= min, quantity <= max if set, and
 * (quantity - min) % increment === 0. Without a rule row only a positive integer is required.
 */
export function checkQuantity(quantity: number, rule: QuantityRule | null): QuantityFailure | null {
  if (!Number.isSafeInteger(quantity) || quantity < 1) return 'not_positive';
  if (rule === null) return null;
  if (quantity < rule.min) return 'below_min';
  if (rule.max !== null && quantity > rule.max) return 'above_max';
  if ((quantity - rule.min) % rule.increment !== 0) return 'not_increment';
  return null;
}

/** Returns the name of the first field that breaks the shape, or null. */
export function checkRuleShape(rule: { min: number; max: number | null; increment: number }): string | null {
  if (!Number.isSafeInteger(rule.min) || rule.min < 1) return 'min';
  if (rule.max !== null && (!Number.isSafeInteger(rule.max) || rule.max < rule.min)) return 'max';
  if (!Number.isSafeInteger(rule.increment) || rule.increment < 1) return 'increment';
  return null;
}
