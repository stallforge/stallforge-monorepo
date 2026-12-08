import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUNDLE_MAX_BYTES,
  BundleTooLargeError,
  bundleToBase64,
  canSubmit,
  confirmFrom,
  errorKeyFor,
  gateOf,
  modeFromQuery,
  newCapabilityCount,
  type Review,
  registryIdFromQuery,
  shortHash,
  stepsFor,
  viewOf,
} from '../src/pages/plugins-review/model.ts';
import {
  clearUploadSession,
  getUploadSession,
  onUploadSessionClear,
  setUploadSession,
} from '../src/pages/plugins-review/upload-session.ts';

function baseReview(overrides: Partial<Review> = {}): Review {
  return {
    plugin: { name: 'demo-x', version: '1.0.0', summary: 's', license: 'MIT', type: 'example', sdk: '^0.4.0' },
    registry: { id: 'official', name: 'Official', kind: 'official', index_version: 1 },
    compat: { ok: true, range: '^0.4.0', sdk_version: '0.4.0' },
    reviewed: true,
    capabilities: ['events:emit', 'network:fetch'],
    network_domains: ['api.example.test'],
    payment_origins: {
      script: ['https://js.example.test'],
      frame: [],
      connect: ['https://api.example.test'],
    },
    dependencies: [{ name: 'tax-x', range: '^1.0.0', state: 'will_install', version: '1.0.0' }],
    unreviewed_gate: {
      needed: false,
      available: true,
      setting_on: true,
      node_ok: true,
      node_version: '26.0.0',
      reason: null,
    },
    author: { signature: 'valid', key_fingerprint: 'ab' },
    source: { kind: 'registry' },
    files: { count: 2, bytes: 100 },
    download: {
      bytes: 1234,
      sha256: 'a'.repeat(62) + 'b' + 'c',
    },
    installed: null,
    blocked: null,
    confirm_required: {
      capabilities: ['events:emit', 'network:fetch'],
      network_domains: ['api.example.test'],
      dependencies: [{ name: 'tax-x', version: '1.0.0', capabilities: ['events:emit'], network_domains: [] }],
      unreviewed: false,
    },
    ...overrides,
  };
}

test('confirmFrom copies confirm_required lists and sets unreviewed only when needed and ticked', () => {
  const review = baseReview({
    confirm_required: {
      capabilities: ['data:own'],
      network_domains: ['x.test'],
      dependencies: [{ name: 'dep', version: '1.0.0', capabilities: ['i18n:read'], network_domains: [] }],
      unreviewed: true,
    },
  });
  const withTick = confirmFrom(review, true);
  assert.deepEqual(withTick.capabilities, ['data:own']);
  assert.equal(withTick.unreviewed, true);
  const without = confirmFrom(review, false);
  assert.equal(without.unreviewed, false);
  withTick.capabilities.push('hack');
  assert.deepEqual(review.confirm_required.capabilities, ['data:own']);
});

test('confirmFrom keeps unreviewed false when the server does not require it', () => {
  const review = baseReview();
  assert.equal(confirmFrom(review, true).unreviewed, false);
});

test('shortHash returns first six and last two for a valid lowercase hex hash', () => {
  const hash = `${'abcdef0123456789'.repeat(4)}`;
  assert.equal(hash.length, 64);
  assert.equal(shortHash(hash), 'abcdef...89');
});

test('shortHash returns empty for upper case, wrong length, or non hex', () => {
  assert.equal(shortHash('A'.repeat(64)), '');
  assert.equal(shortHash('a'.repeat(63)), '');
  assert.equal(shortHash('g'.repeat(64)), '');
  assert.equal(shortHash(null), '');
  assert.equal(shortHash(undefined), '');
});

test('viewOf lists permissions with label keys and raw ids sorted by risk', () => {
  const view = viewOf(baseReview());
  assert.equal(view.capabilities[0]?.id, 'network:fetch');
  assert.equal(view.capabilities[0]?.labelKey, 'ui.plugins.cap.network_fetch');
  assert.equal(view.capabilities[1]?.id, 'events:emit');
  assert.ok(view.dependencies.some((d) => d.stateKey === 'ui.pluginsReview.dep.will_install'));
  assert.equal(view.shortHash.length > 0, true);
  assert.equal(view.fullHash.length, 64);
});

test('viewOf collapses to the five highest-risk when there are more than 12 capabilities', () => {
  const caps = [
    'network:fetch_dynamic',
    'sessions:customer',
    'network:fetch',
    'plugins:call',
    'slots:call',
    'crypto:use',
    'data:own',
    'inbound:use',
    'jobs:register',
    'events:subscribe',
    'events:emit',
    'audit:write',
    'settings:read',
  ];
  const view = viewOf(baseReview({ capabilities: caps }));
  assert.equal(view.capabilitiesCollapsed, true);
  assert.equal(view.capabilities.length, 13);
  assert.equal(view.capabilityTotal, 13);
  assert.equal(view.capabilities[0]?.id, 'network:fetch_dynamic');
});

test('viewOf yields an explicit none flag for empty lists', () => {
  const view = viewOf(
    baseReview({
      capabilities: [],
      network_domains: [],
      dependencies: [],
      payment_origins: { script: [], frame: [], connect: [] },
    }),
  );
  assert.equal(view.none.capabilities, true);
  assert.equal(view.none.dependencies, true);
  assert.equal(view.none.network, true);
  assert.equal(view.none.payment, true);
});

test('gateOf returns ready when nothing blocks', () => {
  assert.equal(gateOf(baseReview()).kind, 'ready');
});

test('gateOf maps setting off, node old, and sdk with params', () => {
  const setting = gateOf(baseReview({ blocked: { reason: 'unreviewed_setting_off', message: 'off' } }));
  assert.equal(setting.kind, 'blocked');
  if (setting.kind === 'blocked') assert.equal(setting.reason, 'setting_off');

  const node = gateOf(
    baseReview({
      blocked: { reason: 'unreviewed_node_too_old', message: 'old' },
      unreviewed_gate: {
        needed: true,
        available: false,
        setting_on: true,
        node_ok: false,
        node_version: '24.0.0',
        reason: 'node_too_old',
      },
    }),
  );
  assert.equal(node.kind, 'blocked');
  if (node.kind === 'blocked') {
    assert.equal(node.reason, 'node_old');
    assert.equal(node.params.version, '24.0.0');
  }

  const sdk = gateOf(
    baseReview({
      blocked: null,
      compat: { ok: false, range: '^9.0.0', sdk_version: '0.4.0' },
    }),
  );
  assert.equal(sdk.kind, 'blocked');
  if (sdk.kind === 'blocked') {
    assert.equal(sdk.reason, 'sdk');
    assert.equal(sdk.params.range, '^9.0.0');
  }
});

test('gateOf maps revoked, official name, already installed, and dependency problems as other', () => {
  for (const code of [
    'revoked',
    'official_name',
    'already_installed',
    'dependency_missing',
    'dependency_range',
    'dependency_cycle',
  ]) {
    const gate = gateOf(baseReview({ blocked: { reason: code, message: code } }));
    assert.equal(gate.kind, 'blocked');
    if (gate.kind === 'blocked') {
      assert.equal(gate.reason, 'other');
      assert.equal(gate.code, code);
    }
  }
});

test('gateOf prefers blocked.reason over blocked.code', () => {
  const gate = gateOf(baseReview({ blocked: { code: 'conflict', reason: 'unreviewed_setting_off', message: 'off' } }));
  assert.equal(gate.kind, 'blocked');
  if (gate.kind === 'blocked') assert.equal(gate.reason, 'setting_off');
});

test('registryIdFromQuery rejects missing and hostile values', () => {
  assert.equal(registryIdFromQuery({ registry: 'official' }), 'official');
  assert.equal(registryIdFromQuery({ registry: '' }), null);
  assert.equal(registryIdFromQuery({ registry: 'https://evil.test' }), null);
  assert.equal(registryIdFromQuery({}), null);
  assert.equal(modeFromQuery({ mode: 'upgrade' }), 'upgrade');
  assert.equal(modeFromQuery({}), 'install');
});

test('canSubmit requires the unreviewed tick when the server asks for it', () => {
  const review = baseReview({
    confirm_required: {
      capabilities: [],
      network_domains: [],
      dependencies: [],
      unreviewed: true,
    },
  });
  assert.equal(canSubmit(review, false, false), false);
  assert.equal(canSubmit(review, true, false), true);
  assert.equal(canSubmit(review, true, true), false);
});

test('canSubmit is false when the gate is blocked', () => {
  const review = baseReview({ blocked: { reason: 'revoked', message: 'gone' } });
  assert.equal(canSubmit(review, true, false), false);
});

test('stepsFor follows idle working done and failed-at mapping', () => {
  assert.deepEqual(
    stepsFor('idle').map((s) => s.state),
    ['pending', 'pending', 'pending'],
  );
  assert.deepEqual(
    stepsFor('working').map((s) => s.state),
    ['active', 'pending', 'pending'],
  );
  assert.deepEqual(
    stepsFor('done').map((s) => s.state),
    ['done', 'done', 'done'],
  );
  assert.deepEqual(
    stepsFor('failed', 'registry_unavailable').map((s) => [s.key, s.state]),
    [
      ['download', 'failed'],
      ['check', 'pending'],
      ['enable', 'pending'],
    ],
  );
  assert.deepEqual(
    stepsFor('failed', 'activation_failed').map((s) => [s.key, s.state]),
    [
      ['download', 'done'],
      ['check', 'done'],
      ['enable', 'failed'],
    ],
  );
  assert.deepEqual(
    stepsFor('failed', 'bundle_hash_mismatch').map((s) => [s.key, s.state]),
    [
      ['download', 'done'],
      ['check', 'failed'],
      ['enable', 'pending'],
    ],
  );
});

test('errorKeyFor maps hash and signature mismatches to the signed-hash message key', () => {
  assert.equal(errorKeyFor('bundle_hash_mismatch'), 'ui.pluginsReview.error.hash_mismatch');
  assert.equal(errorKeyFor('entry_mismatch'), 'ui.pluginsReview.error.hash_mismatch');
  assert.equal(errorKeyFor('bad_author_signature'), 'ui.pluginsReview.error.hash_mismatch');
  assert.equal(errorKeyFor('file_not_allowed'), 'ui.pluginsReview.error.file_not_allowed');
  assert.equal(errorKeyFor('activation_failed'), 'ui.pluginsReview.error.activation_failed');
  assert.equal(errorKeyFor(undefined, 'conflict'), 'ui.pluginsReview.error.conflict');
});

test('newCapabilityCount and viewOf mark added capabilities', () => {
  const review = baseReview({
    capabilities: ['events:emit', 'network:fetch'],
    capability_change: { added: ['network:fetch'], removed: ['i18n:read'] },
  });
  assert.equal(newCapabilityCount(review), 1);
  const view = viewOf(review);
  assert.equal(view.capabilities.find((c) => c.id === 'network:fetch')?.isNew, true);
  assert.deepEqual(view.removedCapabilities, ['i18n:read']);
});

test('bundleToBase64 round-trips for sizes 0, 1, 2, 3, 65536 and refuses over 9 MiB', () => {
  const decode = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  for (const size of [0, 1, 2, 3, 65536]) {
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = i % 256;
    const encoded = bundleToBase64(bytes);
    assert.deepEqual(decode(encoded), bytes);
  }
  const atCap = new Uint8Array(BUNDLE_MAX_BYTES);
  assert.equal(bundleToBase64(atCap).length > 0, true);
  assert.throws(() => bundleToBase64(new Uint8Array(BUNDLE_MAX_BYTES + 1)), BundleTooLargeError);
});

test('upload session set get and clear', () => {
  clearUploadSession();
  assert.equal(getUploadSession(), null);
  const review = baseReview({ reviewed: false, source: { kind: 'upload' } });
  setUploadSession({ fileName: 'p.sfb', fileBase64: 'abc', review });
  assert.equal(getUploadSession()?.fileName, 'p.sfb');
  clearUploadSession();
  assert.equal(getUploadSession(), null);
});

test('hostile plugin name stays plain text in viewOf', () => {
  const view = viewOf(
    baseReview({
      plugin: {
        name: '<script>x</script>',
        version: '1.0.0',
      },
    }),
  );
  assert.equal(view.name, '<script>x</script>');
});

test('errorKeyFor maps every named refusal reason used by the page', () => {
  for (const reason of [
    'file_not_allowed',
    'revoked',
    'official_name',
    'already_installed',
    'dependency_missing',
    'dependency_range',
    'dependency_cycle',
    'registry_unavailable',
    'install_busy',
    'activation_failed',
    'bad_confirmation',
    'unreviewed_setting_off',
    'unreviewed_node_too_old',
    'unreviewed_confirmation_missing',
  ]) {
    assert.equal(errorKeyFor(reason), `ui.pluginsReview.error.${reason}`);
  }
});

test('stepsFor marks check failed for unknown refusal codes', () => {
  const steps = stepsFor('failed', 'something_else');
  assert.equal(steps.find((s) => s.key === 'check')?.state, 'failed');
});

test('viewOf keeps empty shortHash when download hash is hostile', () => {
  const view = viewOf(
    baseReview({
      download: { bytes: 10, sha256: 'NOT-A-HASH' },
    }),
  );
  assert.equal(view.shortHash, '');
  assert.equal(view.fullHash, '');
});

test('viewOf payment origin lists stay separate', () => {
  const view = viewOf(
    baseReview({
      payment_origins: {
        script: ['https://a.test'],
        frame: ['https://b.test'],
        connect: ['https://c.test'],
      },
    }),
  );
  assert.deepEqual(view.paymentOrigins.script, ['https://a.test']);
  assert.deepEqual(view.paymentOrigins.frame, ['https://b.test']);
  assert.deepEqual(view.paymentOrigins.connect, ['https://c.test']);
});

test('confirmFrom copies dependency capability lists independently', () => {
  const review = baseReview();
  const confirm = confirmFrom(review, false);
  confirm.dependencies[0]!.capabilities.push('x');
  assert.equal(review.confirm_required.dependencies[0]!.capabilities.includes('x'), false);
});

test('gateOf uses blocked.code when reason is absent', () => {
  const gate = gateOf(baseReview({ blocked: { code: 'unreviewed_setting_off', message: 'off' } }));
  assert.equal(gate.kind, 'blocked');
  if (gate.kind === 'blocked') assert.equal(gate.reason, 'setting_off');
});

test('canSubmit allows reviewed installs without a tick', () => {
  assert.equal(canSubmit(baseReview(), false, false), true);
});

test('newCapabilityCount is zero without capability_change', () => {
  assert.equal(newCapabilityCount(baseReview()), 0);
});

test('bundleToBase64 at the 9 MiB cap succeeds and over the cap throws', () => {
  const at = new Uint8Array(BUNDLE_MAX_BYTES);
  at[0] = 7;
  at[BUNDLE_MAX_BYTES - 1] = 9;
  const encoded = bundleToBase64(at);
  const decoded = Uint8Array.from(Buffer.from(encoded, 'base64'));
  assert.equal(decoded.byteLength, BUNDLE_MAX_BYTES);
  assert.equal(decoded[0], 7);
  assert.equal(decoded[BUNDLE_MAX_BYTES - 1], 9);
  assert.throws(
    () => bundleToBase64(new Uint8Array(BUNDLE_MAX_BYTES + 1)),
    (err: unknown) => {
      return err instanceof BundleTooLargeError && err.code === 'bundle_too_large';
    },
  );
});

test('upload session clear notifies listeners', () => {
  let hits = 0;
  const stop = onUploadSessionClear(() => {
    hits += 1;
  });
  clearUploadSession();
  setUploadSession({ fileName: 'a', fileBase64: 'b', review: baseReview() });
  clearUploadSession();
  assert.ok(hits >= 1);
  stop();
});

test('modeFromQuery defaults to install for unknown values', () => {
  assert.equal(modeFromQuery({ mode: 'nope' }), 'install');
});

test('registryIdFromQuery trims whitespace', () => {
  assert.equal(registryIdFromQuery({ registry: '  official  ' }), 'official');
});

test('viewOf dependency missing state key', () => {
  const view = viewOf(
    baseReview({
      dependencies: [{ name: 'gone', range: '^1.0.0', state: 'missing', version: null }],
    }),
  );
  assert.equal(view.dependencies[0]?.stateKey, 'ui.pluginsReview.dep.missing');
});

test('errorKeyFor prefers reason over closed-list code', () => {
  assert.equal(errorKeyFor('bundle_hash_mismatch', 'conflict'), 'ui.pluginsReview.error.hash_mismatch');
});

test('shortHash of all zeros is valid', () => {
  assert.equal(shortHash('0'.repeat(64)), '000000...00');
});

test('stepsFor working only activates download', () => {
  const steps = stepsFor('working');
  assert.equal(steps.filter((s) => s.state === 'active').length, 1);
  assert.equal(steps[0]?.key, 'download');
});

test('confirmFrom with empty dependency list stays empty', () => {
  const review = baseReview({
    confirm_required: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
  });
  assert.deepEqual(confirmFrom(review, false).dependencies, []);
});

test('viewOf installed dependency state key', () => {
  const view = viewOf(
    baseReview({
      dependencies: [{ name: 'tax-x', range: '^1.0.0', state: 'installed', version: '1.0.0' }],
    }),
  );
  assert.equal(view.dependencies[0]?.stateKey, 'ui.pluginsReview.dep.installed');
});
