// Runs under the production policy. Mounts kit exports one by one and reports violations per name.

import { Badge, Button, Checkbox, DataTable, Dialog, Input, Menu, Select, Switch, Tabs, Toast } from 'admin-kit';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

const violations = [];
document.addEventListener('securitypolicyviolation', (event) => {
  violations.push({ directive: event.violatedDirective });
});

const host = document.getElementById('host');
const out = document.getElementById('out');

const rows = [
  { name: 'button', node: () => createElement(Button, null, 'Go') },
  {
    name: 'dialog',
    node: () =>
      createElement(
        Dialog,
        { open: false, onOpenChange: () => {}, title: 'T', description: 'D', actions: null },
        'body',
      ),
  },
  {
    name: 'select',
    node: () =>
      createElement(Select, {
        name: 's',
        value: null,
        onChange: () => {},
        options: [{ value: 'a', label: 'A' }],
      }),
  },
  { name: 'text-field', node: () => createElement(Input, { name: 't', 'aria-label': 'T' }) },
  { name: 'checkbox', node: () => createElement(Checkbox, { name: 'c', label: 'C' }) },
  { name: 'switch', node: () => createElement(Switch, { name: 'w', label: 'W' }) },
  {
    name: 'tabs',
    node: () => createElement(Tabs, { label: 'Tabs', items: [{ id: 'a', label: 'A', panel: 'one' }] }),
  },
  {
    name: 'menu',
    node: () =>
      createElement(Menu, {
        label: 'Menu',
        trigger: createElement(Button, null, 'Open'),
        items: [{ id: '1', label: 'One', onSelect: () => {} }],
      }),
  },
  {
    name: 'toast',
    node: () =>
      createElement(Toast, {
        item: { id: '1', tone: 'info', text: 'hi' },
        dismissLabel: 'Dismiss',
        onDismiss: () => {},
      }),
  },
  {
    name: 'table',
    node: () =>
      createElement(DataTable, {
        caption: 'Rows',
        columns: [{ id: 'n', header: 'N', cell: (row) => row.n, priority: 1 }],
        rows: [{ n: '1' }],
        rowId: (row) => row.n,
        resultsText: '1 row',
        scrollLabel: 'Scroll',
        widthEm: 80,
      }),
  },
  { name: 'badge', node: () => createElement(Badge, null, 'ok') },
];

const components = [];
for (const row of rows) {
  const before = violations.length;
  const mount = document.createElement('div');
  host.append(mount);
  try {
    const root = createRoot(mount);
    root.render(row.node());
    await new Promise((resolve) => setTimeout(resolve, 50));
    root.unmount();
  } catch {
    /* a mount error still counts the violation delta */
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  components.push({ name: row.name, violations: violations.length - before });
}

out.textContent = JSON.stringify({ components, total_violations: violations.length });
