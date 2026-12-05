// Load order: Kahn's algorithm. Among plugins that are ready at the same moment a required one goes first, then names in
// alphabetical order. Dependencies on plugins that are not in the input are ignored here (the boot pipeline refuses them).
export function topoSort(nodes) {
  const names = new Set(nodes.map((node) => node.name));
  const required = new Map(nodes.map((node) => [node.name, node.required === true]));
  const waiting = new Map(nodes.map((node) => [node.name, 0]));
  const dependents = new Map(nodes.map((node) => [node.name, []]));
  for (const node of nodes) {
    for (const dependency of node.dependencies) {
      if (!names.has(dependency.plugin)) continue;
      waiting.set(node.name, waiting.get(node.name) + 1);
      dependents.get(dependency.plugin).push(node.name);
    }
  }
  const rank = (a, b) => Number(required.get(b)) - Number(required.get(a)) || (a < b ? -1 : a > b ? 1 : 0);
  const ready = nodes
    .filter((node) => waiting.get(node.name) === 0)
    .map((node) => node.name)
    .sort(rank);
  const order = [];
  while (ready.length > 0) {
    const name = ready.shift();
    order.push(name);
    for (const next of dependents.get(name)) {
      waiting.set(next, waiting.get(next) - 1);
      if (waiting.get(next) === 0) {
        ready.push(next);
        ready.sort(rank);
      }
    }
  }
  const placed = new Set(order);
  return {
    order,
    cyclic: nodes
      .map((node) => node.name)
      .filter((name) => !placed.has(name))
      .sort(),
  };
}
