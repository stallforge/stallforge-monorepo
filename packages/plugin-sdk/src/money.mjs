// Re-export the contracts money helpers so plugins import only the SDK package.
export {
  allocate,
  calculate,
  EXPONENTS,
  exponentFor,
  parseMinor,
  roundDiv,
} from '#contracts/src/money/reference.mjs';
