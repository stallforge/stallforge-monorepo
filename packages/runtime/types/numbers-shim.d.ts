export function formatNumber(
  series: { prefix?: string; include_year?: boolean; pad_width: number },
  year: number,
  value: number,
): string;

export function createReferenceNumbers(options?: { now?: () => Date; timeZone?: string }): {
  define(scope: unknown, def: unknown): void;
  allocate(scope: unknown, input: unknown): unknown;
  void(scope: unknown, input: unknown): unknown;
  issued(scope: unknown, series: string): unknown[];
  transaction(fn: (api: unknown) => unknown): unknown;
};
