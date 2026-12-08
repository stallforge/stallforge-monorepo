// Refusals, operator errors and boot aborts of the plugin loader. A refusal carries a closed-list API code, a machine
// reason and a message that names the plugin.
import { EXIT } from '../runtime/exit-codes.mjs';

export const REASONS = Object.freeze([
  'list_invalid',
  'trust_unsupported',
  'unreviewed_node_too_old',
  'unreviewed_setting_off',
  'child_runner_missing',
  'unreviewed_capability_refused',
  'child_failed',
  'manifest_unreadable',
  'manifest_invalid',
  'name_mismatch',
  'sdk_range',
  'entry_mismatch',
  'bundle_missing',
  'bundle_hash_mismatch',
  'scan_failed',
  'policy_undeclared',
  'dependency_cycle',
  'dependency_missing',
  'dependency_range',
  'dependency_inactive',
  'awaiting_approval',
  'dormant_stage',
  'dormant_dependency',
  'slot_conflict',
  'secret_env_collision',
  'setting_missing',
  'setting_invalid',
  'tables_refused',
  'tables_failed',
  'policy_conflict',
  'import_failed',
  'activate_failed',
  'activate_timeout',
  'disabled',
  'not_listed',
  'replaced',
  'operator',
  'breaker',
  'shutdown',
]);

export class LoadRefusal extends Error {
  /**
   * @param {string} plugin
   * @param {string | null} code closed-list API code
   * @param {string} reason one of REASONS
   * @param {string} message
   * @param {object | null} [details]
   * @param {string} [state] registry state the plugin ends in
   */
  constructor(plugin, code, reason, message, details = null, state = 'refused') {
    super(`plugin ${plugin}: ${message}`);
    this.name = 'LoadRefusal';
    this.plugin = plugin;
    this.code = code;
    this.reason = reason;
    this.details = details;
    this.state = state;
  }
}

/** A parked plugin is not an error: it waits (dormant, awaiting approval) or was switched off. */
/** @param {string} plugin @param {string} state @param {string} reason @param {string} message @param {string | null} [code] */
export const park = (plugin, state, reason, message, code = null) =>
  new LoadRefusal(plugin, code, reason, message, null, state);

/** An operator call that cannot be done; the code is on the closed list. */
export class LoaderError extends Error {
  /** @param {string} code @param {string} message @param {object | null} [details] */
  constructor(code, message, details = null) {
    super(message);
    this.name = 'LoaderError';
    this.code = code;
    this.details = details;
  }
}

export class BootAbortError extends Error {
  /** @param {string | null} plugin @param {string} message @param {object[]} [problems] */
  constructor(plugin, message, problems = []) {
    super(message);
    this.name = 'BootAbortError';
    this.code = 'boot_abort';
    this.exitCode = EXIT.config;
    this.plugin = plugin;
    this.problems = problems;
  }
}
