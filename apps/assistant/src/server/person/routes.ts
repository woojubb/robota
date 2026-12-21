/** Finds the part that answers a request of the person's pages, and turns refusals into answers. */
import { bindContract, type IRoute } from '@robota-sdk/service-kit/contract';

import type { IErrorBody, TErrorCode } from '../../shared/contract';
import { Refusal } from './feature';

export interface IPersonRequest {
  method: string;
  /** Below `/api/me`. */
  path: string;
  query: Record<string, string>;
  body: Record<string, unknown>;
  session: string;
}
export interface IPersonAnswer {
  status: number;
  body: unknown;
}

export const STATUS: Readonly<Record<TErrorCode, number>> = {
  invalid: 400,
  signed_out: 401,
  code_wrong: 401,
  code_expired: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  past: 422,
  full: 422,
  codes_daily_limit: 429,
  rate_limited: 429,
  person_daily_limit: 429,
  service_daily_limit: 429,
  unavailable: 503,
  sign_in_required: 422,
};

export function refusalBody(code: TErrorCode): IErrorBody {
  return { error: { code, message: code } };
}

type TAnyHandler = (input: {
  params: readonly string[];
  query: Record<string, string>;
  body: Record<string, unknown>;
  session: string;
}) => unknown;
type TPersonRoutes = Readonly<Record<string, IRoute>>;

export function createRouter<R extends TPersonRoutes>(
  routes: R,
  handlers: { readonly [K in keyof R]: unknown },
  log: (event: string, detail: Record<string, unknown>) => void,
): (request: IPersonRequest) => Promise<IPersonAnswer> {
  const bound = bindContract(
    { person: routes },
    { person: handlers },
    (name, value) => name === 'id' && /^[A-Za-z0-9_-]{1,64}$/u.test(value),
  );
  return async (request) => {
    const match = bound.find(request);
    if (!match)
      return { status: bound.hasPath(request.path) ? 405 : 404, body: refusalBody('not_found') };
    const params = match.route.path
      .split('/')
      .filter((segment) => segment.startsWith(':'))
      .map((segment) => match.params[segment.slice(1)] ?? '');
    try {
      const body = await (match.handler as TAnyHandler)({
        params,
        query: request.query,
        body: request.body,
        session: request.session,
      });
      return { status: 200, body };
    } catch (error) {
      if (error instanceof Refusal)
        return { status: STATUS[error.code], body: refusalBody(error.code) };
      log('failed', {
        what: `${request.method} ^${match.route.path.replaceAll(':id', '([A-Za-z0-9_-]{1,64})')}$`,
        kind: error instanceof Error ? error.name : 'unknown',
      });
      return { status: 503, body: refusalBody('unavailable') };
    }
  };
}
