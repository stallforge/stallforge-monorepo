// The audit rows the kernel writes, in the words the host conformance cases use.
export function conformanceAuditView(entries) {
  const view = [];
  for (const entry of entries) {
    const actorId = entry.actor?.id ?? null;
    if (entry.action === 'capability.denied')
      view.push({ plugin: actorId, action: 'capability_denied', outcome: 'denied', details: entry.details });
    else if (entry.action === 'plugin.deactivate' && entry.details?.reason === 'breaker')
      view.push({
        plugin: entry.details.name,
        action: 'plugin_deactivated',
        outcome: 'deactivated',
        details: entry.details,
      });
    else if (entry.actor?.type === 'plugin' && entry.action.startsWith('plugin.'))
      view.push({
        plugin: actorId,
        action: entry.action.slice('plugin.'.length),
        outcome: entry.outcome,
        details: entry.details?.details ?? null,
      });
  }
  return view;
}
