import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Finds the folder, name and version of an installed package from any specifier that resolves from here.
export function packageInfo(specifier) {
  let dir = path.dirname(fileURLToPath(import.meta.resolve(specifier)));
  for (;;) {
    const file = path.join(dir, 'package.json');
    if (fs.existsSync(file)) {
      const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (pkg.name && (specifier === pkg.name || specifier.startsWith(`${pkg.name}/`)))
        return { name: pkg.name, version: pkg.version, root: dir };
    }
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`cannot find the package of ${specifier}`);
    dir = up;
  }
}
