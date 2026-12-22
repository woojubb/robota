/**
 * The shell tools' descriptions as a provider receives them in a running session. A `/sandbox`
 * change between two model requests must reach the second one; a schema copied at session start
 * would pass a check on the bare tool and still send stale text.
 */

import { describe, expect, it } from 'vitest';

import { OsSandboxClient } from '@robota-sdk/agent-tools/node';

import { scriptedSession } from '../../testing/index.js';

import type { IToolSchema } from '@robota-sdk/agent-core';

function descriptionOf(tools: readonly IToolSchema[] | undefined, name: string): string {
  const tool = tools?.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`the request did not carry the ${name} tool`);
  return tool.description;
}

describe('shell tool descriptions in a running session', () => {
  it('reach the next model request after a sandbox change', async () => {
    const client = new OsSandboxClient({
      root: process.cwd(),
      availability: { backend: 'bubblewrap', executable: 'bwrap', missing: [] },
      settings: { enabled: true, network: false, excludedCommands: ['git'] },
      projectStateDirectory: '.product',
      userQuarantineDirectory: '/tmp/unused-quarantine',
    });
    const harness = scriptedSession({
      turns: [{ text: 'first' }, { text: 'second' }],
      sandboxClient: client,
    });
    try {
      await harness.submit('one');
      client.configure({ network: true, excludedCommands: [] });
      await harness.submit('two');

      expect(harness.requestTools).toHaveLength(2);
      const [before, after] = harness.requestTools;
      for (const name of ['Bash', 'Shell']) {
        expect(descriptionOf(before, name)).toContain('Commands have no network access.');
        expect(descriptionOf(before, name)).toContain('run these programs on the host');
        expect(descriptionOf(after, name)).toContain('Commands have network access.');
        expect(descriptionOf(after, name)).not.toContain('run these programs on the host');
      }
    } finally {
      await harness.dispose();
    }
  });
});
