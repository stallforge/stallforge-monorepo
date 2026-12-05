// Runs `test:<stage>` in every workspace that defines it. A stage nobody defines yet prints NOT RUN (never passed silently).
import { spawnSync } from 'node:child_process';

const stage = process.argv[2];
const script = `test:${stage}`;
const shell = process.platform === 'win32';
const probe = spawnSync('npm', ['pkg', 'get', `scripts.${script}`, '--workspaces', '--json'], {
  encoding: 'utf8',
  shell,
});
// npm 12 returns either a string or `{ "scripts.test:name": "..." }` per workspace when the key has a colon.
const defined = Object.values(JSON.parse(probe.stdout || '{}')).flatMap((value) => {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).filter((entry) => typeof entry === 'string');
  return [];
});
if (defined.length === 0) {
  process.stdout.write(`NOT RUN ${stage}: no package defines ${script} yet\n`);
  process.exit(0);
}
const run = spawnSync('npm', ['run', script, '--workspaces', '--if-present'], { stdio: 'inherit', shell });
process.exit(run.status ?? 1);
