// Typecheck stand-in for the shared vectors JSON export.
const vectors: {
  cases: readonly {
    name: string;
    predicate?: unknown;
    values?: Record<string, unknown>;
    visible?: boolean;
    throws?: string;
  }[];
} = { cases: [] };
export default vectors;
