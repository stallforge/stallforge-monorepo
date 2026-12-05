export declare const EXPONENTS: Readonly<Record<string, number>>;
export declare function exponentFor(currency: string): number;
export declare function parseMinor(value: string, label?: string): bigint;
export declare function roundDiv(n: bigint, d: bigint, mode?: 'half_up' | 'half_even'): bigint;
export declare function allocate(total: bigint, weights: bigint[]): bigint[];
export declare function calculate(cart: unknown): unknown;
