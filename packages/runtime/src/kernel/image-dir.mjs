// The folder the image build puts required core plugins into: <runtime root>/plugins, when it exists.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export function defaultImageDir() {
  const dir = fileURLToPath(new URL('../../plugins', import.meta.url));
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? dir : null;
}
