import { Writable } from 'node:stream';

import { streamsFor } from '../terminal-output/for-program.js';

/**
 * Reserve process stdout for MCP before normal CLI startup can emit a notice.
 *
 * A client that stops reading fails the write, which the carrier that made it hears on the protocol
 * stream while it serves. Nobody else needs to: the same error on stdout, on either once the
 * carrier has stopped, or on stderr for a notice nobody takes, does not end the process, which still
 * has what the run holds to close.
 */
export function reserveMcpStdout(): { protocol: Writable; restore(): void } {
  const { stdout, stderr } = streamsFor('protocol');
  const originalWrite = stdout.write;
  const protocol = new Writable({
    write(chunk, encoding, callback) {
      originalWrite.call(stdout, chunk, encoding, callback);
    },
  });
  const clientIsGone = (): void => undefined;
  protocol.on('error', clientIsGone);
  stdout.on('error', clientIsGone);
  stderr.on('error', clientIsGone);
  stdout.write = stderr.write.bind(stderr) as typeof stdout.write;
  return {
    protocol,
    restore() {
      stdout.write = originalWrite;
      stdout.off('error', clientIsGone);
      stderr.off('error', clientIsGone);
    },
  };
}
