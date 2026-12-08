import assert from 'node:assert/strict';
import test from 'node:test';
import EXTENSION_POINTS from '#contracts/extension-points.json' with { type: 'json' };
import { collectContributions } from '../../src/admin-api/nav/contributions.mjs';

const POINT_MAP = new Map((EXTENSION_POINTS.points ?? []).map((point) => [point.id, point]));

test('unknown attach_to and missing permission are skipped and logged', async () => {
  const warnings = [];
  const result = await collectContributions({
    plugins: [{ name: 'demo', state: 'active' }],
    manifestOf: () => ({
      screens: [
        {
          id: 'ok',
          attach_to: 'nav.sell',
          file: 'screens/a.json',
          permission: 'order:read',
          title_key: 'ok',
          order: 1,
        },
        {
          id: 'ghost',
          attach_to: 'nav.unknown',
          file: 'screens/a.json',
          permission: 'order:read',
          title_key: 'ghost',
          order: 1,
        },
        {
          id: 'naked',
          attach_to: 'nav.sell',
          file: 'screens/a.json',
          title_key: 'naked',
          order: 1,
        },
      ],
    }),
    can: async () => true,
    hasFeature: () => true,
    disabled: new Set(),
    points: POINT_MAP,
    log: { warn: (msg, fields) => warnings.push({ msg, ...fields }) },
  });
  assert.deepEqual(
    result.groups.sell.map((item) => item.id),
    ['demo/ok'],
  );
  assert.ok(warnings.some((row) => row.msg === 'admin_nav_unknown_attach' && row.attach_to === 'nav.unknown'));
  assert.ok(warnings.some((row) => row.msg === 'admin_nav_missing_permission' && row.id === 'naked'));
});
