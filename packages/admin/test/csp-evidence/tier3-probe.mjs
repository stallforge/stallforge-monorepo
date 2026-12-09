// Tier 3 style module: uses the shared library from the import map and mounts into the host.

import * as shared from 'react';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

const violations = [];
document.addEventListener('securitypolicyviolation', (event) => {
  violations.push({ directive: event.violatedDirective });
});

const host = document.getElementById('host');
const out = document.getElementById('out');
const root = createRoot(host);
root.render(createElement('p', { 'data-tier3': 'ready' }, 'tier3 ready'));
await new Promise((resolve) => setTimeout(resolve, 100));

out.textContent = JSON.stringify({
  rendered: host.querySelector('[data-tier3="ready"]') !== null,
  react_marker: typeof shared.createElement === 'function',
  violations: violations.length,
});
