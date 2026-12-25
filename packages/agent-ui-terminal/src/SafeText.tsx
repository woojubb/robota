/**
 * `SafeText` — the ONE way a string reaches the terminal from this package.
 *
 * Untrusted text — model output, tool stdout, file contents, plugin-supplied names — must not reach
 * the terminal through Ink's `<Text>`. "Sanitized" as a property of individual lines of code leaves
 * sites uncovered, and a site added later by someone who never read this is covered by nothing.
 *
 * This component is the boundary instead: every string child is passed through
 * `sanitizeTerminalText` before Ink sees it. For the many constant labels that is a no-op, and that
 * is the point — the boundary is not "the sites judged to carry untrusted text", because that
 * judgement is easy to get wrong.
 *
 * Ink shows a string through `Text` and `Transform`, and this is the only module that takes either.
 * `safe-text-single-entry.test.tsx` reads every other product file and fails on one that goes around
 * it, or that gives `RenderedText` anything but the output of a renderer that sanitizes.
 */

import { Text as InkText } from 'ink';
import React from 'react';

import { sanitizeTerminalText } from './sanitize-terminal-text.js';

import type { ReactNode } from 'react';

type TInkTextProps = React.ComponentProps<typeof InkText>;

function sanitizeChildren(children: ReactNode): ReactNode {
  if (typeof children === 'string') return sanitizeTerminalText(children);
  if (typeof children === 'number' || typeof children === 'boolean') return children;
  if (children === null || children === undefined) return children;
  if (Array.isArray(children)) return children.map((child) => sanitizeChildren(child));
  // A nested element (another <Text>, a <Box>) sanitizes its own string children on its own render.
  return children;
}

/** Ink's `Text`, with every string child sanitized for the terminal. Same props, same output shape. */
export function SafeText(props: TInkTextProps): React.JSX.Element {
  const { children, ...rest } = props;
  return <InkText {...rest}>{sanitizeChildren(children)}</InkText>;
}

/**
 * Ink's `Text` for a string THIS PACKAGE'S OWN RENDERER produced from already-sanitized input.
 *
 * `renderMarkdown` sanitizes the untrusted markdown BEFORE `marked-terminal` styles it, and the
 * SGR colour in its output (the theme's diff pairs, heading emphasis) is the renderer's
 * own, not the model's. Routing that output through `SafeText` would strip the styling the renderer
 * just applied — the diff colours vanish exactly that way. The boundary holds as long as the only
 * strings that reach this component are ones a renderer here built from sanitized text.
 *
 * PERMITTED here: a string this package's own renderer built from already-sanitized input — today
 * that is `renderMarkdown(...)` and the input line `CjkTextInput` draws, and both sanitize before
 * they style. FORBIDDEN here: any string that has not passed a sanitizer — raw model output, tool
 * stdout, file contents, plugin names, a template that interpolates one of those — which goes
 * through `SafeText`/`Text` instead. The mirror rule holds too: `renderMarkdown(...)` must NOT be a
 * child of `SafeText`/`Text`, whose sanitizer would strip the renderer's own SGR.
 */
export function RenderedText(props: TInkTextProps): React.JSX.Element {
  return <InkText {...props} />;
}

/** Call sites keep writing `<Text>`; the name resolves to the boundary rather than to Ink. */
export { SafeText as Text };
