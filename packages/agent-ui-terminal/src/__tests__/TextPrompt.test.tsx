import React from 'react';
import { render } from 'ink-testing-library';
import { describe, it, expect } from 'vitest';
import TextPrompt from '../TextPrompt.js';
import { formatKeyHints } from '../key-hint-footer.js';
import { driveClock, mount, press } from './helpers/ink-input.js';

describe('TextPrompt', () => {
  it('renders title', () => {
    const { lastFrame } = render(
      <TextPrompt title="Enter URL" onSubmit={() => {}} onCancel={() => {}} />,
    );
    expect(lastFrame()!).toContain('Enter URL');
  });

  it('renders placeholder when provided', () => {
    const { lastFrame } = render(
      <TextPrompt title="Enter" placeholder="owner/repo" onSubmit={() => {}} onCancel={() => {}} />,
    );
    expect(lastFrame()!).toContain('owner/repo');
  });

  it('calls onCancel on Escape', async () => {
    driveClock();
    let cancelled = false;
    const { stdin } = await mount(
      <TextPrompt
        title="Enter"
        onSubmit={() => {}}
        onCancel={() => {
          cancelled = true;
        }}
      />,
    );
    await press(stdin, '\x1B');
    expect(cancelled).toBe(true);
  });

  it('calls onSubmit with value on Enter', () => {
    let submitted = '';
    const { stdin } = render(
      <TextPrompt
        title="Enter"
        onSubmit={(v) => {
          submitted = v;
        }}
        onCancel={() => {}}
      />,
    );
    stdin.write('hello');
    stdin.write('\r');
    expect(submitted).toBe('hello');
  });

  it('can submit an empty value when allowed', () => {
    let submitted = 'not-called';
    const { stdin } = render(
      <TextPrompt
        title="Enter"
        allowEmpty
        onSubmit={(v) => {
          submitted = v;
        }}
        onCancel={() => {}}
      />,
    );
    stdin.write('\r');
    expect(submitted).toBe('');
  });

  it('masks typed values when requested', async () => {
    const { stdin, lastFrame } = await mount(
      <TextPrompt title="Secret" masked onSubmit={() => {}} onCancel={() => {}} />,
    );
    await press(stdin, 'abc');
    expect(lastFrame()!).toContain('***');
    expect(lastFrame()!).not.toContain('abc');
  });

  it('shows validation error and blocks submit', async () => {
    let submitted = false;
    const validate = (v: string) => (v.length < 3 ? 'Too short' : undefined);
    const { stdin, lastFrame } = await mount(
      <TextPrompt
        title="Enter"
        onSubmit={() => {
          submitted = true;
        }}
        onCancel={() => {}}
        validate={validate}
      />,
    );
    await press(stdin, 'ab');
    await press(stdin, '\r');
    expect(submitted).toBe(false);
    expect(lastFrame()!).toContain('Too short');
  });

  // Footer renders through the key-hint SSOT grammar.
  it('renders the footer in the shared key-hint grammar', () => {
    const { lastFrame } = render(
      <TextPrompt title="Enter value" onSubmit={() => {}} onCancel={() => {}} />,
    );
    expect(lastFrame()!).toContain(
      formatKeyHints([
        { keys: 'Enter', label: 'Submit' },
        { keys: 'Esc', label: 'Cancel' },
      ]),
    );
  });
});
