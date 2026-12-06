// The test-harness network option of the slot suites and the testkit adapter: a fake provider for a plugin's
// outbound calls, handed to the fake host. Anything else is a mistake in the test.
export function checkNetworkOption(network) {
  if (network === undefined) return;
  const plain = network !== null && typeof network === 'object' && Object.getPrototypeOf(network) === Object.prototype;
  if (!plain) throw new TypeError('network must be a plain object');
  for (const [key, value] of Object.entries(network)) {
    if (key === 'fetchImpl' && typeof value === 'function') continue;
    if (key === 'allowLoopback' && typeof value === 'boolean') continue;
    throw new TypeError(`network.${key} is not a fetchImpl function or an allowLoopback boolean`);
  }
}
