import path from 'node:path';

// The folder of the reference plugin of a slot. Payment keeps the fake payment plugin of the first release.
export const referenceDir = (root, slot) =>
  path.join(root, slot === 'payment' ? 'fixtures/fake-payment' : `fixtures/slots/${slot}`);
