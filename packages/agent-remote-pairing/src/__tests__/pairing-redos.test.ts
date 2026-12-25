/**
 * `extractDtlsFingerprint` must be linear, and must not bind SDP free text.
 *
 * This is the one polynomial-ReDoS case with a genuinely **remote** source rather than a library
 * one: the SDP is
 * delivered by the (untrusted, content-blind) signaling relay, and `extractDtlsFingerprint` runs on it BEFORE the
 * pairing confirmation — it produces the very value that confirmation binds.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { extractDtlsFingerprint, extractDtlsFingerprintAttribute } from '../pairing.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

/**
 * A linear scan of 4 million characters takes milliseconds; one that rescans to the end of input from
 * every `a=fingerprint:` takes minutes, so it cannot finish inside the bound every test runs under.
 */
const PUMP = 'a=fingerprint:'.repeat(286_000);

describe('extractDtlsFingerprint — linearity', () => {
  it('rejects an SDP pumped with `a=fingerprint:` on one line', () => {
    // The line starts like an attribute, so it is refused as a malformed one.
    expect(() => extractDtlsFingerprint(PUMP)).toThrow(/malformed DTLS fingerprint/);
  });

  it('rejects an SDP whose pump sits in another line’s free text', () => {
    // The realistic shape: a relay stuffs the session-name line, which is free-form and which no DTLS stack
    // reads. Unanchored, every `a=fingerprint:` inside it started a fresh scan to end of input.
    expect(() => extractDtlsFingerprint(`s=${PUMP}`)).toThrow(/no DTLS fingerprint/);
  });
});

describe('extractDtlsFingerprint — result is pinned', () => {
  const EXPECTED =
    'E9:A0:10:9D:94:1C:0A:FC:FE:76:D3:0A:B8:FB:2C:7C:82:E0:A3:83:FF:22:78:62:9B:C3:82:1F:2C:CC:25:A3';

  it('still reads the werift offer fixture (CRLF, session-level line)', () => {
    expect(extractDtlsFingerprint(readFileSync(join(FIXTURES, 'werift-offer.sdp'), 'utf8'))).toBe(
      EXPECTED,
    );
  });

  it('still reads a minimal LF-only SDP', () => {
    const sdp =
      'v=0\no=- 1 1 IN IP4 0.0.0.0\ns=-\na=fingerprint:sha-256 ab:cd:ef\nm=application 9\n';
    expect(extractDtlsFingerprint(sdp)).toBe('AB:CD:EF');
  });

  it('still fails closed when no fingerprint attribute is present', () => {
    expect(() => extractDtlsFingerprint('v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\ns=-\r\n')).toThrow(
      /no DTLS fingerprint/,
    );
  });
});

describe('extractDtlsFingerprint — free text is not an attribute', () => {
  it('ignores `a=fingerprint:` smuggled into another line and takes the real attribute', () => {
    // A signaling relay controls the SDP text. `s=` is free-form and no DTLS stack reads it, so a value placed
    // there must never become the one the channel binding confirms.
    const sdp =
      's=room a=fingerprint:sha-256 DE:AD:BE:EF\r\na=fingerprint:sha-256 AB:CD:EF\r\nm=application 9\r\n';
    expect(extractDtlsFingerprint(sdp)).toBe('AB:CD:EF');
  });

  it('fails closed when the only occurrence is mid-line free text', () => {
    expect(() => extractDtlsFingerprint('s=room a=fingerprint:sha-256 DE:AD\r\n')).toThrow(
      /no DTLS fingerprint/,
    );
  });
});

describe('extractDtlsFingerprint — exactly one fingerprint', () => {
  it('refuses an SDP that advertises two different fingerprints', () => {
    // A DTLS stack accepts a certificate matching ANY advertised fingerprint, so a second value would let the
    // verified certificate differ from the bound one.
    const sdp =
      'v=0\r\na=fingerprint:sha-256 AB:CD:EF\r\na=fingerprint:sha-256 12:34:56\r\nm=application 9\r\n';
    expect(() => extractDtlsFingerprint(sdp)).toThrow(/more than one DTLS fingerprint/);
  });

  it('refuses the same value under a different algorithm', () => {
    const sdp = 'a=fingerprint:sha-256 AB:CD:EF\r\na=fingerprint:sha-1 AB:CD:EF\r\n';
    expect(() => extractDtlsFingerprint(sdp)).toThrow(/more than one DTLS fingerprint/);
  });

  it('refuses a line a looser parser would read as a second fingerprint', () => {
    const upper = 'a=fingerprint:sha-256 AB:CD:EF\r\na=FINGERPRINT:sha-256 12:34:56\r\n';
    const indented = 'a=fingerprint:sha-256 AB:CD:EF\r\n a=fingerprint:sha-256 12:34:56\r\n';
    const spaced = 'a=fingerprint:sha-256 AB:CD:EF\r\na = fingerprint:sha-256 12:34:56\r\n';
    for (const sdp of [upper, indented, spaced]) {
      expect(() => extractDtlsFingerprint(sdp)).toThrow(/malformed DTLS fingerprint/);
    }
  });

  it('accepts one value repeated per m-section, in any case', () => {
    const sdp =
      'a=fingerprint:sha-256 ab:cd:ef\r\nm=application 9\r\na=fingerprint:SHA-256 AB:CD:EF\r\n';
    expect(extractDtlsFingerprintAttribute(sdp)).toEqual({
      algorithm: 'sha-256',
      value: 'AB:CD:EF',
    });
  });
});
