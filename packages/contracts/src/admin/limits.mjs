// Shared size caps for admin screen trees, settings schema files and plugin modules.
export const TREE_MAX_BYTES = 262144;
export const TREE_MAX_DEPTH = 12;
export const TREE_MAX_NODES = 2000;
export const STRING_MAX = 2000;
export const SETTINGS_SCHEMA_MAX_BYTES = 65536;
/** Cap for one plugin admin ES module (256 KiB). */
export const MODULE_BYTES = 262144;
export const ADMIN_MODULE_MAX_BYTES = MODULE_BYTES;
export const MODULE_LOAD_TIMEOUT_MS = 10_000;
export const HOST_BODY_BYTES = 1_048_576;
export const HOST_CONCURRENCY = 4;

export const LIMITS = Object.freeze({
  TREE_MAX_BYTES,
  TREE_MAX_DEPTH,
  TREE_MAX_NODES,
  STRING_MAX,
  SETTINGS_SCHEMA_MAX_BYTES,
  ADMIN_MODULE_MAX_BYTES,
  MODULE_BYTES,
  MODULE_LOAD_TIMEOUT_MS,
  HOST_BODY_BYTES,
  HOST_CONCURRENCY,
});
