/**
 * The routes whose feature has not declared its own yet: the connectors'. The shared loopback GUI
 * server reaches the API only for the browser holding the access cookie, and only with the write header
 * for anything that changes state, so this module decides what, not who. Each feature that takes its
 * routes leaves here.
 */
import { RefusedError } from '../kernel/refused.js';

import type { TConnectorsApi } from '../../connectors/connection.js';
import type { TPersonalApi } from './router.js';

export interface IPersonalApiOptions {
  /** The connectors' routes: connect, disconnect, what each may do. */
  readonly connectors: TConnectorsApi;
}

export function createPersonalApi(options: IPersonalApiOptions): TPersonalApi {
  return async (request) => {
    try {
      if (request.segments[0] === 'connectors') {
        const answered = await options.connectors(request);
        if (answered !== undefined) return answered;
      }
      return { status: 404, body: { error: 'not found' } };
    } catch (error) {
      if (error instanceof RefusedError)
        return { status: error.status, body: { error: error.message, ...error.extra } };
      throw error;
    }
  };
}
