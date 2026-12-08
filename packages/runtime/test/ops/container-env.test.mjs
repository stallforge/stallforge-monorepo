import assert from 'node:assert/strict';
import test from 'node:test';
import { renderEnvExample } from '../../src/commands/env-example.mjs';
import { envName } from '../../src/config/index.mjs';
import { applyContainerDefaults } from '../../src/ops/container-env.mjs';

test('container defaults fill only unset variables and never touch secrets', () => {
  const filled = applyContainerDefaults({});
  assert.equal(filled[envName('DATA_DIR')], '/data');
  assert.equal(filled[envName('HOST')], '0.0.0.0');
  assert.equal(filled[envName('PORT')], '8080');
  assert.deepEqual(
    Object.keys(filled).filter((key) => /KEY|SECRET|PASSWORD|TOKEN/.test(key)),
    [],
  );
  const own = applyContainerDefaults({ [envName('PORT')]: '9000', [envName('HOST')]: '127.0.0.1', UNRELATED: 'x' });
  assert.equal(own[envName('PORT')], '9000');
  assert.equal(own[envName('HOST')], '127.0.0.1');
  assert.equal(own.UNRELATED, 'x');
});

test('the generated template names every setting, gives secrets no value and carries no product name literal of its own', () => {
  const text = renderEnvExample();
  assert.ok(text.includes(`#${envName('PORT')}=3000`));
  assert.match(text, new RegExp(`# ${envName('MASTER_KEY')} \\(secret; or ${envName('MASTER_KEY')}_FILE\\)`));
  assert.ok(!new RegExp(`${envName('MASTER_KEY')}=`).test(text));
  assert.ok(!text.includes(envName('ALLOW_UNREVIEWED_PLUGINS')));
});
