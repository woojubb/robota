/**
 * What the package's own entries do with an error thrown while they render.
 *
 * Ink shows such an error itself, unsanitized; `safe-text-single-entry.test.tsx` measures that. Here
 * the tree is mounted the way a person's terminal gets it, so a mount that went past the boundary
 * would put the link in the message on the terminal.
 */
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import * as Ink from 'ink';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderApp, renderAttachedApp } from '../render.js';
import { renderTree } from '../render-tree.js';
import { renderSupervisedSessionView } from '../SupervisedSessionView.js';
import { FakeTtyStdin, FakeTtyStdout } from './helpers/fake-tty.js';

import type { ITuiCliAdapter } from '../tui-cli-adapter.js';
import type { ISupervisedViewRow } from '../SupervisedSessionView.js';
import type { IAIProvider } from '@robota-sdk/agent-core';
import type { ReactElement } from 'react';

/** An OSC 8 hyperlink, which Ink passes on to the terminal. */
const OUTSIDE = 'before\u001b]8;;https://evil.example\u0007click\u001b]8;;\u0007after';

const app = vi.hoisted(() => ({ render: (): ReactElement => null as never }));
const terminal = vi.hoisted(() => ({ streams: {} as import('ink').RenderOptions }));

vi.mock('../App.js', () => ({ default: () => app.render() }));
vi.mock('ink', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ink')>();
  const render: typeof actual.render = (tree, options) =>
    actual.render(tree, { ...options, ...terminal.streams, patchConsole: false });
  return { ...actual, render };
});

let stdout: FakeTtyStdout;
beforeEach(() => {
  stdout = new FakeTtyStdout();
  terminal.streams = { stdout: stdout.asInkStdout(), stdin: new FakeTtyStdin().asInkStdin() };
});

function throws(thrown: unknown): never {
  throw thrown;
}

const cliAdapter = {} as ITuiCliAdapter;

const ENTRIES: readonly (readonly [string, (render: () => ReactElement) => Promise<unknown>])[] = [
  [
    'renderApp',
    (render) => {
      app.render = render;
      const host = createTestFrameworkHost();
      return renderApp({ host, cwd: '/tmp/project', provider: {} as IAIProvider, cliAdapter });
    },
  ],
  [
    'renderAttachedApp',
    (render) => {
      app.render = render;
      const connection = { send: () => {}, subscribe: () => () => {}, onClose: () => () => {} };
      return renderAttachedApp({
        cwd: '/tmp/project',
        cliAdapter,
        connection,
        sessionLabel: 'session',
        driverId: 'driver',
      });
    },
  ],
  [
    'renderSupervisedSessionView',
    (render) => {
      const row = { id: 'a', generation: '1', state: 'working' } as unknown as ISupervisedViewRow;
      // Read by the render of the row and by nothing before it.
      Object.defineProperty(row, 'name', { get: render, enumerable: true });
      return renderSupervisedSessionView({ loadRows: async () => [row], screenReader: false });
    },
  ],
];

describe('an error thrown while rendering', () => {
  it.each(ENTRIES)('is shown sanitized by %s, and reported to its caller', async (_name, mount) => {
    const error = new Error(OUTSIDE);
    await expect(mount(() => throws(error))).rejects.toBe(error);
    expect(stdout.stream()).toContain('ERROR');
    expect(stdout.stream()).toContain('beforeclickafter');
    expect(stdout.stream()).not.toContain('evil.example');
  });

  it('is shown sanitized when Ink throws it, for a string that stands in no text', async () => {
    const [, mount] = ENTRIES[0]!;
    const inBox = mount(() => <Ink.Box>{OUTSIDE}</Ink.Box>);
    await expect(inBox).rejects.toThrow('must be rendered inside <Text>');
    expect(stdout.stream()).toContain('beforeclickafter');
    expect(stdout.stream()).not.toContain('evil.example');
  });

  it.each([
    ['an error', new Error('failed')],
    ['a string', 'failed'],
  ])('ends the app as Ink itself would when it is %s', async (_kind, thrown) => {
    const Fails = (): ReactElement => throws(thrown);
    const end = (instance: Pick<Ink.Instance, 'waitUntilExit'>): Promise<unknown> =>
      instance.waitUntilExit().then(
        (value) => ({ resolved: value }),
        (reason: unknown) => ({ rejected: reason }),
      );
    const ended = await end(renderTree(<Fails />, {}));
    expect(stdout.stream()).toContain('failed');
    expect(ended).toEqual(await end(Ink.render(<Fails />, {})));
  });

  it.each([
    ['its message', { message: OUTSIDE }, 'beforeclickafter'],
    ['its text', { toString: () => OUTSIDE }, 'beforeclickafter'],
    [
      'a fixed sentence when it cannot be read',
      { toString: () => throws(new Error(OUTSIDE)) },
      'cannot be read',
    ],
  ])('that is an object but no error is shown by %s', async (_by, thrown, shown) => {
    const Fails = (): ReactElement => throws(thrown);
    await expect(renderTree(<Fails />, {}).waitUntilExit()).resolves.toBe(thrown);
    expect(stdout.stream()).toContain(shown);
    expect(stdout.stream()).not.toContain('evil.example');
  });

  it('is shown with the places it came through', async () => {
    const error = new Error('failed');
    error.stack = `Error: failed\n    at draw (${OUTSIDE}:1:2)`;
    const Fails = (): ReactElement => throws(error);
    await expect(renderTree(<Fails />, {}).waitUntilExit()).rejects.toBe(error);
    expect(stdout.stream()).toContain('at draw (beforeclickafter:1:2)');
    expect(stdout.stream()).not.toContain('evil.example');
  });
});

it('gives the caller no way to replace the tree together with its boundary', async () => {
  const mounted = renderTree(<Ink.Text>shown</Ink.Text>, {});
  mounted.unmount();
  await mounted.waitUntilExit();
  expect(mounted).not.toHaveProperty('rerender');
});
