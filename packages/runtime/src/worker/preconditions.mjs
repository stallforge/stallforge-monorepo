// Worker start refusals: PostgreSQL active and shared cache polling required.
export class WorkerRefusal extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'WorkerRefusal';
    this.exitCode = 2;
  }
}

/**
 * @param {{ config: { cachePollMs: number }, record: { provider: string, state: string } | null }} input
 */
export function checkWorkerSetup({ config, record }) {
  if (config.cachePollMs === 0) {
    throw new WorkerRefusal('the worker needs shared cache invalidation polling; set the cache poll interval above 0');
  }
  if (record === null || record.provider !== 'postgres' || record.state !== 'active') {
    throw new WorkerRefusal(
      `the worker needs an active PostgreSQL database; the system store reports ${record?.provider ?? 'no boot record'} (${record?.state ?? 'none'})`,
    );
  }
}
