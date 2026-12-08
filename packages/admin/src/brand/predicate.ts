// The shared visibility interpreter. This folder may name the package scope; other admin sources import from here.
import { evaluatePredicate as evaluate, PREDICATE_LIMITS as limits } from '@stallforge/contracts/admin/predicate';
import vectors from '@stallforge/contracts/admin/predicate-vectors.json' with { type: 'json' };

export function evaluatePredicate(predicate: unknown, values: Record<string, unknown>): boolean {
  return evaluate(predicate, values);
}

export const PREDICATE_LIMITS = limits;

export type PredicateVectors = {
  cases: readonly {
    name: string;
    predicate?: unknown;
    values?: Record<string, unknown>;
    visible?: boolean;
    throws?: string;
  }[];
};

export const predicateVectors = vectors as PredicateVectors;
