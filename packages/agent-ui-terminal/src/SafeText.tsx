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
 * Ink shows a child string through `Text` and `Transform`, and this is the only module that takes
 * either. Its `Text` shows one more string, the label a screen reader gets in place of the children,
 * and both components here sanitize that. `safe-text-single-entry.test.tsx` reads every other product
 * file and fails on one that goes around this module, or that gives `RenderedText` anything to show
 * but the output of a renderer that sanitizes.
 */

import { Text as InkText } from 'ink';
import React, { cloneElement, createElement, Fragment, isValidElement } from 'react';

import { sanitizeTerminalText } from './sanitize-terminal-text.js';

import type { ReactNode } from 'react';

type TInkTextProps = React.ComponentProps<typeof InkText>;

function sanitizeChild(child: ReactNode): ReactNode {
  if (typeof child === 'string') return sanitizeTerminalText(child);
  if (typeof child !== 'object' || child === null) return child;
  if (Symbol.iterator in child) return Array.from(child, sanitizeChild);
  // A fragment has no render of its own: what it holds stands in this text.
  if (isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment)
    return cloneElement(child, undefined, ...sanitizeChildren(child.props.children));
  // A nested <Text> sanitizes its own string children on its own render.
  return child;
}

/**
 * The children of one element, sanitized, to hand on one by one as JSX does: React takes an array for
 * a list, asks for keys on the console, and Ink prints that into the interface.
 */
function sanitizeChildren(children: ReactNode): ReactNode[] {
  return (Array.isArray(children) ? (children as ReactNode[]) : [children]).map(sanitizeChild);
}

/** The props with the label sanitized: no renderer here makes one, so it is never styled. */
function withSafeLabel(props: TInkTextProps): TInkTextProps {
  const label = props['aria-label'];
  return label ? { ...props, 'aria-label': sanitizeTerminalText(label) } : props;
}

/**
 * Ink's `Text`, with every string it is given to show sanitized for the terminal: its children, and
 * the label a screen reader gets in their place. Same props, same output shape.
 */
export function SafeText(props: TInkTextProps): React.JSX.Element {
  const { children, ...rest } = withSafeLabel(props);
  return createElement(InkText, rest, ...sanitizeChildren(children));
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
 *
 * All of this is about the children. The label is sanitized as `SafeText` sanitizes it.
 */
export function RenderedText(props: TInkTextProps): React.JSX.Element {
  return <InkText {...withSafeLabel(props)} />;
}

/** Call sites keep writing `<Text>`; the name resolves to the boundary rather than to Ink. */
export { SafeText as Text };
