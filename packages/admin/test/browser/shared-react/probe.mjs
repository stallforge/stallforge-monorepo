// Runs in the page. It writes one JSON object into #out for the tool to read from the dumped DOM.
import * as hostShared from 'react';

const violations = [];
document.addEventListener('securitypolicyviolation', (event) => {
  violations.push({ directive: event.violatedDirective, blocked: event.blockedURI });
});
const out = {};
const origin =
  document.querySelector('meta[name=plugin-origin]')?.content ?? new URL(location.href).searchParams.get('plugin');

async function attempt(name, fn) {
  const before = violations.length;
  try {
    out[name] = { ok: true, ...(await fn()), violations: violations.slice(before) };
  } catch (error) {
    out[name] = { ok: false, error: String(error?.message ?? error), violations: violations.slice(before) };
  }
}

await attempt('import', async () => {
  const mod = await import(`${origin}/ok.mjs`);
  mod.default.mount(document.getElementById('host'));
  return {
    sameInstance: mod.sharedId === hostShared.instanceId,
    hostId: hostShared.instanceId,
    moduleId: mod.sharedId,
  };
});
await attempt('nocors', async () => {
  await import(`${origin}/nocors.mjs`);
  return {};
});
await attempt('eval', async () => {
  const mod = await import(`${origin}/eval.mjs`);
  return { evalBlocked: mod.evalBlocked, inlineBlocked: mod.inlineBlocked };
});
// Violation events are queued as tasks; give them one turn before the page reports.
await new Promise((resolve) => setTimeout(resolve, 200));
out.allViolations = violations;
document.getElementById('out').textContent = JSON.stringify(out);
