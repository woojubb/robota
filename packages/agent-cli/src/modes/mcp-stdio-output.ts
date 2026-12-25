import { Writable } from 'node:stream';

/**
 * Reserve process stdout for MCP before normal CLI startup can emit a notice.
 *
 * A client that stops reading fails the write, which the carrier that made it hears on the protocol
 * stream while it serves. Nobody else needs to: the same error on stdout, on either once the
 * carrier has stopped, or on stderr for a notice nobody takes, does not end the process, which still
 * has what the run holds to close.
 */
export function reserveMcpStdout(): { protocol: Writable; restore(): void } {
  const originalWrite = process.stdout.write;
  const protocol = new Writable({
    write(chunk, encoding, callback) {
      originalWrite.call(process.stdout, chunk, encoding, callback);
    },
  });
  const clientIsGone = (): void => undefined;
  protocol.on('error', clientIsGone);
  process.stdout.on('error', clientIsGone);
  process.stderr.on('error', clientIsGone);
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
  return {
    protocol,
    restore() {
      process.stdout.write = originalWrite;
      process.stdout.off('error', clientIsGone);
      process.stderr.off('error', clientIsGone);
    },
  };
}
