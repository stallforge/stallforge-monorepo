// Creates one supervisor per unreviewed plugin and knows the lot, so the host can kill every child on exit.
import { CHILD_PROCESS_MIN, compareVersions } from '../runtime/node-policy.mjs';
import { createChildSupervisor } from './supervisor.mjs';

const runners = new Set();
process.once('exit', () => {
  for (const runner of runners) runner.killAll();
});

export function createChildRunner({ invoke, limits, log, version = process.versions.node, hooks = {}, config = {} }) {
  const live = new Set();
  const runner = {
    available: () => compareVersions(version, CHILD_PROCESS_MIN) >= 0,
    launch({ name, manifest, bundleFile }) {
      const session = createChildSupervisor({
        name,
        manifest,
        bundleFile,
        invoke,
        limits,
        log,
        config,
        hooks: {
          onDenied: (denial) => hooks.onDenied?.(name, denial),
          onRespawn: (phase) => hooks.onRespawn?.(name, phase),
          onGiveUp: (reason) => hooks.onGiveUp?.(name, reason),
        },
      });
      live.add(session);
      session.onStopped = () => live.delete(session);
      return session;
    },
    sessions: () => [...live],
    killAll() {
      for (const session of live) session.killNow();
    },
  };
  runners.add(runner);
  return runner;
}
