import { describe, expect, it, vi } from 'vitest';

import { executeEffortCommand } from './effort-command.js';
import { createEffortCommandEntry } from './effort-command-module.js';

import { createTestCommandHost } from '@robota-sdk/agent-framework/testing';

import type { IModelEffortCapability } from '@robota-sdk/agent-core';

const MEDIUM_DEFAULT: IModelEffortCapability = {
  supportedEfforts: ['low', 'medium', 'high'],
  defaultEffort: 'medium',
  nativeControlId: 'test-control',
};

const WIDER_MODEL: IModelEffortCapability = {
  supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
  defaultEffort: 'high',
  nativeControlId: 'test-control',
};

describe('/effort', () => {
  it('reports plainly that a model with no effort entry has no effort levels', async () => {
    const applyModelOptions = vi.fn();
    const host = createTestCommandHost({ session: { applyModelOptions } });

    const reported = await executeEffortCommand(host, '');
    const refused = await executeEffortCommand(host, 'low');

    expect(reported).toEqual({
      message: 'This model has no effort levels, so it uses its default.',
      success: true,
    });
    expect(refused.success).toBe(false);
    expect(applyModelOptions).not.toHaveBeenCalled();
  });

  it('reports the serving model default for auto, not a fixed tier', async () => {
    const host = createTestCommandHost({
      session: { getModelEffort: () => 'auto', getModelEffortCapability: () => MEDIUM_DEFAULT },
    });

    const result = await executeEffortCommand(host, '');

    expect(result.success).toBe(true);
    expect(result.message).toBe('Effort: Auto (Medium)');
    expect(result.data).toEqual({
      effort: { selection: 'auto', effective: 'medium', disposition: 'model-default' },
    });
  });

  it('offers the levels of a model whose default nobody states, without naming one', async () => {
    const applyModelOptions = vi.fn();
    const host = createTestCommandHost({
      session: {
        applyModelOptions,
        getModelEffort: () => 'auto',
        getModelEffortCapability: () => ({
          supportedEfforts: ['low', 'high'],
          nativeControlId: 'test-control',
        }),
      },
    });

    const reported = await executeEffortCommand(host, '');
    const chosen = await executeEffortCommand(host, 'high');

    expect(reported.message).toBe('Effort: Auto');
    expect(reported.data).toEqual({
      effort: { selection: 'auto', effective: null, disposition: 'model-default' },
    });
    expect(chosen.message).toBe('Effort: High');
    expect(applyModelOptions).toHaveBeenCalledWith({ effort: 'high' });
  });

  it('reports the current explicit selection without changing it when there is no argument', async () => {
    const applyModelOptions = vi.fn();
    const host = createTestCommandHost({
      session: {
        applyModelOptions,
        getModelEffort: () => 'high',
        getModelEffortCapability: () => MEDIUM_DEFAULT,
      },
    });

    const result = await executeEffortCommand(host, '');

    expect(result.message).toBe('Effort: High');
    expect(applyModelOptions).not.toHaveBeenCalled();
  });

  it('applies a supported level through the session and persists it', async () => {
    const applyModelOptions = vi.fn();
    const writeSettings = vi.fn();
    const host = createTestCommandHost({
      session: { applyModelOptions, getModelEffortCapability: () => MEDIUM_DEFAULT },
      overrides: {
        getCommandHostAdapters: () => ({
          settings: { read: () => ({ theme: 'brief' }), write: writeSettings },
        }),
      },
    });

    const result = await executeEffortCommand(host, 'low');

    expect(result.success).toBe(true);
    expect(result.message).toBe('Effort: Low');
    expect(result.data).toEqual({
      effort: { selection: 'low', effective: 'low', disposition: 'exact' },
    });
    expect(applyModelOptions).toHaveBeenCalledWith({ effort: 'low' });
    expect(writeSettings).toHaveBeenCalledWith({ theme: 'brief', effort: 'low' });
  });

  it('refuses a level the model does not support and names the supported ones', async () => {
    const applyModelOptions = vi.fn();
    const host = createTestCommandHost({
      session: { applyModelOptions, getModelEffortCapability: () => MEDIUM_DEFAULT },
    });

    const result = await executeEffortCommand(host, 'xhigh');

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      'This model supports these effort levels: auto, low, medium, high.',
    );
    expect(applyModelOptions).not.toHaveBeenCalled();
  });

  it("follows a model switch: the choices are the new model's", async () => {
    let capability = MEDIUM_DEFAULT;
    const applyModelOptions = vi.fn();
    const host = createTestCommandHost({
      session: { applyModelOptions, getModelEffortCapability: () => capability },
    });

    expect((await executeEffortCommand(host, 'xhigh')).success).toBe(false);
    capability = WIDER_MODEL;
    const result = await executeEffortCommand(host, 'xhigh');

    expect(result.success).toBe(true);
    expect(result.message).toBe('Effort: Extra high');
    expect(applyModelOptions).toHaveBeenCalledWith({ effort: 'xhigh' });
  });

  it('removes a persisted explicit value when auto is selected and keeps auto in the session', async () => {
    const applyModelOptions = vi.fn();
    const writeSettings = vi.fn();
    const host = createTestCommandHost({
      session: { applyModelOptions, getModelEffortCapability: () => MEDIUM_DEFAULT },
      overrides: {
        getCommandHostAdapters: () => ({
          settings: { read: () => ({ effort: 'low', theme: 'brief' }), write: writeSettings },
        }),
      },
    });

    const result = await executeEffortCommand(host, 'auto');

    expect(result.message).toBe('Effort: Auto (Medium)');
    expect(applyModelOptions).toHaveBeenCalledWith({ effort: 'auto' });
    expect(writeSettings).toHaveBeenCalledWith({ theme: 'brief' });
  });

  it('leaves the live value and settings unchanged when the picker is cancelled', async () => {
    const applyModelOptions = vi.fn();
    const writeSettings = vi.fn();
    const host = createTestCommandHost({
      session: {
        applyModelOptions,
        getModelEffort: () => 'medium',
        getModelEffortCapability: () => MEDIUM_DEFAULT,
      },
      overrides: {
        getUserInteraction: () => ({ ask: async () => ({ type: 'cancelled' }) }),
        getCommandHostAdapters: () => ({
          settings: { read: () => ({ effort: 'medium' }), write: writeSettings },
        }),
      },
    });

    const result = await executeEffortCommand(host, '');

    expect(result.success).toBe(true);
    expect(result.message).toBe('Effort: Medium');
    expect(applyModelOptions).not.toHaveBeenCalled();
    expect(writeSettings).not.toHaveBeenCalled();
  });
});

describe('/effort command entry', () => {
  it('lists the whole selection vocabulary, validated against the active model when it runs', () => {
    const entry = createEffortCommandEntry();

    expect(entry.argumentHint).toBe('auto | none | minimal | low | medium | high | xhigh | max');
    expect(entry.subcommands?.map((subcommand) => subcommand.name)).toEqual([
      'auto',
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
  });
});
