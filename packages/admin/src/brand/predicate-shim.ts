// Typecheck stand-in. Vite and Node resolve the contracts package export at runtime.
export declare function evaluatePredicate(predicate: unknown, values: Record<string, unknown>): boolean;
export declare const PREDICATE_LIMITS: Readonly<{ depth: number; nodes: number }>;
