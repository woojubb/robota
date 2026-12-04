import { configuration } from './config.js';
import { createRuntime } from './server.js';

try {
  process.umask(0o077);
  const cfg = configuration(process.env);
  const app = createRuntime(cfg);
  app.server.listen(7360, cfg.bind);
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    void app.close().catch(() => {
      process.exitCode = 1;
    });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} catch {
  console.error(
    'Agent runtime could not initialize. Check runtime settings, state version and volume ownership.',
  );
  process.exitCode = 1;
}
