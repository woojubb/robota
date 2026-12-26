import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type TGate = typeof import('../permission-gate.js');

/** The gate as a second installed copy of this package brings it: its own instance of the module. */
async function loadGate(): Promise<TGate> {
  vi.resetModules();
  return import('../permission-gate.js');
}

/**
 * The package that defines a tool and the session that judges its calls may each load their own copy
 * of this package. What the first declares has to hold for the second.
 */
describe('two loaded copies of the permission gate', () => {
  let declaring: TGate;
  let judging: TGate;

  beforeEach(async () => {
    declaring = await loadGate();
    judging = await loadGate();
    // Two instances, or the cases below would compare one copy with itself.
    expect(judging.evaluatePermission).not.toBe(declaring.evaluatePermission);
  });

  afterEach(() => {
    declaring.clearRegisteredToolProfiles();
    judging.clearRegisteredToolProfiles();
  });

  it('both ask about a consequential call that bypass would let through', () => {
    declaring.registerToolPermissionProfile('SendMessage', {
      riskClass: 'execute',
      consequential: true,
    });

    for (const gate of [declaring, judging]) {
      expect(gate.evaluatePermission('SendMessage', {}, 'bypassPermissions')).toBe('approve');
    }
  });

  it('both refuse a call that a deny rule names by its argument', () => {
    declaring.registerToolPermissionProfile('Shell', {
      argument: { key: 'command', kind: 'command' },
      riskClass: 'execute',
    });
    const lists = { deny: ['Shell(rm *)'], allow: ['Shell'] };

    for (const gate of [declaring, judging]) {
      expect(gate.evaluatePermission('Shell', { command: 'rm notes' }, 'default', lists)).toBe(
        'deny',
      );
    }
  });

  it('add to one profile, and one of them forgets it for both', () => {
    declaring.registerToolPermissionProfile('Fetch', { riskClass: 'inspect' });
    judging.registerToolPermissionProfile('Fetch', { parameters: ['url'] });

    for (const gate of [declaring, judging]) {
      expect(gate.getToolPermissionProfile('Fetch')).toEqual({
        riskClass: 'inspect',
        parameters: ['url'],
      });
    }

    judging.clearRegisteredToolProfiles();

    expect(declaring.getToolPermissionProfile('Fetch')).toEqual({});
  });
});
