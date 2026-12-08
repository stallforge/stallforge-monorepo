// A stand-in for a plugin module: it imports the shared library by its bare name and reports what it sees.
import * as shared from 'react';

export const sharedId = shared.instanceId;
export const sharedSurface = Object.keys(shared).sort();

export default {
  mount(container) {
    const p = container.ownerDocument.createElement('p');
    p.textContent = `plugin module mounted with shared instance ${shared.instanceId}`;
    container.append(p);
    return {
      unmount() {
        p.remove();
      },
    };
  },
};
