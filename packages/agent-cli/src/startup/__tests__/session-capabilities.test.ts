/**
 * What a session starts with follows from what its provider offers: defaults the provider cannot
 * serve are withheld under one notice, and what the person named is refused at start by name.
 */
import { describe, expect, it } from 'vitest';

import { ExecutionCapabilityError } from '@robota-sdk/agent-core';
import {
  createScriptedManagedProvider,
  createScriptedProvider,
} from '@robota-sdk/agent-core/testing';

import { composeSessionCapabilities } from '../session-capabilities.js';

import type { ICommandModule } from '@robota-sdk/agent-framework';
import type { ISessionCapabilityInput } from '../session-capabilities.js';

const managed = createScriptedManagedProvider([{ reply: 'done' }], { name: 'x' }).provider;
const modelStep = createScriptedProvider([]).provider;

const command = (name: string) => ({
  name,
  description: name,
  execute: async () => ({ success: true, message: '' }),
});
const subagents: ICommandModule = {
  name: 'subagents',
  sessionRequirements: ['runtime'],
  systemCommands: [command('agent'), command('fork')],
};
const plain: ICommandModule = { name: 'plain', systemCommands: [command('help')] };
const memory = {
  memoryStore: {} as never,
  recallMemory: { budget: {} as never },
  automaticMemory: { policy: 'approval_required' as const },
};

function input(overrides: Partial<ISessionCapabilityInput> = {}): ISessionCapabilityInput {
  return {
    provider: managed,
    commandModules: [plain, subagents],
    memory,
    effort: { value: 'auto', source: 'settings', origin: 'the "effort" setting' },
    parallelSubagents: true,
    advisorOrigin: undefined,
    autoCompactThreshold: undefined,
    ...overrides,
  };
}

describe('a provider that offers no model requests, request options or compaction', () => {
  it('withholds every default it cannot serve, under one notice naming them all', () => {
    const result = composeSessionCapabilities(input());
    expect(result.commandModules).toEqual([plain]);
    expect(result.memory).toEqual({
      memoryStore: memory.memoryStore,
      automaticMemory: memory.automaticMemory,
    });
    expect(result.effort).toBeUndefined();
    expect(result.enableParallelSubagents).toBeUndefined();
    expect(result.notice).toBe(
      'Starting without /agent, /fork, memory recall, auto effort, automatic compaction and parallel subagents because provider "x" does not offer them.',
    );
  });

  it('names nothing that the product would not have turned on', () => {
    const result = composeSessionCapabilities(
      input({
        commandModules: [plain],
        memory: {},
        effort: undefined,
        parallelSubagents: undefined,
        autoCompactThreshold: false,
      }),
    );
    expect(result.notice).toBeUndefined();
  });

  it('withholds an effort the preset bundles, naming it as the preset’s', () => {
    const result = composeSessionCapabilities(
      input({ effort: { value: 'high', source: 'preset', origin: 'the active preset' } }),
    );
    expect(result.effort).toBeUndefined();
    expect(result.notice).toContain("the preset's effort");
  });

  it.each([
    [
      'an effort from a flag',
      { effort: { value: 'high' as const, source: 'flag' as const, origin: '--effort' } },
      /effort high \(--effort\) needs requestOptions, which provider x does not offer/,
    ],
    [
      'an effort from a setting',
      {
        effort: {
          value: 'low' as const,
          source: 'settings' as const,
          origin: 'the "effort" setting',
        },
      },
      /effort low \(the "effort" setting\) needs requestOptions/,
    ],
    [
      'an advisor',
      { advisorOrigin: '--advisor' },
      /an advisor \(--advisor\) needs modelRequests, which provider x does not offer/,
    ],
    [
      'a numeric compaction threshold',
      { autoCompactThreshold: 0.8 },
      /an automatic compaction threshold \(the "autoCompactThreshold" setting\) needs compaction/,
    ],
  ])('refuses %s at start, naming it and the missing capability', (_name, overrides, message) => {
    const attempt = () => composeSessionCapabilities(input(overrides));
    expect(attempt).toThrow(ExecutionCapabilityError);
    expect(attempt).toThrow(message);
  });
});

describe('a provider that answers model requests the host sends', () => {
  it('withholds nothing and refuses nothing', () => {
    const modules = [plain, subagents];
    const request = input({
      provider: modelStep,
      commandModules: modules,
      effort: { value: 'high', source: 'flag', origin: '--effort' },
      advisorOrigin: '--advisor',
      autoCompactThreshold: 0.8,
    });
    const result = composeSessionCapabilities(request);
    expect(result.commandModules).toBe(modules);
    expect(result.memory).toBe(memory);
    expect(result.effort).toBe('high');
    expect(result.enableParallelSubagents).toBe(true);
    expect(result.notice).toBeUndefined();
  });

  it('keeps an auto effort as it is', () => {
    expect(composeSessionCapabilities(input({ provider: modelStep })).effort).toBe('auto');
  });
});
