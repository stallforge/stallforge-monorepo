// Signal handling for the process entry. The first SIGTERM or SIGINT starts a graceful shutdown; a second one exits at once with code 1.
import { EXIT } from '../runtime/exit-codes.mjs';

export function installSignalHandlers({ shutdown, logger, proc = process, signals = ['SIGTERM', 'SIGINT'] }) {
  let received = 0;
  const onSignal = (signal) => {
    received += 1;
    if (received > 1) {
      logger.error('second_signal_exit', { signal });
      proc.exit(EXIT.failure);
      return;
    }
    logger.info('signal_received', { signal });
    shutdown(signal).then(
      (outcome) => proc.exit(outcome?.ok === false ? EXIT.failure : EXIT.ok),
      (error) => {
        logger.error('shutdown_failed', { error });
        proc.exit(EXIT.failure);
      },
    );
  };
  const fatal = (name) => (error) => {
    logger.error(name, { error });
    proc.exit(EXIT.failure);
  };
  const handlers = [
    ...signals.map((signal) => [signal, onSignal]),
    ['uncaughtException', fatal('uncaught_exception')],
    ['unhandledRejection', fatal('unhandled_rejection')],
  ];
  for (const row of handlers) {
    const event = /** @type {any} */ (row[0]);
    const handler = /** @type {any} */ (row[1]);
    proc.on(event, handler);
  }
  return () => {
    for (const row of handlers) {
      const event = /** @type {any} */ (row[0]);
      const handler = /** @type {any} */ (row[1]);
      proc.off(event, handler);
    }
  };
}
