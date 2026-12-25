import { describe, expect, it } from 'vitest';

import { redactDiagnosticText } from '../doctor-redaction.js';

describe('doctor redaction', () => {
  it('still masks URL userinfo', () => {
    expect(redactDiagnosticText('see https://user:hunter22@example.com/x')).toBe(
      'see https://[redacted]@example.com/x',
    );
  });

  // The bound keeps the redactor linear: a scheme run without one is retried to the end of a long
  // word from each of its word starts.
  it('reads a URL scheme of at most 32 characters', () => {
    const url = (schemeLength: number, userinfo: string) =>
      `${'a'.repeat(schemeLength)}://${userinfo}@example.com/x`;

    expect(redactDiagnosticText(url(32, 'user:hunter22'))).toBe(url(32, '[redacted]'));
    expect(redactDiagnosticText(url(33, 'user:hunter22'))).toBe(url(33, 'user:hunter22'));
  });

  it('returns a long word run that never reaches a URL scheme unchanged', () => {
    const text = `x-${'a-'.repeat(500_000)}`;

    expect(redactDiagnosticText(text) === text).toBe(true);
  });
});
