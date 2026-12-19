/** Answers with a page the web build made, under the headers every page of a service carries. */

/** A page loads its own files and nothing else; scripts and styles inside the HTML do not run. */
export function contentPolicy(allows: { workers?: boolean; framedBy?: string } = {}): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    ...(allows.workers ? ["worker-src 'self'"] : []),
    "base-uri 'none'",
    "form-action 'self'",
    `frame-ancestors ${allows.framedBy ?? "'none'"}`,
  ].join('; ');
}

/** `own` are the service's choices: its policy, what it tells other sites, and what one page adds. */
export function pageHeaders(
  own: { 'content-security-policy': string; 'referrer-policy': string } & Record<string, string>,
): Headers {
  return new Headers({
    'content-type': 'text/html; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-cache',
    ...own,
  });
}

export interface IAssets {
  fetch(request: Request): Promise<Response>;
}

/** The built file as a page. `undefined`: the build made no such file, which is for the service to say. */
export async function builtPage(
  assets: IAssets,
  url: URL,
  page: {
    file: string;
    headers: Headers;
    status?: number;
    /** Puts into the html what only the server knows. */
    fill?: (html: string) => string;
  },
): Promise<Response | undefined> {
  const asset = await assets.fetch(new Request(new URL(`/${page.file}`, url)));
  if (!asset.ok) return undefined;
  const body = page.fill ? page.fill(await asset.text()) : asset.body;
  return new Response(body, { status: page.status ?? 200, headers: page.headers });
}
