/** Built as one file of its own and served at `/worker.js`. */
import { installWorker, type IWorkerScope } from './worker-core';

installWorker(globalThis as unknown as IWorkerScope);
