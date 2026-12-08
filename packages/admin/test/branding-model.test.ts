import assert from 'node:assert/strict';
import test from 'node:test';
import { canSave, failingRows, isHex, localChecks } from '../src/pages/branding/model.ts';
import { applyAppearance, applyBranding, DEFAULT_BRANDING, logoAlt, sanitizeBranding } from '../src/theme/apply.ts';

const root = () => {
  const props = new Map<string, string>();
  return {
    props,
    style: {
      setProperty: (k: string, v: string) => {
        props.set(k, v);
      },
      removeProperty: (k: string) => {
        props.delete(k);
        return '';
      },
    },
    dataset: {} as Record<string, string | undefined>,
  };
};

test('an invalid answer falls back to the defaults', () => {
  assert.deepEqual(
    sanitizeBranding({ product_name: '<b>x</b>', accent: 'red', logo_url: 'javascript:alert(1)' }),
    DEFAULT_BRANDING,
  );
  assert.deepEqual(sanitizeBranding(null), DEFAULT_BRANDING);
});

test('the accent is written with setProperty and the default removes it', () => {
  const r = root();
  applyBranding(r, { ...DEFAULT_BRANDING, accent: '#AA3300' });
  assert.equal(r.props.get('--ds-accent-base'), '#AA3300');
  applyBranding(r, DEFAULT_BRANDING);
  assert.equal(r.props.has('--ds-accent-base'), false);
});

test('appearance uses data attributes and system removes the theme attribute', () => {
  const r = root();
  applyAppearance(r, { theme: 'dark', density: 'compact' });
  assert.deepEqual(r.dataset, { theme: 'dark', density: 'compact' });
  applyAppearance(r, { theme: 'system', density: 'comfortable' });
  assert.equal('theme' in r.dataset, false);
});

test('logo alt text is empty only when the name sits beside it', () => {
  assert.equal(logoAlt(true, 'Shop'), '');
  assert.equal(logoAlt(false, 'Shop'), 'Shop');
});

test('isHex accepts only six digit colors', () => {
  assert.equal(isHex('#245B8A'), true);
  assert.equal(isHex('#fff'), false);
});

test('canSave needs a passing server check for the current accent', () => {
  const form = { product_name: 'Shop', accent: '#245B8A', logo_url: '' };
  assert.equal(canSave(form, form, null), false);
  assert.equal(canSave({ ...form, product_name: 'Other' }, form, { accent: '#245B8A', ok: true }), true);
  assert.equal(canSave({ ...form, product_name: 'Other' }, form, { accent: '#245B8A', ok: false }), false);
});

test('failingRows keeps only failing pairs', () => {
  const rows = failingRows([
    { pair: 'a', theme: 'light', ratio: 5, min: 4.5, ok: true },
    { pair: 'b', theme: 'dark', ratio: 2, min: 4.5, ok: false },
  ]);
  assert.deepEqual(
    rows.map((r) => r.pair),
    ['b'],
  );
});

test('localChecks returns nearest when the accent fails', () => {
  const verdict = localChecks('#33AA22');
  assert.equal(typeof verdict.ok, 'boolean');
  if (!verdict.ok) assert.equal(typeof verdict.nearest, 'string');
});
