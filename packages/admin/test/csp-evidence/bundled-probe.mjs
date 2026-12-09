// Control: loads the shared library and a second copy from a distinct URL (bundled-style).
import * as shared from 'react';

const out = document.getElementById('out');
const bundled = await import('/probe/react-copy.mjs');
const same = shared.createElement === bundled.createElement;
out.textContent = JSON.stringify({
  bundled_react_instances: same ? 1 : 2,
  shared_ok: typeof shared.createElement === 'function',
  bundled_ok: typeof bundled.createElement === 'function',
});
