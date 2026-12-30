import { MAX_BODY_BYTES, type IRetireRunBody } from '../../contracts/index.js';
import { RETIREMENT_ENVELOPE } from '../../contracts/internal.js';
import { parseRetireRun } from '../../contracts/schemas.js';
import { readJson } from '../http/body.js';

/** Read a v1 ownership proof under the same byte budget as the original submission. */
export async function readRetireRun(
  req: Request,
  maxBodyBytes = MAX_BODY_BYTES,
): Promise<IRetireRunBody> {
  return parseRetireRun(await readJson(req, maxBodyBytes, RETIREMENT_ENVELOPE));
}
