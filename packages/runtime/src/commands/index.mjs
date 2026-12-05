import { plugin } from './plugin.mjs';
import { serve } from './serve.mjs';

// One entry per command. A new command adds its module and one line here. A command takes { argv, env, stdout, stderr }
// and returns an exit code, or null while the process keeps running.
export const COMMANDS = Object.freeze({ serve, plugin });
