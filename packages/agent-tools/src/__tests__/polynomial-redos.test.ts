/**
 * `js/polynomial-redos` regression floor for `agent-tools`.
 *
 * Two sites: the flagged sandbox-root normaliser (alert 47) and `WebFetch`'s HTML-to-text conversion, which
 * CodeQL did **not** flag and which is the only quadratic in this slice whose input is a live response body from
 * an arbitrary URL. Each fix ships a hostile input and an equivalence test pinning the output.
 *
 * The hostile inputs are so large that the quadratic source needs many times the bound at which a test is taken
 * to hang, while a linear pass takes a fraction of a second: no stopwatch is needed to tell them apart.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyWorkspaceManifest } from '../index.js';

import type { ISandboxClient, ISandboxRunResult } from '../sandbox/types.js';
import type { IToolInvocationResult } from '../types/tool-result.js';

const SEPARATOR_PUMP = 1_000_000;
/** Just under the size at which `WebFetch` refuses a response. */
const PAGE_BYTES = 4_900_000;

/**
 * A client WITHOUT `applyManifest` — `applyWorkspaceManifest` delegates to that hook when present and would then
 * never reach `normalizeSandboxRoot`.
 */
function recordingClient(): { client: ISandboxClient; paths: string[] } {
  const paths: string[] = [];
  const ok: ISandboxRunResult = { exitCode: 0, stdout: '', stderr: '' };
  return {
    paths,
    client: {
      run: async (command: string) => {
        paths.push(command);
        return ok;
      },
      readFile: async () => '',
      writeFile: async (path: string) => {
        paths.push(path);
      },
    },
  };
}

describe('sandbox root normalisation', () => {
  it('normalises a pumped separator run in linear time', async () => {
    const { client, paths } = recordingClient();
    // The backslash conversion inside `normalizeSandboxRoot` manufactures the `/` run.
    const targetRoot = `/a${'\\'.repeat(SEPARATOR_PUMP)}b`;
    await applyWorkspaceManifest(
      client,
      { entries: { 'a.txt': { type: 'file', content: 'x' } } },
      { targetRoot },
    );
    // Compared outside `expect`, which would print megabytes on a mismatch.
    expect(paths.at(-1) === `/a${'/'.repeat(SEPARATOR_PUMP)}b/a.txt`).toBe(true);
  });

  it('strips exactly the trailing separators for ordinary input', async () => {
    const { client, paths } = recordingClient();
    await applyWorkspaceManifest(
      client,
      { entries: { 'src/a.txt': { type: 'file', content: 'x' } } },
      { targetRoot: '/workspace/sub///' },
    );
    expect(paths.join('\n')).toContain('/workspace/sub/src/a.txt');
  });

  it('still converts backslashes before stripping the trailing separators', async () => {
    const { client, paths } = recordingClient();
    await applyWorkspaceManifest(
      client,
      { entries: { 'a.txt': { type: 'file', content: 'x' } } },
      { targetRoot: '\\workspace\\sub\\\\' },
    );
    expect(paths.join('\n')).toContain('/workspace/sub/a.txt');
  });

  it('rejects a target root that is not absolute after normalisation', async () => {
    const { client } = recordingClient();
    await expect(
      applyWorkspaceManifest(client, { entries: {} }, { targetRoot: 'relative/root' }),
    ).rejects.toThrow(/must be an absolute sandbox path/);
  });
});

describe('WebFetch HTML-to-text (unflagged, remote-sourced)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    globalThis.fetch = originalFetch;
  });

  async function fetchHtml(html: string): Promise<IToolInvocationResult> {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => 'text/html; charset=utf-8' },
      // `TextEncoder`, not `Buffer.from(html).buffer` — a Buffer is a view into a shared pool, so `.buffer`
      // hands the decoder every neighbouring allocation as well.
      arrayBuffer: () => Promise.resolve(new TextEncoder().encode(html).buffer),
    } as unknown as Response);
    const { createWebFetchTool } = await import('../builtins/web-fetch-tool.js');
    const webFetchTool = createWebFetchTool({
      egress: { deps: { lookup: async () => ['93.184.216.34'], fetch: globalThis.fetch } },
    });
    const result = await webFetchTool.execute({ url: 'https://example.com/' } as Parameters<
      typeof webFetchTool.execute
    >[0]);
    const raw =
      typeof result === 'object' && result !== null && 'data' in result
        ? String((result as { data: unknown }).data)
        : String(result);
    return JSON.parse(raw) as IToolInvocationResult;
  }

  it.each(['<', '<script'])('converts a page of unclosed `%s` in linear time', async (opener) => {
    const page = opener.repeat(PAGE_BYTES / opener.length);
    const result = await fetchHtml(page);
    expect(result.success).toBe(true);
    // Nothing in the page is a whole tag, so all of it is text.
    expect(result.output === page).toBe(true);
  });

  it('keeps the extracted text for a well-formed page', async () => {
    const page =
      '<html><head><style>body{color:red}</style><SCRIPT>var x = 1 < 2;</SCRIPT></head>' +
      '<body><p class="a">Hi &amp; bye</p><!-- note --></body></html>';
    expect((await fetchHtml(page)).output).toBe('Hi & bye');
  });

  it('leaves a literal `<>` in the text, as the previous regex did', async () => {
    expect((await fetchHtml('<p>a &lt;&gt; b</p>')).output).toBe('a <> b');
    expect((await fetchHtml('<p>a<>b</p>')).output).toBe('a<>b');
  });
});
