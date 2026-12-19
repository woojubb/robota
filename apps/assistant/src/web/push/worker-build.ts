/**
 * Serves and builds `/worker.js`. A browser finds a service worker by its address, so the file keeps one
 * name, and it runs as a plain script, so everything it needs is put into it.
 */
import { build, type Plugin } from 'vite';

const FILE = 'worker.js';

async function bundle(entry: string): Promise<string> {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    build: {
      write: false,
      lib: { entry, formats: ['iife'], name: 'worker', fileName: () => FILE },
    },
  });
  const [first] = [built].flat();
  const chunk = first && 'output' in first ? first.output[0] : undefined;
  if (!chunk) throw new Error('The worker of the notifications was not built');
  return chunk.code;
}

export function pushWorker(entry: string): Plugin {
  return {
    name: 'assistant:push-worker',
    configureServer(server) {
      server.middlewares.use(`/${FILE}`, (_request, response, next) => {
        bundle(entry).then((code) => {
          response.setHeader('content-type', 'text/javascript; charset=utf-8');
          response.end(code);
        }, next);
      });
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: FILE, source: await bundle(entry) });
    },
  };
}
