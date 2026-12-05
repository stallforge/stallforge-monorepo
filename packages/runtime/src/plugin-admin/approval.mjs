// Approval of a plugin's capabilities. The operator confirms the exact list the plugin asks for (and its domains); a mismatch
// is refused and audited. A plugin that replaces a required plugin in an exclusive slot must also pass that slot's contract
// suite against its own bundle. The approval does not load the plugin: loading happens at the next boot.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runSlotSuite } from '#sdk/slot-suites';
import { capabilitiesHash } from '../loader/registry.mjs';

export class ApprovalError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ failures?: string[] } & Record<string, unknown> | null} [details]
   */
  constructor(code, message, details = null) {
    super(message);
    this.name = 'ApprovalError';
    this.code = code;
    /** @type {{ failures?: string[] } & Record<string, unknown> | null} */
    this.details = details;
  }
}

const sortedSet = (items) => [...new Set(items ?? [])].sort();
const same = (a, b) => a.length === b.length && a.every((item, index) => item === b[index]);
const claimKey = (claim) => `${claim.slot}|${claim.scope_value ?? '*'}`;

export function describeApproval(manifest) {
  return {
    name: manifest.name,
    version: manifest.version,
    type: manifest.type,
    capabilities: sortedSet(manifest.capabilities),
    network_domains: sortedSet(manifest.network?.domains),
    capabilities_hash: capabilitiesHash(manifest),
  };
}

export function createApprovalService({
  store,
  audit,
  registry,
  manifests,
  locate,
  suite = runSlotSuite,
  tmpRoot = os.tmpdir(),
}) {
  const denied = (manifest, actor, requestId, reason, details) =>
    audit.recordNow({
      actor,
      action: 'plugin.approve',
      target: `plugin:${manifest.name}`,
      outcome: 'denied',
      details: { name: manifest.name, version: manifest.version, reason, ...details },
      requestId,
    });

  async function replacedSlots(manifest) {
    const mine = (manifest.slots ?? []).filter((claim) => claim.mode === 'exclusive');
    if (mine.length === 0) return [];
    const holders = (await manifests()).filter((other) => other.name !== manifest.name && other.required === true);
    return mine
      .filter((claim) =>
        holders.some((other) =>
          (other.slots ?? []).some((held) => held.mode === 'exclusive' && claimKey(held) === claimKey(claim)),
        ),
      )
      .map((claim) => claim.slot);
  }

  async function runSuites(manifest, slots) {
    const where = await locate(manifest.name);
    if (where === null || typeof manifest.entry !== 'string')
      throw new ApprovalError(
        'precondition_failed',
        `plugin ${manifest.name} has no bundle to run the slot contract suite against`,
      );
    const dir = await fs.mkdtemp(path.join(tmpRoot, 'approval-'));
    try {
      await fs.copyFile(path.join(where.dir, 'plugin.json'), path.join(dir, 'plugin.json'));
      const target = path.join(dir, manifest.entry);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(where.file, target);
      const failures = [];
      for (const slot of slots) {
        const result = await suite(slot, dir);
        for (const item of result.results.filter((entry) => entry.status !== 'pass'))
          failures.push(`${slot}: ${item.part}/${item.id}: ${item.message}`);
      }
      if (failures.length > 0)
        throw new ApprovalError(
          'precondition_failed',
          `plugin ${manifest.name} replaces a required plugin but does not pass the slot contract suite`,
          { failures: failures.slice(0, 20) },
        );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  /** @param {{ manifest: any, confirm: any, actor: any, requestId?: any, approvedBy: any }} input */
  async function approve({ manifest, confirm, actor, requestId, approvedBy }) {
    const wanted = describeApproval(manifest);
    if (
      !Array.isArray(confirm?.capabilities) ||
      (confirm.network_domains !== undefined && !Array.isArray(confirm.network_domains))
    ) {
      throw new ApprovalError(
        'bad_input',
        'the capability list must be confirmed (a list), and the domain list too when the plugin declares domains',
      );
    }
    const given = {
      capabilities: sortedSet(confirm.capabilities),
      network_domains: sortedSet(confirm.network_domains),
    };
    if (!same(given.capabilities, wanted.capabilities) || !same(given.network_domains, wanted.network_domains)) {
      await denied(manifest, actor, requestId, 'capabilities_mismatch', { confirmed: given });
      throw new ApprovalError(
        'precondition_failed',
        `the confirmed capabilities do not match what ${manifest.name} asks for`,
        { capabilities: wanted.capabilities, network_domains: wanted.network_domains },
      );
    }
    const slots = await replacedSlots(manifest);
    if (slots.length > 0) {
      try {
        await runSuites(manifest, slots);
      } catch (error) {
        if (error instanceof ApprovalError)
          await denied(manifest, actor, requestId, 'suite_failed', { failures: error.details?.failures ?? [] });
        throw error;
      }
    }
    const saved = await store.transaction((tx) =>
      registry.recordApproval(tx, { manifest, approvedBy, actor, suitePassed: slots.length > 0, requestId }),
    );
    return {
      ...wanted,
      created: saved.created,
      suite_passed: slots.length > 0,
      replaced_slots: slots,
      restart_required: true,
    };
  }

  return { approve, describe: describeApproval };
}
