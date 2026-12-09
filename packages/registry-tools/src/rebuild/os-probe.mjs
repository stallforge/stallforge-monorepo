// Operating-system layer control. In CI the whole rebuild runs in a network namespace with only a down loopback
// interface. This control, run in the parent, tries a TCP connection to each target and reports which ones connected.
// It never throws and never leaves a socket open. This is the only module that imports the network module.
import net from 'node:net';

/** Two literal public addresses; no name lookup is needed to reach them. */
export const DEFAULT_OS_TARGETS = Object.freeze(['1.1.1.1:443', '8.8.8.8:443']);

/** @param {string} target */
function splitTarget(target) {
  const at = target.lastIndexOf(':');
  return { host: target.slice(0, at), port: Number(target.slice(at + 1)) };
}

/** @param {string} target @param {number} timeoutMs @returns {Promise<boolean>} */
function connects(target, timeoutMs) {
  return new Promise((resolve) => {
    let socket;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket?.destroy();
      resolve(value);
    };
    try {
      const { host, port } = splitTarget(target);
      // A bad target is refused before a socket exists, so nothing is left open.
      if (host === '' || !Number.isInteger(port) || port < 1 || port > 65535) return finish(false);
      socket = net.connect({ host, port });
      socket.setTimeout(timeoutMs, () => finish(false));
      socket.once('connect', () => finish(true));
      socket.once('error', () => finish(false));
    } catch {
      finish(false);
    }
  });
}

/**
 * @param {{ targets?: readonly string[], timeoutMs?: number }} [input] targets are `host:port` strings.
 * @returns {Promise<{ reachable: string[], blocked: string[] }>}
 */
export async function probeOsNetwork({ targets = DEFAULT_OS_TARGETS, timeoutMs = 3000 } = {}) {
  const reachable = [];
  const blocked = [];
  const answers = await Promise.all(targets.map((target) => connects(target, timeoutMs)));
  targets.forEach((target, index) => {
    (answers[index] ? reachable : blocked).push(target);
  });
  return { reachable, blocked };
}
