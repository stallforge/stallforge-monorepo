// Stand-in second library copy for the bundled-React control (distinct from the import-map entry).
export function createElement() {
  return null;
}
export function useState(value) {
  return [value, () => {}];
}
export const version = 'bundled-copy';
export default { createElement, useState, version };
