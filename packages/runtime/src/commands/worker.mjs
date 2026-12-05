import { EXIT } from '../runtime/exit-codes.mjs';

export async function worker({ stderr }) {
  stderr.write(
    'the worker role is reserved: background jobs run inside the serve command, and a separate worker needs a shared cache plugin that does not exist yet\n',
  );
  return EXIT.config;
}
