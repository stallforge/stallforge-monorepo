export const OPERATIONS: readonly string[];

export class DataError extends Error {
  code: string;
  details: unknown;
  constructor(code: string, message: string, details?: unknown);
}

export function createReferenceStore(): {
  declare(plugin: string, tables: unknown[]): void;
  execute(scope: unknown, plugin: string, op: string, input: unknown): Promise<unknown>;
  rowCount(scope: unknown, plugin: string, table: string): Promise<number>;
};
