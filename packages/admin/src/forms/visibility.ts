// Which fields show. The rule is the shared interpreter of the contracts package, so the admin and the server cannot
// disagree about a hidden field. This file adds nothing to the rule: it only calls it for each field.
import { evaluatePredicate } from '../brand/predicate.ts';
import type { FormField } from './model.ts';

/** A predicate the interpreter refuses (too deep, an unknown key) hides its field; the form never throws. */
export function isVisible(field: Pick<FormField, 'visibleWhen'>, values: Readonly<Record<string, unknown>>): boolean {
  try {
    return evaluatePredicate(field.visibleWhen, values as Record<string, unknown>);
  } catch {
    return false;
  }
}

export function visibleFields<F extends Pick<FormField, 'id' | 'visibleWhen'>>(
  fields: readonly F[],
  values: Readonly<Record<string, unknown>>,
): F[] {
  return fields.filter((field) => isVisible(field, values));
}

export const visibleIds = (
  fields: readonly Pick<FormField, 'id' | 'visibleWhen'>[],
  values: Readonly<Record<string, unknown>>,
): Set<string> => new Set(visibleFields(fields, values).map((f) => f.id));
