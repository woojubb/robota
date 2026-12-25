/** A start while secure mode is on, on a platform that keeps secure conversations and on one that does not. */
import { afterEach, describe, expect, it } from 'vitest';

import {
  cleanupTestProductRuntimes,
  createTestProductRuntime,
} from '../../__tests__/helpers/product-runtime.js';
import { assertProductConversationLaunch, overrideProductSecureMode } from '../session-sealing.js';

afterEach(cleanupTestProductRuntimes);

function start(platform: NodeJS.Platform, args: readonly string[], secure = true): () => void {
  const runtime = createTestProductRuntime();
  overrideProductSecureMode(runtime, secure);
  return () =>
    assertProductConversationLaunch(runtime, ['node', 'test-product', ...args], platform);
}

describe('a start while secure conversations are on', () => {
  it.each([[[]], [['-p', 'hi']], [['--help']], [['session', 'list']], [['--serve']]])(
    'is refused on Windows for %j, naming the way back',
    (args) => {
      expect(start('win32', args)).toThrow(
        'Secure conversations are unavailable on Windows in this release. Run `secure disable` to use plaintext conversations.',
      );
    },
  );

  it('lets the `secure` commands through on Windows, so the person can turn it off', () => {
    expect(start('win32', ['secure', 'disable'])).not.toThrow();
  });

  it.each(['darwin', 'linux'] as const)('goes on on %s', (platform) => {
    expect(start(platform, ['-p', 'hi'])).not.toThrow();
  });

  it('does not concern a plain state root on Windows', () => {
    expect(start('win32', ['-p', 'hi'], false)).not.toThrow();
  });
});
