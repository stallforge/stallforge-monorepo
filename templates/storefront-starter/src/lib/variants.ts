export type ProductOption = { name: string; values: string[] };
export type VariantLike = {
  id: string;
  options: Record<string, string> | null;
  price?: string | null;
};
export type ProductLike = { options: ProductOption[]; variants: VariantLike[] };
export type Selected = Record<string, string>;

const optionValue = (variant: VariantLike, name: string): string | undefined => variant.options?.[name];

export function pickVariant(product: ProductLike, selected: Selected): VariantLike | null {
  if (product.options.length === 0) return product.variants.length === 1 ? product.variants[0] : null;
  for (const variant of product.variants) {
    if (
      product.options.every(
        (option) => selected[option.name] !== undefined && optionValue(variant, option.name) === selected[option.name],
      )
    ) {
      return variant;
    }
  }
  return null;
}

/** For each option value: does at least one variant carry it under the other selected options? No stock numbers. */
export function optionStates(
  product: ProductLike,
  selected: Selected,
): Record<string, Record<string, { available: boolean }>> {
  const states: Record<string, Record<string, { available: boolean }>> = {};
  for (const option of product.options) {
    states[option.name] = {};
    for (const value of option.values) {
      const probe: Selected = { ...selected, [option.name]: value };
      const exists = product.variants.some((variant) =>
        Object.entries(probe).every(([name, wanted]) => optionValue(variant, name) === wanted),
      );
      states[option.name][value] = { available: exists };
    }
  }
  return states;
}
