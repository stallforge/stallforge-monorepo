// The seam between the host's data area and a database. A backend runs the seven brokered operations of the plugin data
// API for one scope and one plugin. The host injects the scope; a plugin can never pass one. A backend for another
// database implements the same four members and runs the same conformance cases.
export const BACKEND_MEMBERS = Object.freeze(['declare', 'execute', 'rowCount', 'close']);

/**
 * @typedef {{ tenant: string | null, store: string | null }} DataScope
 * @typedef {object} DataBackend
 * @property {string} name
 * @property {(plugin: string, tables: object[]) => Promise<void>} declare  describes the tables a plugin owns; they already exist
 * @property {(scope: DataScope, plugin: string, op: string, input: object) => Promise<any>} execute
 * @property {(scope: DataScope, plugin: string, table: string) => Promise<number>} rowCount
 * @property {() => Promise<void>} close
 */
export function assertDataBackend(backend) {
  if (typeof backend?.name !== 'string' || backend.name === '') throw new TypeError('a data backend needs a name');
  for (const member of BACKEND_MEMBERS) {
    if (typeof backend[member] !== 'function')
      throw new TypeError(`the data backend ${backend.name} must provide ${member}()`);
  }
  return backend;
}
