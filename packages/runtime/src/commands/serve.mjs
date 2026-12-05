// Starts the server. Configuration problems print to the error output and exit 2; other boot failures are logged and exit 1 (2 when the error says so).
import { loadConfig } from '../config/index.mjs';
import { createKernel } from '../kernel/assemble.mjs';
import { bootExitCode } from '../kernel/errors.mjs';
import { defaultImageDir } from '../kernel/image-dir.mjs';
import { installSignalHandlers } from '../kernel/signals.mjs';
import { createLogger } from '../log/index.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';
import { assertNodeSupported } from '../runtime/node-policy.mjs';

export async function serve({ env, stderr }) {
  let config;
  try {
    assertNodeSupported();
    config = loadConfig(env);
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    stderr.write(`${err.message}\n`);
    return EXIT.config;
  }
  const logger = createLogger({ level: config.logLevel });
  let kernel;
  try {
    kernel = await createKernel({ config, logger, imageDir: defaultImageDir() });
    await kernel.start();
  } catch (error) {
    logger.error('boot_failed', { error });
    return bootExitCode(error);
  }
  if (kernel.degraded === true) {
    installSignalHandlers({ shutdown: kernel.shutdown, logger });
    const recovered = await kernel.recovered;
    logger.info('degraded_recovered', { action: recovered?.action ?? null });
    try {
      kernel = await createKernel({ config, logger, imageDir: defaultImageDir() });
      await kernel.start();
    } catch (error) {
      logger.error('boot_failed', { error });
      return bootExitCode(error);
    }
  }
  installSignalHandlers({ shutdown: kernel.shutdown, logger });
  return null;
}
