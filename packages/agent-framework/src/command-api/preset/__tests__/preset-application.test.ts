import { describe, expect, it, vi } from 'vitest';

import { applyPresetToSession } from '../preset-application.js';

import type { ICommandHostContext, ICommandSessionRuntime } from '../../host-context.js';
import type { IContextWindowState, TPermissionMode } from '@robota-sdk/agent-core';
import { createTestCommandHost, createTestSessionRuntime } from '../../../testing/index.js';

const CONTEXT_STATE: IContextWindowState = {
  maxTokens: 100,
  usedTokens: 10,
  usedPercentage: 10,
  remainingPercentage: 90,
};

interface IRuntimeSpies {
  setPermissionMode: ReturnType<typeof vi.fn>;
  setActivePresetId?: ReturnType<typeof vi.fn>;
  applyModelOptions?: ReturnType<typeof vi.fn>;
  applyAgentName?: ReturnType<typeof vi.fn>;
  applyPersona?: ReturnType<typeof vi.fn>;
  applyResponseLanguage?: ReturnType<typeof vi.fn>;
  applyCommandModuleSelection?: ReturnType<typeof vi.fn>;
  setParallelSubagentsEnabled?: ReturnType<typeof vi.fn>;
  applySelfVerification?: ReturnType<typeof vi.fn>;
}

/**
 * Build a minimal ICommandHostContext whose runtime records permission-mode / active-preset /
 * model-option writes. An `include*` flag that is false leaves that member inert instead of
 * recording its calls.
 */
function createContext(
  includeActivePreset = true,
  includeApplyModelOptions = true,
  includeApplyPersona = true,
  includeApplyCommandModuleSelection = true,
  includeSetParallelSubagentsEnabled = true,
  includeApplySelfVerification = true,
): {
  context: ReturnType<typeof createTestCommandHost>;
  spies: IRuntimeSpies;
} {
  let mode: TPermissionMode = 'default';
  const setPermissionMode = vi.fn((next: TPermissionMode) => {
    mode = next;
  });
  const spies: IRuntimeSpies = { setPermissionMode };
  const recordSpy = (name: keyof IRuntimeSpies) => {
    const spy = vi.fn();
    spies[name] = spy;
    return spy;
  };

  // Every runtime member is REQUIRED, so a host that does not participate in a group is one whose
  // member is PRESENT and does nothing. A flag left false installs no recording spy: the test
  // double's own inert member stays, and `spies.X` is undefined.
  const runtime = createTestSessionRuntime({
    getContextState: () => CONTEXT_STATE,
    getPermissionMode: () => mode,
    setPermissionMode,
    getSessionId: () => 'session_1',
    getAutoCompactThreshold: () => 0.8,
    ...(includeActivePreset && { setActivePresetId: recordSpy('setActivePresetId') }),
    ...(includeApplyModelOptions && { applyModelOptions: recordSpy('applyModelOptions') }),
    applyAgentName: recordSpy('applyAgentName'),
    ...(includeSetParallelSubagentsEnabled && {
      setParallelSubagentsEnabled: recordSpy('setParallelSubagentsEnabled'),
    }),
  });

  const context = createTestCommandHost({
    overrides: {
      getSession: () => runtime,
      getContextState: () => CONTEXT_STATE,
      getAutoCompactThreshold: () => 0.8,
      compactContext: async () => undefined,
      getCwd: () => '/workspace',
      listEditCheckpoints: () => [],
      restoreEditCheckpoint: async () => {
        throw new Error('not used');
      },
      rollbackEditCheckpoint: async () => {
        throw new Error('not used');
      },
      getUsedMemoryReferences: () => [],
      recordMemoryEvent: () => undefined,
      listBackgroundTasks: () => [],
      readBackgroundTaskLog: async (taskId) => ({ taskId, lines: [] }),
      cancelBackgroundTask: async () => undefined,
      closeBackgroundTask: async () => undefined,
    },
  });

  if (includeApplyPersona) {
    const applyPersona = vi.fn();
    context.applyPersona = applyPersona;
    spies.applyPersona = applyPersona;
  }

  if (includeApplyCommandModuleSelection) {
    const applyCommandModuleSelection = vi.fn();
    context.applyCommandModuleSelection = applyCommandModuleSelection;
    spies.applyCommandModuleSelection = applyCommandModuleSelection;
  }

  if (includeApplySelfVerification) {
    const applySelfVerification = vi.fn();
    context.applySelfVerification = applySelfVerification;
    spies.applySelfVerification = applySelfVerification;
  }

  return { context, spies };
}

describe('applyPresetToSession', () => {
  it('applies permissionMode to the live runtime', async () => {
    const { context, spies } = createContext();
    await applyPresetToSession(context, 'careful-reviewer', { permissionMode: 'default' });
    expect(spies.setPermissionMode).toHaveBeenCalledWith('default');
  });

  it('records the active preset id', async () => {
    const { context, spies } = createContext();
    await applyPresetToSession(context, 'careful-reviewer', { permissionMode: 'default' });
    expect(spies.setActivePresetId).toHaveBeenCalledWith('careful-reviewer');
  });

  it('no permissionMode → setPermissionMode not called, group skipped', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'x', {});
    expect(spies.setPermissionMode).not.toHaveBeenCalled();
    expect(result.skipped).toContain('permissionMode');
    expect(result.applied).not.toContain('permissionMode');
  });

  it('permissionMode present → group reported as applied', async () => {
    const { context } = createContext();
    const result = await applyPresetToSession(context, 'x', { permissionMode: 'acceptEdits' });
    expect(result.applied).toContain('permissionMode');
  });

  it('a runtime whose setActivePresetId does NOTHING still applies the rest', async () => {
    // A distinction of value: the member is present and inert, and the other groups still apply.
    const { context, spies } = createContext(false);

    const result = await applyPresetToSession(context, 'careful-reviewer', {
      permissionMode: 'plan',
    });

    expect(context.getSession().setActivePresetId).toBeTypeOf('function');
    expect(spies.setPermissionMode).toHaveBeenCalledWith('plan');
    expect(result.applied).toContain('permissionMode');
  });
});

describe('applyPresetToSession model group', () => {
  it('effort + temperature applied → applyModelOptions called, result.applied lists them', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'careful-reviewer', {
      effort: 'high',
      temperature: 0.5,
      maxOutputTokens: 2048,
    });

    expect(spies.applyModelOptions).toHaveBeenCalledWith({
      effort: 'high',
      temperature: 0.5,
      maxOutputTokens: 2048,
    });
    expect(result.applied).toContain('effort');
    expect(result.applied).toContain('temperature');
    expect(result.applied).toContain('maxOutputTokens');
  });

  it('only permissionMode → applyModelOptions not called, model groups skipped', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'x', { permissionMode: 'default' });

    expect(spies.applyModelOptions).not.toHaveBeenCalled();
    expect(result.skipped).toContain('model');
    expect(result.skipped).toContain('effort');
    expect(result.skipped).toContain('temperature');
    expect(result.skipped).toContain('maxOutputTokens');
  });

  it('an inert applyModelOptions still leaves the model group applied', async () => {
    // A distinction of value: the member is PRESENT and inert, and the group is still reported as
    // applied.
    const { context } = createContext(true, false);

    const result = await applyPresetToSession(context, 'careful-reviewer', { effort: 'high' });

    expect(context.getSession().applyModelOptions).toBeTypeOf('function');
    expect(result.applied).toContain('effort');
  });
});

describe('applyPresetToSession identity group', () => {
  // Startup applies the preset's `agentName`, so the live path must too. Otherwise switching to the
  // SAME preset mid-session would leave the old name: one preset, two answers, decided by WHEN it
  // was chosen.
  it('renames the live agent when the preset carries an agentName', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'acme', { agentName: 'acme-bot' });
    expect(spies.applyAgentName).toHaveBeenCalledWith('acme-bot');
    expect(result.applied).toContain('agentName');
  });

  it('leaves the name alone when the preset carries none, and says so', async () => {
    // `skipped` is the honest report: "this preset said nothing about the name" is a different
    // statement from "the name was set to undefined", and only one of them is true.
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'acme', { permissionMode: 'default' });
    expect(spies.applyAgentName).not.toHaveBeenCalled();
    expect(result.skipped).toContain('agentName');
  });
});

describe('applyPresetToSession language group', () => {
  // A preset's `language` is a prompt instruction, not a provider parameter: the framework already
  // composes a response-language prompt section, and a second place for the same idea could
  // disagree with it.
  it('re-applies the language through the live rebuild seam', async () => {
    const { context } = createContext();
    const applyResponseLanguage = vi.fn();
    (context as unknown as Record<string, unknown>)['applyResponseLanguage'] =
      applyResponseLanguage;

    const result = await applyPresetToSession(context, 'acme', { language: 'ko' });

    expect(applyResponseLanguage).toHaveBeenCalledWith('ko');
    expect(result.applied).toContain('language');
  });

  it('reports the group skipped when the preset names no language', async () => {
    // "this preset said nothing about language" and "the language was set to undefined" are
    // different statements, and only one of them is true.
    const { context } = createContext();
    const applyResponseLanguage = vi.fn();
    (context as unknown as Record<string, unknown>)['applyResponseLanguage'] =
      applyResponseLanguage;

    const result = await applyPresetToSession(context, 'acme', { permissionMode: 'default' });

    expect(applyResponseLanguage).not.toHaveBeenCalled();
    expect(result.skipped).toContain('language');
  });
});

describe('applyPresetToSession seeding-prompt group', () => {
  it('re-applies the preset system prompt through the live rebuild seam', async () => {
    const { context } = createContext();
    const applyPresetSystemPrompt = vi.fn();
    (context as unknown as Record<string, unknown>)['applyPresetSystemPrompt'] =
      applyPresetSystemPrompt;

    const result = await applyPresetToSession(context, 'acme', { systemPrompt: 'seed text' });

    expect(applyPresetSystemPrompt).toHaveBeenCalledWith('seed text');
    expect(result.applied).toContain('systemPrompt');
  });

  it('reports the group skipped when the preset names none', async () => {
    const { context } = createContext();
    const applyPresetSystemPrompt = vi.fn();
    (context as unknown as Record<string, unknown>)['applyPresetSystemPrompt'] =
      applyPresetSystemPrompt;

    const result = await applyPresetToSession(context, 'acme', { permissionMode: 'default' });

    expect(applyPresetSystemPrompt).not.toHaveBeenCalled();
    expect(result.skipped).toContain('systemPrompt');
  });
});

describe('applyPresetToSession persona group', () => {
  it('persona present → applyPersona called with it, result.applied lists persona', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'careful-reviewer', { persona: 'P' });

    expect(spies.applyPersona).toHaveBeenCalledWith('P');
    expect(result.applied).toContain('persona');
  });

  it('no persona → applyPersona not called, persona group skipped', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'x', {});

    expect(spies.applyPersona).not.toHaveBeenCalled();
    expect(result.skipped).toContain('persona');
    expect(result.applied).not.toContain('persona');
  });

  it('an inert applyPersona still leaves the persona group applied', async () => {
    // A distinction of value: the member is PRESENT and inert, and the group is still reported as
    // applied.
    const { context } = createContext(true, true, false);

    const result = await applyPresetToSession(context, 'careful-reviewer', { persona: 'P' });

    expect(context.applyPersona).toBeTypeOf('function');
    expect(result.applied).toContain('persona');
  });
});

describe('applyPresetToSession command-module group', () => {
  it('disabledCommandModules → applyCommandModuleSelection called with (undefined, [x]), applied lists commandModules', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'careful-reviewer', {
      disabledCommandModules: ['x'],
    });

    expect(spies.applyCommandModuleSelection).toHaveBeenCalledWith(undefined, ['x']);
    expect(result.applied).toContain('commandModules');
  });

  it('no command-module fields → not called, commandModules group skipped', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'x', {});

    expect(spies.applyCommandModuleSelection).not.toHaveBeenCalled();
    expect(result.skipped).toContain('commandModules');
    expect(result.applied).not.toContain('commandModules');
  });

  it('an inert applyCommandModuleSelection reports no unknowns, as a VALUE', async () => {
    // A distinction of value: the member is PRESENT and inert, and the group is still reported as
    // applied. The empty array is unambiguous, because the seam is always there: it means "every
    // name matched", not "nothing could be detected".
    const { context } = createContext(true, true, true, false);

    const result = await applyPresetToSession(context, 'careful-reviewer', {
      enabledCommandModules: ['a'],
    });

    expect(context.applyCommandModuleSelection).toBeTypeOf('function');
    expect(result.unknownCommandModules).toEqual([]);
    expect(result.applied).toContain('commandModules');
  });

  it('unknowns returned by the seam are carried on result.unknownCommandModules', async () => {
    const { context, spies } = createContext();
    spies.applyCommandModuleSelection?.mockReturnValue([{ name: 'editor', kind: 'disabled' }]);
    const result = await applyPresetToSession(context, 'careful-reviewer', {
      disabledCommandModules: ['editor'],
    });
    expect(result.unknownCommandModules).toEqual([{ name: 'editor', kind: 'disabled' }]);
    // Non-fatal: the group is still reported as applied.
    expect(result.applied).toContain('commandModules');
  });

  it('command-module group skipped → unknownCommandModules is empty', async () => {
    const { context } = createContext();
    const result = await applyPresetToSession(context, 'x', {});
    expect(result.unknownCommandModules).toEqual([]);
  });
});

describe('applyPresetToSession parallel-subagents gate', () => {
  it('enableParallelSubagents:false → setParallelSubagentsEnabled(false), applied lists it', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'careful-reviewer', {
      enableParallelSubagents: false,
    });

    expect(spies.setParallelSubagentsEnabled).toHaveBeenCalledWith(false);
    expect(result.applied).toContain('enableParallelSubagents');
  });

  it('omitted → not called, group skipped', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'x', {});

    expect(spies.setParallelSubagentsEnabled).not.toHaveBeenCalled();
    expect(result.skipped).toContain('enableParallelSubagents');
    expect(result.applied).not.toContain('enableParallelSubagents');
  });

  it('an inert setParallelSubagentsEnabled still leaves the gate applied', async () => {
    // A distinction of value: the member is PRESENT and inert, and the group is still reported as
    // applied.
    const { context } = createContext(true, true, true, true, false);

    const result = await applyPresetToSession(context, 'careful-reviewer', {
      enableParallelSubagents: true,
    });

    expect(context.getSession().setParallelSubagentsEnabled).toBeTypeOf('function');
    expect(result.applied).toContain('enableParallelSubagents');
  });
});

describe('applyPresetToSession self-verification group', () => {
  it('selfVerification:true → applySelfVerification(true), applied lists it', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'careful-reviewer', {
      selfVerification: true,
    });

    expect(spies.applySelfVerification).toHaveBeenCalledWith(true);
    expect(result.applied).toContain('selfVerification');
  });

  it('omitted → not called, group skipped', async () => {
    const { context, spies } = createContext();
    const result = await applyPresetToSession(context, 'x', {});

    expect(spies.applySelfVerification).not.toHaveBeenCalled();
    expect(result.skipped).toContain('selfVerification');
    expect(result.applied).not.toContain('selfVerification');
  });

  it('an inert applySelfVerification still leaves the group applied', async () => {
    // A distinction of value: the member is PRESENT and inert, and the group is still reported as
    // applied.
    const { context } = createContext(true, true, true, true, true, false);

    const result = await applyPresetToSession(context, 'careful-reviewer', {
      selfVerification: true,
    });

    expect(context.applySelfVerification).toBeTypeOf('function');
    expect(result.applied).toContain('selfVerification');
  });
});
