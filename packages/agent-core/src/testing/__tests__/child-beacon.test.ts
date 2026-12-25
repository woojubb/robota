import { spawn } from 'node:child_process';
import { once } from 'node:events';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openChildBeacon } from '../child-beacon.js';

import type { ChildProcess } from 'node:child_process';
import type { IChildBeacon } from '../child-beacon.js';

let beacon: IChildBeacon;

beforeEach(async () => {
  beacon = await openChildBeacon();
});

afterEach(async () => {
  await beacon.close();
});

const start = (program: string, ...options: string[]): ChildProcess =>
  spawn(process.execPath, [...options, '-e', program], { stdio: 'ignore' });

describe('openChildBeacon', () => {
  it.each([
    ['a CommonJS module', []],
    ['an ES module', ['--input-type=module']],
  ])('hears from a program run as %s, and which process it is', async (_, options) => {
    const child = start(beacon.program, ...options);
    const process = await beacon.next();
    expect(process.pid).toBe(child.pid);
    await process.answers();
  });

  it('says that a killed process is gone, and gets no answer from it', async () => {
    const child = start(beacon.program);
    const process = await beacon.next();
    child.kill('SIGKILL');
    await process.gone;
    await expect(process.answers()).rejects.toThrow('gone');
  });

  it('refuses the question that the process did not live to answer', async () => {
    const child = start(`${beacon.program}beacon.removeAllListeners('data');`);
    const process = await beacon.next();
    const answer = process.answers();
    child.kill('SIGKILL');
    await expect(answer).rejects.toThrow('gone');
  });

  it('lets a released process end by itself', async () => {
    const child = start(beacon.program);
    const ended = once(child, 'exit');
    const process = await beacon.next();
    process.release();
    await process.gone;
    expect(await ended).toEqual([0, null]);
  });

  it('hands out each process once, in the order they started', async () => {
    const first = start(beacon.program);
    const one = await beacon.next();
    const second = start(beacon.program);
    const other = await beacon.next();
    expect([one.pid, other.pid]).toEqual([first.pid, second.pid]);
  });

  it('runs the code a test puts before the program', async () => {
    const child = start(`process.on('exit', () => { process.exitCode = 7; });${beacon.program}`);
    const ended = once(child, 'exit');
    (await beacon.next()).release();
    expect(await ended).toEqual([7, null]);
  });

  it('leaves no process behind when it is closed, and refuses the one it still waits for', async () => {
    const child = start(beacon.program);
    const ended = once(child, 'exit');
    await beacon.next();
    const never = expect(beacon.next()).rejects.toThrow('closed');
    await beacon.close();
    await never;
    expect(await ended).toEqual([0, null]);
  });
});
