import { renderMarkdown } from '../render-markdown.js';
import { useScreenReader } from '../screen-reader-context.js';
import { useSyntaxHighlighting, useTheme } from '../theme/index.js';

import type { IRenderMarkdownOptions } from '../render-markdown.js';

/** What a call site still decides. The three appearance inputs are no longer among them. */
export type TRenderMarkdownExtras = Omit<
  IRenderMarkdownOptions,
  'theme' | 'syntaxHighlighting' | 'screenReader'
>;

/**
 * Markdown rendered with this surface's resolved appearance.
 *
 * The three inputs every render site needs — the theme, the syntax-highlighting setting and
 * screen-reader mode — are bound here instead of at each call. That is a deliberate removal of an
 * obligation rather than a convenience: a call site that left out the syntax-highlighting setting
 * would make `/theme syntax off` report success and change nothing, and a check that every call
 * site passes it can only look for something that stands in for that — the prop appears in the
 * file, the identifier occurs N times.
 *
 * With the binding there is no per-call-site argument left to forget. What remains to check is that
 * nothing outside this module imports `renderMarkdown`, which is a property rather than a proxy for
 * one (`palette-consistency.test.ts`).
 *
 * Screen-reader mode is bound too, uniformly. `StreamingIndicator` does not need it — it returns
 * its collapsed line before it reaches any markdown — but binding it for everyone leaves a reader
 * no such coincidence to reconstruct.
 */
export function useRenderMarkdown(): (md: string, extras?: TRenderMarkdownExtras) => string {
  const theme = useTheme();
  const syntaxHighlighting = useSyntaxHighlighting();
  const screenReader = useScreenReader();
  return (md, extras = {}) =>
    renderMarkdown(md, { ...extras, theme, syntaxHighlighting, screenReader });
}
