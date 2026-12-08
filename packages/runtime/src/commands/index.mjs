import { admin } from './admin.mjs';
import { auth } from './auth.mjs';
import { doctor } from './doctor.mjs';
import { envExample } from './env-example.mjs';
import { migrate } from './migrate.mjs';
import { plugin } from './plugin.mjs';
import { security } from './security.mjs';
import { serve } from './serve.mjs';
import { worker } from './worker.mjs';

// One entry per command. A new command adds its module and one line here. A command takes { argv, env, stdout, stderr }
// and returns an exit code, or null while the process keeps running.
export const COMMANDS = Object.freeze({
  serve,
  plugin,
  doctor,
  migrate,
  worker,
  admin,
  auth,
  security,
  'env-example': envExample,
});
