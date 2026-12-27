/** A fixed read for people without a remote MCP endpoint. Neither the model nor a service chooses a URL. */
import { cut, oneLine, visible } from '@robota-sdk/service-kit';

import { refuse } from '../person/feature';
import { boundedJson } from './discovery';

export const ASSIGNED_ISSUES = 'https://api.github.com/issues?filter=assigned&state=open&per_page=10';
const USER = 'https://api.github.com/user';
const TOOL = 'list_assigned_issues';
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

async function read(url: typeof USER | typeof ASSIGNED_ISSUES, token: string) {
  const signal = AbortSignal.timeout(5_000);
  const response = await fetch(url, {
    method: 'GET', signal, redirect: 'manual',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: 'Bearer ' + token,
      'user-agent': 'robota-desk',
      'x-github-api-version': '2026-03-10',
    },
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    // A forbidden issue read can be a rate limit or a missing permission on a valid token.
    const signIn = response.status === 401 || (url === USER && response.status === 403);
    refuse(signIn ? 'sign_in_required' : 'unavailable');
  }
  const result = await boundedJson(response, signal);
  if (JSON.stringify(result).includes(token)) refuse('unavailable');
  return result;
}

/** Checking the token identifies the account. Issue titles are read only after a separate approval. */
export async function checkAccount(token: string) {
  const user = await read(USER, token);
  if (!object(user) || typeof user['login'] !== 'string' || !/^[a-z0-9_-]{1,100}$/iu.test(user['login']))
    refuse('unavailable');
  return {
    server: 'GitHub · ' + user['login'],
    tools: [{
      name: TOOL, readOnly: true,
      description: 'Read titles, numbers and repositories of up to ten open issues or pull requests assigned to me.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }],
  };
}

export function canListIssues(tool: string, args: Record<string, unknown>): boolean {
  return tool === TOOL && Object.keys(args).length === 0;
}

export async function listAssignedIssues(token: string): Promise<string> {
  const issues = await read(ASSIGNED_ISSUES, token);
  if (!Array.isArray(issues) || issues.length > 10) refuse('unavailable');
  const titles = issues.map((item: unknown) => {
    if (!object(item) || typeof item['title'] !== 'string' || !Number.isSafeInteger(item['number']) ||
        !object(item['repository'])) refuse('unavailable');
    const repository = item['repository']['full_name'];
    if (typeof repository !== 'string' || !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u.test(repository))
      refuse('unavailable');
    return {
      repository, number: item['number'],
      kind: item['pull_request'] ? 'pull request' : 'issue',
      title: cut(oneLine(visible(item['title'])), 200),
    };
  });
  const result = JSON.stringify(titles);
  if (result.includes(token)) refuse('unavailable');
  return result;
}
