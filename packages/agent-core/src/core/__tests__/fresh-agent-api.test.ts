/**
 * The synchronous public API of a freshly constructed agent.
 *
 * `ConversationAgent`'s managers were constructed in its constructor but only initialized by the first run, and
 * every guarded manager method refused until then. So `registerTool`, `unregisterTool` and the first
 * statement of `swapDefaultProvider` threw `"Tools is not initialized"` /
 * `"AIProviders is not initialized"` on an agent that had just been built — the exact moment a caller
 * reaches for them.
 *
 * The guard protected nothing at that point: both managers' `doInitialize` only emit a debug log, so
 * there was no asynchronous state to race. What the flag genuinely marks is teardown, which is why
 * the disposed case below still refuses — with a message that says so.
 *
 * Nothing in the repository called these methods, which is why the break survived. The enumeration
 * at the end exists so a future synchronous method cannot join them unnoticed.
 */

import { describe, expect, it } from 'vitest';

import { AbstractTool } from '../../abstracts/abstract-tool';
import { createScriptedProvider } from '../../testing/scripted-provider';
import { ConversationAgent } from '../conversation-agent';

import type { IAgentConfig } from '../../interfaces/agent';
import type { IToolResult, TToolParameters } from '../../interfaces/tool';
import type { IToolSchema } from '../../interfaces/tool-schema';

const PROVIDER_NAME = 'scripted-test-provider';

class EchoTool extends AbstractTool {
  override get schema(): IToolSchema {
    return {
      name: 'echo_tool',
      description: 'echoes its input back',
      parameters: { type: 'object' as const, properties: {} },
    };
  }

  protected override async executeImpl(_parameters: TToolParameters): Promise<IToolResult> {
    return { success: true, data: { echoed: true } };
  }
}

function buildAgent(): { agent: ConversationAgent; scripted: ReturnType<typeof createScriptedProvider> } {
  const scripted = createScriptedProvider([{ text: 'done' }, { text: 'done again' }]);
  const config: IAgentConfig = {
    name: 'Fresh Agent',
    aiProviders: [scripted.provider],
    defaultModel: { provider: PROVIDER_NAME, model: 'test-model' },
    logging: { level: 'silent', enabled: false },
  };
  return { agent: new ConversationAgent(config), scripted };
}

describe('a freshly constructed agent', () => {
  it('accepts registerTool before any run, and the tool reaches the model', async () => {
    const { agent, scripted } = buildAgent();

    // Threw `Tools is not initialized` here. The second half matters as much as the first: a
    // register that succeeds but never reaches the provider would be the same defect, quieter.
    agent.registerTool(new EchoTool());
    await agent.run('hello');

    expect(scripted.chatOptions[0]?.tools?.map((t) => t.name)).toContain('echo_tool');
  });

  it('accepts unregisterTool before any run', async () => {
    const { agent, scripted } = buildAgent();

    agent.registerTool(new EchoTool());
    agent.unregisterTool('echo_tool');
    await agent.run('hello');

    expect(scripted.chatOptions[0]?.tools ?? []).toHaveLength(0);
  });

  it('swapDefaultProvider works on a fresh agent — the model state is set up by the constructor', () => {
    // `swapDefaultProvider` calls `aiProviders.addProvider` and then `configManager.setModel`.
    // Neither needs an initialized agent: the constructor establishes the provider registry and the
    // current (provider, model) pair, synchronously, from already-validated config. Kept as an
    // explicit case rather than folded into the enumeration below, because it has to get past both.
    const { agent } = buildAgent();
    const replacement = createScriptedProvider([{ text: 'from the replacement' }]);

    expect(() => agent.swapDefaultProvider(replacement.provider, 'swapped-model')).not.toThrow();
    expect(agent.getModel().provider).toBe(replacement.provider.name);
  });

  it('still refuses after the agent is destroyed, and says THAT rather than "not initialized"', async () => {
    // The flag's real meaning. Reporting teardown as "not initialized" is what sent the original
    // investigation looking for a missing await that did not exist.
    const { agent } = buildAgent();
    await agent.run('hello');
    await agent.destroy();

    expect(() => agent.registerTool(new EchoTool())).toThrow(/disposed/);
  });

  it('every synchronous public method works on an agent that has never run', async () => {
    // The enumeration: nothing in the repository called `registerTool`, which is how a public method
    // stayed broken. A method added to this surface without a caller must at least be exercised here.
    const { agent } = buildAgent();

    const calls: Array<[string, () => unknown]> = [
      ['getConfig', () => agent.getConfig()],
      ['getHistory', () => agent.getHistory()],
      ['getFullHistory', () => agent.getFullHistory()],
      ['getSystemPrompt', () => agent.getSystemPrompt()],
      ['getStats', () => agent.getStats()],
      ['registerTool', () => agent.registerTool(new EchoTool())],
      ['unregisterTool', () => agent.unregisterTool('echo_tool')],
      ['updateSystemPrompt', () => agent.updateSystemPrompt('be brief')],
      // These three read or write what the constructor establishes, so they belong to the
      // enumerated surface. It has no named exceptions; if one is ever needed it belongs in a list
      // of its own, not omitted -- an omission is how a method stays broken with nobody noticing.
      ['getModel', () => agent.getModel()],
      ['setModel', () => agent.setModel({ provider: PROVIDER_NAME, model: 'another-model' })],
      [
        'swapDefaultProvider',
        () => agent.swapDefaultProvider(createScriptedProvider([]).provider, 'swapped-model'),
      ],
    ];

    const threw: string[] = [];
    for (const [name, call] of calls) {
      try {
        call();
      } catch (error) {
        threw.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    expect(threw).toEqual([]);
  });
});
