// Applies the core migrations to the data folder and exits. Plugin tables are applied when a plugin loads.
import { loadConfig } from '../config/index.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';
import { prepareSystemStore } from '../store/index.mjs';

export async function migrate({ env, stdout, stderr }) {
  let config;
  try {
    config = loadConfig(env);
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    stderr.write(`${err.message}\n`);
    return EXIT.config;
  }
  const { store, applied } = await prepareSystemStore({ dataDir: config.paths.dataDir });
  await store.close();
  stdout.write(`${JSON.stringify({ applied: applied.map((item) => item.id) })}\n`);
  return EXIT.ok;
}
