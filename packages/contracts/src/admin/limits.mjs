// Shared size caps for admin screen trees and settings schema files.
// ADMIN_MODULE_MAX_BYTES starts at 65536; a later measured build replaces this number.
export const TREE_MAX_BYTES = 262144;
export const TREE_MAX_DEPTH = 12;
export const TREE_MAX_NODES = 2000;
export const STRING_MAX = 2000;
export const SETTINGS_SCHEMA_MAX_BYTES = 65536;
export const ADMIN_MODULE_MAX_BYTES = 65536;

export const LIMITS = Object.freeze({
  TREE_MAX_BYTES,
  TREE_MAX_DEPTH,
  TREE_MAX_NODES,
  STRING_MAX,
  SETTINGS_SCHEMA_MAX_BYTES,
  ADMIN_MODULE_MAX_BYTES,
});
