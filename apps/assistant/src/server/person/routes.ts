/** Finds the part that answers a request of the person's pages, and turns refusals into answers. */
import type { IErrorBody, TErrorCode } from '../../shared/contract';
import { Refusal, type IFeature, type IRouteInput } from './feature';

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
};

export function refusalBody(code: TErrorCode): IErrorBody {
  return { error: { code, message: code } };
}

type TAnyHandler = (input: IRouteInput<never>) => unknown;
interface IRouteRow {
  method: string;
  path: RegExp;
  handler: TAnyHandler;
}

export function createRouter(
  features: readonly IFeature[],
  log: (event: string, detail: Record<string, unknown>) => void,
): (request: IPersonRequest) => Promise<IPersonAnswer> {
  const rows: IRouteRow[] = features.flatMap((feature) =>
    Object.entries(feature.routes ?? {}).map(([name, handler]) => {
      const [method = '', path = ''] = name.split(' ');
      return {
        method,
        path: new RegExp(`^${path.replaceAll(':id', '([A-Za-z0-9_-]{1,64})')}$`, 'u'),
        handler: handler as TAnyHandler,
      };
    }),
  );
  return async (request) => {
    const named = rows.filter((row) => row.path.test(request.path));
    const row = named.find((candidate) => candidate.method === request.method);
    if (!row) return { status: named.length > 0 ? 405 : 404, body: refusalBody('not_found') };
    const params = row.path.exec(request.path)?.slice(1) ?? [];
    try {
      const body = await row.handler({
        params,
        query: request.query,
        body: request.body,
        session: request.session,
      } as unknown as IRouteInput<never>);
      return { status: 200, body };
    } catch (error) {
      if (error instanceof Refusal)
        return { status: STATUS[error.code], body: refusalBody(error.code) };
      log('failed', {
        what: `${request.method} ${row.path.source}`,
        kind: error instanceof Error ? error.name : 'unknown',
      });
      return { status: 503, body: refusalBody('unavailable') };
    }
  };
}
