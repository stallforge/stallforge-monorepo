import fs from 'node:fs';
import path from 'node:path';

export const ALPHA_SLOTS = ['database', 'payment', 'fulfillment', 'tax', 'notification', 'file-storage'];

const SUITE_IMPORT_RE = /['"](?:#sdk\/slot-suites|@[^/'"]+\/plugin-sdk\/slot-suites)['"]/;
const TEST_EXTENSIONS = new Set(['.ts', '.mts', '.js', '.mjs']);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function listTestFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listTestFiles(full, out);
    } else if (entry.isFile() && TEST_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function listWorkspacePlugins(root) {
  const pluginsDir = path.join(root, 'plugins');
  if (!fs.existsSync(pluginsDir)) return [];
  const plugins = [];
  for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(pluginsDir, entry.name);
    const manifestPath = path.join(dir, 'plugin.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath);
    plugins.push({ folder: entry.name, dir, manifest });
  }
  return plugins.sort((a, b) => a.folder.localeCompare(b.folder));
}

function readImagePluginNames(root) {
  const file = path.join(root, 'packages/runtime/image-plugins.json');
  if (!fs.existsSync(file)) return new Set();
  const data = readJson(file);
  const items = Array.isArray(data.plugins) ? data.plugins : [];
  return new Set(items.map((item) => item.name).filter((name) => typeof name === 'string'));
}

function pluginRunsSlotSuite(pluginDir, slot) {
  const callRe = new RegExp(`\\b(?:runSlotSuite|defineSuite)\\s*\\(\\s*['"]${escapeRegExp(slot)}['"]`);
  for (const file of listTestFiles(path.join(pluginDir, 'test'))) {
    const text = fs.readFileSync(file, 'utf8');
    if (SUITE_IMPORT_RE.test(text) && callRe.test(text)) return true;
  }
  return false;
}

/**
 * Checks that every slot in the contract registry has a suite file in packages/plugin-sdk/slot-suites,
 * and every alpha slot also has at least one required (or built-in image, for database) workspace plugin
 * whose tests import and invoke the SDK slot suite runner for that slot.
 *
 * @param {string} root
 */
export function checkSlotCoverage(root) {
  const resolvedRoot = path.resolve(root);
  const registryPath = path.join(resolvedRoot, 'packages/contracts/slots.json');
  const registry = readJson(registryPath);
  const plugins = listWorkspacePlugins(resolvedRoot);
  const imagePlugins = readImagePluginNames(resolvedRoot);
  const alphaSet = new Set(ALPHA_SLOTS);
  const failures = [];
  const alpha = [];
  const other = [];

  for (const entry of registry.slots) {
    const slot = entry.name;
    const suitePath = path.join(resolvedRoot, 'packages/plugin-sdk/slot-suites', `${slot}.suite.mjs`);
    const suitePresent = fs.existsSync(suitePath);
    const claimants = plugins.filter(
      (plugin) => Array.isArray(plugin.manifest.slots) && plugin.manifest.slots.some((claim) => claim.slot === slot),
    );
    const eligible = claimants.filter(
      (plugin) => plugin.manifest.required === true || (slot === 'database' && imagePlugins.has(plugin.manifest.name)),
    );
    const tested = eligible.filter((plugin) => pluginRunsSlotSuite(plugin.dir, slot));

    const summary = {
      slot,
      suitePresent,
      claimants: claimants.map((p) => p.manifest.name),
      eligible: eligible.map((p) => p.manifest.name),
      tested: tested.map((p) => p.manifest.name),
    };

    if (!alphaSet.has(slot)) {
      if (!suitePresent) {
        failures.push(`slot "${slot}": missing suite file packages/plugin-sdk/slot-suites/${slot}.suite.mjs`);
      }
      other.push(summary);
      continue;
    }

    if (!suitePresent) {
      failures.push(`alpha slot "${slot}": missing suite file packages/plugin-sdk/slot-suites/${slot}.suite.mjs`);
    }
    if (claimants.length === 0) {
      failures.push(`alpha slot "${slot}": no workspace plugin claims this slot`);
    } else if (eligible.length === 0) {
      const names = claimants.map((p) => p.manifest.name).join(', ');
      failures.push(
        `alpha slot "${slot}": claiming plugin(s) (${names}) are not marked required: true` +
          (slot === 'database' ? ' or listed in image-plugins.json' : ''),
      );
    } else if (tested.length === 0) {
      const names = eligible.map((p) => p.manifest.name).join(', ');
      failures.push(
        `alpha slot "${slot}": eligible plugin(s) (${names}) do not import and call runSlotSuite('${slot}', ...) in tests`,
      );
    }

    alpha.push(summary);
  }

  for (const requiredSlot of ALPHA_SLOTS) {
    if (!registry.slots.some((slot) => slot.name === requiredSlot)) {
      failures.push(`alpha slot "${requiredSlot}": missing from packages/contracts/slots.json`);
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    alpha,
    other,
  };
}
