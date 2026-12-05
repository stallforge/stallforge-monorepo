// Keeps the payment template equal to the SDK payment fixture it mirrors. Usage: node tools/sync-payment.mjs --check | --write
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// templates/plugin-template -> packages/plugin-sdk
const fixtureDir = (root) => path.join(root, '..', '..', 'packages', 'plugin-sdk', 'fixtures', 'fake-payment');

export function expectedFiles(root = ROOT) {
  const dir = fixtureDir(root);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
  const shipped = {
    ...manifest,
    name: '__PLUGIN_NAME__',
    version: '0.1.0',
    license: '__LICENSE__',
    sdk: '__SDK_RANGE__',
    entry: 'src/index.ts',
  };
  return {
    'templates/payment/plugin.json.tpl': `${JSON.stringify(shipped, null, 2)}\n`,
    'templates/payment/src/index.ts.tpl': fs.readFileSync(path.join(dir, 'index.mjs'), 'utf8'),
  };
}

export function differences(root = ROOT) {
  return Object.entries(expectedFiles(root))
    .filter(([file, text]) => {
      const target = path.join(root, file);
      return !fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== text;
    })
    .map(([file]) => file);
}

export function writeFiles(root = ROOT) {
  for (const [file, text] of Object.entries(expectedFiles(root))) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) {
    writeFiles();
    console.log('payment template written');
  } else {
    const changed = differences();
    for (const file of changed) console.error(`out of date: ${file}`);
    if (changed.length > 0) console.error('run: npm run templates:write');
    process.exitCode = changed.length > 0 ? 1 : 0;
  }
}
