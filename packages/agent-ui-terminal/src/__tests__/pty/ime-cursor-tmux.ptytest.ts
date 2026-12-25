/**
 * The one matrix cell where a REAL terminal emulator answers back.
 *
 * Every other cell reads the cursor out of the byte stream our own VT interpreter replays. tmux is
 * a full, independent terminal emulator that can be driven headlessly AND queried: it runs the
 * built CLI binary in a real pane, receives the Korean keystrokes through its own input path,
 * and then reports where ITS state machine put the hardware cursor
 * (`#{cursor_x}` / `#{cursor_y}` / `#{cursor_flag}`). That makes this the strongest available
 * confirmation short of macOS hardware: a second implementation agrees the cursor sits on the
 * input row at the composition column — which is the cell an OS IME anchors its window to.
 *
 * Skipped when tmux is not installed; `PRODUCT_TMUX_BIN` overrides the binary. GitHub's ubuntu
 * runner images ship tmux, so this runs in CI rather than quietly evaporating there.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import korean from '../__fixtures__/korean-text.json';

import { fixtureProductEnvironment } from './isolated-home.js';
import { completeFrames, grantWorkspaceTrust, PROMPT } from './pty-driver.js';
import { ptyHangBoundMs, stripAnsi } from './spawn-pty.js';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const AGENT_BIN = join(REPO_ROOT, 'packages/agent-cli/bin/agent.cjs');
const GIT_BIN =
  (process.env['PATH'] ?? '/usr/bin:/bin')
    .split(':')
    .map((directory) => join(directory, 'git'))
    .find((candidate) => existsSync(candidate)) ?? '/usr/bin/git';
const COLS = 80;
const COMPOSITION = korean.greetingFirstTwoSyllables;
const COMPOSITION_WIDTH = 4;

function resolveTmux(): string | undefined {
  const override = process.env['PRODUCT_TMUX_BIN'];
  if (override !== undefined && override !== '') return override;
  const which = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' });
  const found = which.stdout.trim();
  return found === '' ? undefined : found;
}

const TMUX = resolveTmux();

interface ITmuxProbe {
  cursorX: number;
  cursorY: number;
  /** tmux's own DECTCEM view: is the hardware cursor visible in the pane? */
  cursorVisible: boolean;
  /** The pane row that holds the composition, or -1. */
  inputRow: number;
  pane: string[];
}

interface ITmuxRun {
  root: string;
  socket: string;
}

/**
 * Compose in the CLI inside a real tmux pane; returns how to ask tmux where the cursor is. Another
 * frame may be half applied whenever tmux is asked, so ask until the pane holds the composition.
 */
async function composeInTmux(
  run: ITmuxRun,
  rows: number,
  imeCursor: string | undefined,
): Promise<() => ITmuxProbe> {
  const tmux = TMUX!;
  const projectDir = join(run.root, 'proj');
  const homeDir = join(run.root, 'home');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(join(homeDir, 'state'), { recursive: true });
  writeFileSync(join(homeDir, 'state/onboarded'), new Date().toISOString(), 'utf8');
  writeFileSync(
    join(homeDir, 'state/settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      providers: {
        anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'tmux-dummy-key' },
      },
    }),
    'utf8',
  );

  // A wrapper keeps the pane's env explicit (never inheriting real provider keys) while letting
  // tmux itself set TERM/TERM_PROGRAM for the pane — the handshake under test.
  const wrapper = join(run.root, 'wrap.sh');
  const imeAssignment = imeCursor === undefined ? '' : `PRODUCT_IME_CURSOR=${imeCursor} `;
  const productAssignments = Object.entries(fixtureProductEnvironment(homeDir))
    .map(([key, value]) => `${key}='${value.replaceAll("'", "'\\''")}'`)
    .join(' ');
  const fixtureEnv = {
    PATH: process.env['PATH'] || '/usr/bin:/bin:/opt/homebrew/bin',
    HOME: homeDir,
    ...fixtureProductEnvironment(homeDir),
  };
  execFileSync(GIT_BIN, ['init', '-q', '-b', 'main'], { cwd: projectDir });
  execFileSync(
    GIT_BIN,
    [
      '-c',
      'user.name=PTY Fixture',
      '-c',
      'user.email=pty@example.invalid',
      'commit',
      '--allow-empty',
      '-q',
      '-m',
      'fixture',
    ],
    { cwd: projectDir, env: fixtureEnv },
  );
  await grantWorkspaceTrust(projectDir, fixtureEnv);
  writeFileSync(
    wrapper,
    [
      '#!/bin/sh',
      `cd "${projectDir}"`,
      `exec env -i PATH="$PATH" HOME="${homeDir}" TERM="$TERM" TERM_PROGRAM="$TERM_PROGRAM" ${productAssignments} ${imeAssignment}` +
        `"${process.execPath}" "${AGENT_BIN}" --name tmux-fixture --disable-update-check`,
      '',
    ].join('\n'),
    'utf8',
  );
  chmodSync(wrapper, 0o755);

  const tmuxCall = (...args: string[]): string =>
    execFileSync(tmux, ['-S', run.socket, ...args], { encoding: 'utf8' });

  tmuxCall('new-session', '-d', '-x', String(COLS), '-y', String(rows), wrapper);
  pollUntil('the prompt', () => PROMPT.test(tmuxCall('capture-pane', '-p')));

  // tmux copies what the pane writes once it has applied it, so a frame that is whole in the copy is
  // in tmux's own state too, the cursor placed at its end included.
  const written = join(run.root, 'written');
  tmuxCall('pipe-pane', '-O', `cat > "${written}"`);
  // One syllable at a time: what the first one's commit leads to is written before the second's frame.
  for (let typed = 1; typed <= COMPOSITION.length; typed += 1) {
    tmuxCall('send-keys', '-l', COMPOSITION.slice(typed - 1, typed));
    const drawn = `> ${COMPOSITION.slice(0, typed)}`;
    pollUntil(`a whole frame with ${drawn}`, () =>
      completeFrames(existsSync(written) ? readFileSync(written, 'utf8') : '').some((frame) =>
        stripAnsi(frame).includes(drawn),
      ),
    );
  }

  return () => {
    // One command line, so nothing the pane writes comes between the two answers.
    const [cursor = '', ...pane] = tmuxCall(
      ...['display-message', '-p', '#{cursor_x} #{cursor_y} #{cursor_flag}'],
      ...[';', 'capture-pane', '-p'],
    ).split('\n');
    const [x = '', y = '', flag = ''] = cursor.split(' ');
    return {
      cursorX: Number.parseInt(x, 10),
      cursorY: Number.parseInt(y, 10),
      cursorVisible: flag === '1',
      inputRow: pane.findIndex((line) => line.includes(`> ${COMPOSITION}`)),
      pane,
    };
  };
}

/** Asks again until `holds`: tmux is driven through blocking CLI calls and tells nothing by itself. */
function pollUntil(what: string, holds: () => boolean): void {
  const deadline = Date.now() + ptyHangBoundMs();
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`The CLI inside tmux never got to: ${what}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}

/** The first answer in which the pane holds the composition. */
function readComposed(read: () => ITmuxProbe): ITmuxProbe {
  let probe = read();
  pollUntil('the composition on its input row', () => {
    probe = read();
    return probe.inputRow >= 0;
  });
  return probe;
}

describe.skipIf(TMUX === undefined)(
  'IME cursor terminal matrix — tmux, a real emulator reporting its own cursor',
  () => {
    let run: ITmuxRun;

    beforeEach(() => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-tmux-ime-')));
      run = { root, socket: join(root, 'sock') };
    });

    afterEach(() => {
      if (TMUX !== undefined) {
        spawnSync(TMUX, ['-S', run.socket, 'kill-server'], { stdio: 'ignore' });
      }
      rmSync(run.root, { recursive: true, force: true });
    });

    it('24-row pane: tmux reports the cursor VISIBLE on the input row at the composition column', async () => {
      const read = await composeInTmux(run, 24, undefined);
      pollUntil('the cursor shown right behind the composition', () => {
        const { cursorVisible, cursorX, cursorY, inputRow, pane } = read();
        const promptCol = pane[inputRow]?.indexOf('> ') ?? -1;
        return (
          cursorVisible && cursorY === inputRow && cursorX === promptCol + 2 + COMPOSITION_WIDTH
        );
      });
    });

    it('5-row pane (frame ≥ viewport, I2): tmux reports the cursor hidden, never positioned', async () => {
      const read = await composeInTmux(run, 5, undefined);
      expect(readComposed(read).cursorVisible).toBe(false);
    });

    it('PRODUCT_IME_CURSOR=0 kill switch: tmux reports the cursor hidden even at 24 rows', async () => {
      const probe = readComposed(await composeInTmux(run, 24, '0'));
      expect(probe.cursorVisible).toBe(false);
      expect(probe.cursorY).not.toBe(probe.inputRow);
    });
  },
);
