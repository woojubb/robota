/**
 * The one way this package mounts a tree on the terminal.
 *
 * Ink catches what a tree throws while it renders and shows the message on a screen of its own, with
 * its own `Text`: past `SafeText`, whatever outside text the message quotes. A string put straight
 * into a `Box` gets there too, because Ink quotes it in the error it throws. The boundary here stands
 * inside Ink's, so the error stops at it. It shows the message through `SafeText`, and ends the app
 * with the call Ink's own boundary makes, so whoever waits for the exit gets the same error.
 *
 * `safe-text-single-entry.test.tsx` fails on any other product file that takes `render` from Ink.
 */

import { Box, render, useApp } from 'ink';
import React from 'react';

import { Text } from './SafeText.js';

import type { Instance, RenderOptions } from 'ink';

/** A line of a stack that names a place in the code, and not the message, which stands above them. */
const STACK_FRAME = /^\s+at\s/u;

/**
 * The message and the places of what was thrown. That can be any value, and what throws here in turn
 * would go to Ink's own screen.
 */
function describe(thrown: unknown): { readonly message: string; readonly frames: string[] } {
  try {
    const { message, stack } = Object(thrown) as { message?: unknown; stack?: unknown };
    return {
      message: typeof message === 'string' ? message : String(thrown),
      frames:
        typeof stack === 'string' ? stack.split('\n').filter((line) => STACK_FRAME.test(line)) : [],
    };
  } catch {
    return { message: 'A value that cannot be read was thrown.', frames: [] };
  }
}

function RenderFailure({ thrown }: { readonly thrown: unknown }): React.ReactElement {
  const { message, frames } = describe(thrown);
  return (
    <Box flexDirection="column" padding={1}>
      <Box gap={1}>
        <Text inverse> ERROR </Text>
        <Text>{message}</Text>
      </Box>
      {frames.length > 0 && (
        <Box marginTop={1}>
          <Text dimColor>{frames.join('\n')}</Text>
        </Box>
      )}
    </Box>
  );
}

interface IBoundaryProps {
  readonly onFailure: (thrown: unknown) => void;
  readonly children: React.ReactNode;
}

interface IBoundaryState {
  /** Holds what was thrown, which may itself be `undefined`. */
  readonly failure?: { readonly thrown: unknown };
}

/** A class, because React gives a function component no way to catch what its children throw. */
class RenderErrorBoundary extends React.Component<IBoundaryProps, IBoundaryState> {
  static getDerivedStateFromError(thrown: unknown): IBoundaryState {
    return { failure: { thrown } };
  }

  override state: IBoundaryState = {};

  override componentDidCatch(thrown: unknown): void {
    this.props.onFailure(thrown);
  }

  override render(): React.ReactNode {
    const { failure } = this.state;
    return failure === undefined ? this.props.children : <RenderFailure thrown={failure.thrown} />;
  }
}

function EndsOnRenderError({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { exit } = useApp();
  return <RenderErrorBoundary onFailure={exit}>{children}</RenderErrorBoundary>;
}

/** What a mounted tree offers. Ink's `rerender` is left out: it would replace the boundary as well. */
type TMountedTree = Pick<Instance, 'clear' | 'unmount' | 'waitUntilExit' | 'waitUntilRenderFlush'>;

/** Ink's `render`, for a tree whose errors are shown sanitized. */
export function renderTree(tree: React.ReactElement, options: RenderOptions): TMountedTree {
  const { clear, unmount, waitUntilExit, waitUntilRenderFlush } = render(
    <EndsOnRenderError>{tree}</EndsOnRenderError>,
    options,
  );
  return { clear, unmount, waitUntilExit, waitUntilRenderFlush };
}
