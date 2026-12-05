// Fails when the installed Biome, its pin and the schema version differ, or a dependency is not an exact version.
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const pkg = JSON.parse(read('../package.json'));
const pinned = pkg.devDependencies['@biomejs/biome'];
const installed = JSON.parse(read('../node_modules/@biomejs/biome/package.json')).version;
const schema = /schemas\/([0-9.]+)\/schema\.json/.exec(read('../biome.json'))?.[1];
const problems = [installed, schema]
  .filter((v) => v !== pinned)
  .map((v) => `Biome version ${v} differs from the pin ${pinned}`);
for (const [name, range] of Object.entries({ ...pkg.devDependencies, ...pkg.dependencies })) {
  if (!/^\d+\.\d+\.\d+$/.test(range)) problems.push(`${name} is not an exact version: ${range}`);
}
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exit(1);
}
