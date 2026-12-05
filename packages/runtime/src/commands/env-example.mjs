// Prints a commented template of every setting with its default. Secrets are named, never given a value.
import { envName } from '../config/index.mjs';
import { SETTINGS } from '../config/schema.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';

export function renderEnvExample(settings = SETTINGS, name = envName) {
  const lines = [
    '# Settings of this installation. Remove the leading # to change one.',
    '# Secrets are never written here: give them as a variable or as a mounted file named <variable>_FILE.',
    '',
  ];
  for (const setting of settings) {
    if (setting.kind === 'secret') lines.push(`# ${name(setting.name)} (secret; or ${name(setting.name)}_FILE)`);
    else lines.push(`#${name(setting.name)}=${setting.default ?? ''}`);
  }
  return `${lines.join('\n')}\n`;
}

export async function envExample({ stdout }) {
  stdout.write(renderEnvExample());
  return EXIT.ok;
}
