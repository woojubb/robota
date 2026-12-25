
import { productEnvironment } from '../../../product-config/src/__tests__/product-environment.js';

import { fileURLToPath } from 'node:url';

import { publicProductConfig } from '@robota-sdk/product-config';
import { loadProductConfig } from '@robota-sdk/product-config/node';
import { mergeConfig, resolveConfig } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

import { guiWebConfig } from '../../vite.config.js';

import type { HtmlTagDescriptor, Plugin } from 'vite';

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));

function directives(policy: string): Map<string, string> {
  return new Map(
    policy.split(';').map((part) => {
      const [name = '', ...sources] = part.trim().split(/\s+/u);
      return [name, sources.join(' ')];
    }),
  );
}

describe('the built GUI page’s content-security policy', () => {
  let policy: string;

  beforeAll(async () => {
    const product = publicProductConfig(loadProductConfig({ environment: productEnvironment() }));
    const config = await resolveConfig(
      mergeConfig(guiWebConfig(product, { command: 'build', mode: 'production' }), {
        root: packageRoot,
        configFile: false,
        logLevel: 'silent',
      }),
      'build',
      'production',
    );
    const plugin = config.plugins.find((candidate: Plugin) => candidate.name === 'agent-built-page-csp');
    const hook = plugin?.transformIndexHtml;
    if (typeof hook !== 'function') throw new Error('the built-page policy plugin is missing');
    const tags = (hook as () => HtmlTagDescriptor[])();
    const meta = tags.find((tag) => tag.attrs?.['http-equiv'] === 'Content-Security-Policy');
    policy = String(meta?.attrs?.['content']);
  });

  it('lets the page open its own origin as a frame, so it can host the app sandbox page', () => {
    expect(directives(policy).get('frame-src')).toBe("'self'");
  });

  it('keeps scripts to its own files and the network to a loopback WebSocket', () => {
    const parsed = directives(policy);
    expect(parsed.get('script-src')).toBe("'self'");
    expect(parsed.get('default-src')).toBe("'self'");
    expect(parsed.get('connect-src')).toBe('ws://127.0.0.1:* ws://localhost:*');
  });

  it('admits no remote origin anywhere', () => {
    expect(policy).not.toMatch(/https?:|\*\.|unsafe-eval/u);
  });
});
