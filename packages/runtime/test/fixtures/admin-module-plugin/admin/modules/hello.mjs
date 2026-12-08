// Fixture module for the end-to-end test. No imports, no network: it only uses the container and the host it is given.
export default {
  async mount(container, host) {
    const p = container.ownerDocument.createElement('p');
    const answer = await host.api.fetch('/api/admin/session');
    p.textContent = `${host.t('hello.greeting')} ${answer.status}`;
    container.append(p);
    host.announce('Hello module ready');
    return {
      unmount() {
        p.remove();
      },
    };
  },
};
