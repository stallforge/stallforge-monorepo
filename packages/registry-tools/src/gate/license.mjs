// License allow-list and LICENSE file presence.
import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED_LICENSES = Object.freeze([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MPL-2.0',
  '0BSD',
  'Unlicense',
  'AGPL-3.0-only',
  'LGPL-3.0-only',
]);

const LICENSE_FILES = Object.freeze(['LICENSE', 'LICENSE.md', 'COPYING']);

export const pass = (id, message = 'ok') => ({ id, status: 'pass', message });
export const fail = (id, message) => ({ id, status: 'fail', message });
export const skip = (id, message) => ({ id, status: 'skip', message });

export function licenseFilePresent(sourceDir) {
  for (const name of LICENSE_FILES) {
    const full = path.join(sourceDir, name);
    try {
      const st = fs.lstatSync(full);
      if (st.isFile() && !st.isSymbolicLink()) return name;
    } catch {
      // try next
    }
  }
  return null;
}

export function checkLicense({ license, sourceDir }) {
  if (typeof license !== 'string' || license.trim() === '') {
    return fail('license', 'the manifest license is empty');
  }
  if (!ALLOWED_LICENSES.includes(license)) {
    return fail(
      'license',
      `license ${JSON.stringify(license)} is not on the allow-list (${ALLOWED_LICENSES.join(', ')})`,
    );
  }
  const file = licenseFilePresent(sourceDir);
  if (!file) {
    return fail(
      'license',
      `license ${license} is allowed but the source folder has no LICENSE, LICENSE.md or COPYING file`,
    );
  }
  return pass('license', `${license} with ${file}`);
}
