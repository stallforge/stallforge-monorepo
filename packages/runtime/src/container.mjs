// The image entry point: container defaults, then the same commands as the process entry
// (serve, doctor, migrate, plugin, worker, env-example). The default command comes from the image (serve).
import { main } from './main.mjs';
import { applyContainerDefaults } from './ops/container-env.mjs';

const code = await main({ argv: process.argv.slice(2), env: applyContainerDefaults(process.env) });
if (code !== null) process.exitCode = code;
