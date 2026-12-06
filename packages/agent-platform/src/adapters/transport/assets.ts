export interface IConsoleFile {
  type: string;
  body: string;
}

/** Console files by request path. Embedded at build time, so any runtime can serve them without a file system. */
export type TConsoleFiles = Record<string, IConsoleFile>;

export type TAssets = (path: string) => Promise<Response | undefined>;

/** Serve a set of embedded files with headers that keep the page self-contained. */
export function staticAssets(files: TConsoleFiles): TAssets {
  return async (path) => {
    const file = files[path];
    if (!file) return undefined;
    return new Response(file.body, {
      headers: {
        'content-type': file.type,
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    });
  };
}
