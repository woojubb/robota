import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PendingActionPrompt from '../PendingActionPrompt.js';
import { formatKeyHints } from '../key-hint-footer.js';
import { driveClock, mount, press, settle } from './helpers/ink-input.js';

import type { IActionRequest } from '@robota-sdk/agent-core';

const ESC = String.fromCharCode(27);
const DOWN = `${ESC}[B`;
const ENTER = '\r';

describe('PendingActionPrompt (unified action renderer)', () => {
  beforeEach(driveClock);

  it('single-select: renders options and answers with the chosen value', async () => {
    const onAnswer = vi.fn();
    const request: IActionRequest = {
      id: 'mode',
      title: 'Select mode',
      options: [
        { value: 'plan', label: 'Plan' },
        { value: 'default', label: 'Default' },
      ],
      maxSelect: 1,
    };
    const { stdin, lastFrame } = await mount(
      <PendingActionPrompt request={request} onAnswer={onAnswer} />,
    );
    expect(lastFrame()).toContain('Select mode');
    expect(lastFrame()).toContain('Plan');

    await press(stdin, DOWN);
    await press(stdin, ENTER);
    expect(onAnswer).toHaveBeenCalledWith({ type: 'answer', values: ['default'] });
  });

  it('single-select: the highlight starts on the request default — a No-default confirmation answers No on Enter', async () => {
    const onAnswer = vi.fn();
    const request: IActionRequest = {
      id: 'git-commit',
      title: 'Commit 1 staged file(s)?',
      options: [
        { value: 'yes', label: 'Yes' },
        { value: 'no', label: 'No' },
      ],
      maxSelect: 1,
      default: { values: ['no'] },
    };
    const { stdin, lastFrame } = await mount(
      <PendingActionPrompt request={request} onAnswer={onAnswer} />,
    );
    expect(lastFrame()).toContain('> No');
    expect(lastFrame()).not.toContain('> Yes');

    await press(stdin, ENTER);
    expect(onAnswer).toHaveBeenCalledWith({ type: 'answer', values: ['no'] });
  });

  it('multi-select (maxSelect>1): toggles with Space and confirms with Enter', async () => {
    const onAnswer = vi.fn();
    const request: IActionRequest = {
      id: 'tags',
      title: 'Pick tags',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
        { value: 'c', label: 'Gamma' },
      ],
      minSelect: 1,
      maxSelect: 3,
    };
    const { stdin, lastFrame } = await mount(
      <PendingActionPrompt request={request} onAnswer={onAnswer} />,
    );
    expect(lastFrame()).toContain('[ ] Alpha');

    await press(stdin, ' ');
    expect(lastFrame()).toContain('[x] Alpha');
    await press(stdin, DOWN);
    await press(stdin, ' ');
    await press(stdin, ENTER);
    expect(onAnswer).toHaveBeenCalledWith({ type: 'answer', values: ['a', 'b'] });
  });

  it('limits defaults to offered values and submits them in option order', async () => {
    const onAnswer = vi.fn();
    const request: IActionRequest = {
      id: 'tags',
      title: 'Pick tags',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
        { value: 'c', label: 'Gamma' },
      ],
      maxSelect: 2,
      default: { values: ['unknown', 'c', 'b', 'a'] },
    };
    const { stdin } = await mount(<PendingActionPrompt request={request} onAnswer={onAnswer} />);
    await press(stdin, ENTER);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ type: 'answer', values: ['a', 'b'] });
  });

  it('resets a checklist when another question reuses the request id', async () => {
    const onAnswer = vi.fn();
    const request: IActionRequest = {
      id: 'tags',
      title: 'Pick tags',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
      ],
      maxSelect: 2,
    };
    const view = await mount(<PendingActionPrompt request={request} onAnswer={onAnswer} />);
    await press(view.stdin, DOWN);
    await press(view.stdin, ' ');
    expect(view.lastFrame()).toContain('[x] Beta');

    const replacement = { ...request, minSelect: 0 };
    await settle(() =>
      view.rerender(<PendingActionPrompt request={replacement} onAnswer={onAnswer} />),
    );
    expect(view.lastFrame()).toContain('[ ] Beta');
    await press(view.stdin, ENTER);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ type: 'answer', values: [] });
  });

  it('free-text with masked: hides input and answers with typed text', async () => {
    const onAnswer = vi.fn();
    const request: IActionRequest = {
      id: 'apiKey',
      title: 'Enter API key',
      allowFreeText: true,
      masked: true,
    };
    const { stdin, lastFrame } = await mount(
      <PendingActionPrompt request={request} onAnswer={onAnswer} />,
    );
    expect(lastFrame()).toContain('Enter API key');

    await press(stdin, 'sk-secret');
    expect(lastFrame()).not.toContain('sk-secret');
    expect(lastFrame()).toContain('*'.repeat('sk-secret'.length));
    await press(stdin, ENTER);
    expect(onAnswer).toHaveBeenCalledWith({ type: 'answer', values: [], text: 'sk-secret' });
  });

  it('Esc cancels the request (resolves cancelled)', async () => {
    const onAnswer = vi.fn();
    const request: IActionRequest = {
      id: 'exit',
      title: 'Exit?',
      options: [
        { value: 'yes', label: 'Yes' },
        { value: 'no', label: 'No' },
      ],
      maxSelect: 1,
    };
    const { stdin } = await mount(<PendingActionPrompt request={request} onAnswer={onAnswer} />);
    await press(stdin, ESC);
    expect(onAnswer).toHaveBeenCalledWith({ type: 'cancelled' });
  });

  it('single-select + allowFreeText: "type a custom answer" opens text; Esc returns to picker (not cancel)', async () => {
    const onAnswer = vi.fn();
    const request: IActionRequest = {
      id: 'provider',
      title: 'Select provider',
      options: [{ value: 'openai', label: 'OpenAI' }],
      maxSelect: 1,
      allowFreeText: true,
    };
    const { stdin, lastFrame } = await mount(
      <PendingActionPrompt request={request} onAnswer={onAnswer} />,
    );
    expect(lastFrame()).toContain('Type a custom answer');

    await press(stdin, DOWN); // move to the synthetic "type a custom answer" entry
    await press(stdin, ENTER); // enter free-text mode
    await press(stdin, ESC); // Esc here returns to the picker, does NOT cancel the request
    expect(onAnswer).not.toHaveBeenCalled();
    expect(lastFrame()).toContain('OpenAI'); // back at the picker
  });

  // Multi-select footer goes through the key-hint SSOT, keeping the dynamic (min N)
  // segment on the Enter hint until the selection is confirmable.
  it('multi-select footer shows the (min N) segment until satisfiable, in the shared grammar', async () => {
    const onAnswer = vi.fn();
    const request: IActionRequest = {
      id: 'tags',
      title: 'Pick tags',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
      ],
      minSelect: 1,
      maxSelect: 2,
    };
    const { stdin, lastFrame } = await mount(
      <PendingActionPrompt request={request} onAnswer={onAnswer} />,
    );
    expect(lastFrame()).toContain(
      formatKeyHints([
        { keys: '↑↓', label: 'Navigate' },
        { keys: 'Space', label: 'Toggle' },
        { keys: 'Enter', label: 'Confirm (min 1)' },
        { keys: 'Esc', label: 'Cancel' },
      ]),
    );

    await press(stdin, ' '); // toggle Alpha → selection satisfiable → min segment drops
    expect(lastFrame()).toContain(
      formatKeyHints([
        { keys: '↑↓', label: 'Navigate' },
        { keys: 'Space', label: 'Toggle' },
        { keys: 'Enter', label: 'Confirm' },
        { keys: 'Esc', label: 'Cancel' },
      ]),
    );
  });
});
