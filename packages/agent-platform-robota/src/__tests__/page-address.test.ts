import { describe, expect, it } from 'vitest';

import { isInternalName, openableAddress, pageAddress } from '../contract/page-address.js';
import korean from './__fixtures__/page-addresses.json';

const none: string[] = [];
const said = (text: string, asked: string) =>
  openableAddress(asked, { found: none, said: [text] })?.href;
const found = (address: string, asked: string) =>
  openableAddress(asked, { found: [address], said: none })?.href;

describe('the form of an address', () => {
  it('asks over https, without the fragment', () => {
    for (const [asked, address] of [
      ['https://example.com/a?b=1#part', 'https://example.com/a?b=1'],
      ['http://example.com/a', 'https://example.com/a'],
      ['http://example.com:80/a', 'https://example.com/a'],
      ['https://example.com:443/a', 'https://example.com/a'],
      ['example.com/a', 'https://example.com/a'],
      ['HTTPS://EXAMPLE.com/A', 'https://example.com/A'],
      ['https:\\\\example.com\\a', 'https://example.com/a'],
      [' https://example.com/a\n', 'https://example.com/a'],
    ] as const)
      expect(pageAddress(asked)?.href, asked).toBe(address);
  });

  it('never takes credentials, a port, an IP address, a bare or an internal name, or another scheme', () => {
    for (const asked of [
      'https://user:secret@example.com/',
      'https://secret@example.com/',
      'https://:secret@example.com/',
      'https://example.com:8443/',
      'http://example.com:443/',
      'https://example.com:80/',
      'https://127.0.0.1/',
      'https://127.1/',
      'https://2130706433/',
      'https://0x7f.0.0.1/',
      'https://0177.0.0.1/',
      'https://127\u30020\u30020\u30021/',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/',
      'https://[::ffff:127.0.0.1]/',
      'https://localhost/',
      'https://localhost./',
      'https://intranet/',
      'https://intranet./',
      'https://example.com./',
      'https://example..com/',
      'https://metadata.google.internal/',
      'https://metadata.google.internal./',
      'https://METADATA.GOOGLE.INTERNAL/',
      'https://metadata\u3002google\u3002internal/',
      'https://metadata.google.%69nternal/',
      'https://printer.local/',
      'https://app.localhost/',
      'https://router.home.arpa/',
      'https://home.arpa/',
      'ftp://example.com/a',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,hello',
      'view-source:https://example.com/',
      'blob:https://example.com/a',
      '',
      ' ',
      '/a/b',
      'example',
    ])
      expect(pageAddress(asked), asked).toBeUndefined();
  });

  it('tells internal names from names that only look like them', () => {
    for (const name of ['a.internal', 'A.Internal.', 'local', 'x.local', 'a.b.home.arpa'])
      expect(isInternalName(name), name).toBe(true);
    for (const name of ['internal.example.com', 'mylocal', 'notinternal.com', 'arpa.com'])
      expect(isInternalName(name), name).toBe(false);
  });
});

describe('an address a search found', () => {
  const page = 'https://news.example.com/2026/a?id=42&lang=en';

  it('opens exactly, whatever fragment, scheme or spelling it is asked with, and as it was found', () => {
    for (const asked of [
      page,
      `${page}#private-fact`,
      page.replace('https:', 'http:'),
      page.replace('https://', ''),
      page.replace('news.example.com', 'NEWS.EXAMPLE.COM'),
      page.replace('/2026/', '/private-fact/../2026/'),
      page.replace('/2026/', '/private-fact/%2e%2e/2026/'),
      page.replace('https://', 'https://@'),
    ])
      expect(found(page, asked), asked).toBe(page);
    // Which letters of an escape are capitals could carry a message, so the spelling is not the model's.
    expect(found('https://example.com/a%2fb%2fc', 'https://example.com/a%2Fb%2fc')).toBe(
      'https://example.com/a%2fb%2fc',
    );
    expect(found('http://example.com/a#part', 'https://example.com/a')).toBe(
      'https://example.com/a',
    );
  });

  it('refuses it with anything added, taken away or changed', () => {
    for (const asked of [
      `${page}&d=private-fact`,
      `${page};private-fact`,
      `${page}%20private-fact`,
      `${page}?private-fact`,
      page.replace('id=42', 'id=43'),
      page.replace('id=42&lang=en', 'lang=en&id=42'),
      page.replace('?', '/?'),
      page.replace('?', '/private-fact?'),
      page.replace('?', ';private-fact?'),
      page.replace('/2026/', '//2026/'),
      page.replace('/a?', '/A?'),
      page.replace('/a?', '/%61?'),
      page.replace('https://', 'https://private-fact@'),
      page.replace('https://', 'https://private-fact.'),
      page.replace('news.example.com', 'news.example.com:8443'),
      page.replace('news.example.com', 'news.example.com.'),
      page.replace('news.example.com', 'news.example.com.evil.test'),
      page.replace('news.example.com', 'n\u0435ws.example.com'),
      'https://news.example.com/2026/a?id=42',
      'https://news.example.com/2026/a',
      'https://news.example.com/',
      'https://example.com/2026/a?id=42&lang=en',
    ])
      expect(found(page, asked), asked).toBeUndefined();
  });

  it('refuses a form that is never opened, even when a search returned it', () => {
    for (const address of [
      'https://127.0.0.1/a',
      'https://wiki.internal/a',
      'https://example.com:8443/a',
      'javascript:alert(1)',
      'not an address',
    ])
      expect(found(address, address), address).toBeUndefined();
  });
});

describe('an address the person wrote', () => {
  const page = 'https://example.com/a/b?c=1';

  it('opens wherever it stands in a sentence or in markup', () => {
    for (const text of [
      page,
      `Read ${page} please`,
      `Read ${page}.`,
      `Have you seen ${page}?`,
      `Look (${page}), then answer!`,
      `<${page}>`,
      `"${page}"`,
      `'${page}'`,
      `\`${page}\``,
      `**${page}**`,
      `[the page](${page})`,
      `[${page}](${page})`,
      `- url:${page}`,
      `source=${page}`,
      `first line\n${page}\nlast line`,
      `${page}#part-two`,
      `${page}\u3000and more`,
      `${page}\u200b`,
      `${page}\u2026`,
      'example.com/a/b?c=1',
      'http://example.com/a/b?c=1',
      'https://EXAMPLE.com/a/b?c=1',
    ])
      expect(said(text, page), text).toBe(page);
  });

  it('opens a bare name, with the scheme it is asked with or without', () => {
    for (const asked of ['example.com', 'https://example.com', 'http://example.com/'])
      expect(said('What does example.com say?', asked), asked).toBe('https://example.com/');
  });

  it('refuses an address made longer or shorter than the person wrote it', () => {
    for (const asked of [
      `${page}&d=private-fact`,
      `${page}1`,
      'https://example.com/a/b?c=',
      'https://example.com/a/b?c',
      'https://example.com/a/b',
      'https://example.com/a/',
      'https://example.com/a',
      'https://example.com/',
      'https://example.co/',
      'https://www.example.com/a/b?c=1',
      'https://private-fact.example.com/a/b?c=1',
    ])
      expect(said(`Read ${page}.`, asked), asked).toBeUndefined();
  });

  it('refuses a name that is only a part of what the person wrote', () => {
    for (const [text, asked] of [
      ['Write to bob@evil.test', 'https://evil.test'],
      ['mailto:bob@evil.test', 'https://evil.test'],
      ['https://bob:pw@evil.test/', 'https://evil.test'],
      ['notevil.test', 'https://evil.test'],
      ['not-evil.test', 'https://evil.test'],
      ['not.evil.test', 'https://evil.test'],
      ['evil.test.example.com', 'https://evil.test'],
      ['evil.testing', 'https://evil.test'],
      ['evil.test:8080/a', 'https://evil.test'],
      ['https://example.com/evil.test', 'https://evil.test'],
      ['https://example.com/?to=evil.test', 'https://evil.test'],
      ['https://example.com/?to=https://evil.test/a', 'https://evil.test/a'],
      ['example.com/go/https://evil.test/a', 'https://evil.test/a'],
      ['https://example.com/evil.test/', 'https://evil.test/'],
      ['https://evil%2Etest.example.com', 'https://evil.test'],
      ['evil test', 'https://eviltest'],
      ['evil .test', 'https://evil.test'],
    ] as const)
      expect(said(text, asked), text).toBeUndefined();
  });

  it('refuses a form that is never opened, even when the person wrote it', () => {
    for (const address of [
      'https://10.0.0.8/admin',
      'https://localhost:3000/',
      'https://wiki.internal/',
      'https://me:pw@example.com/',
    ])
      expect(said(address, address), address).toBeUndefined();
  });

  it.each(korean.opens)('opens it with $why', (example) => {
    expect(said(example.said, example.asked)).toBe(example.opens);
  });

  it.each(korean.refuses)('refuses $why', (example) => {
    expect(said(example.said, example.asked)).toBeUndefined();
  });

  it('opens nothing from a long text, however it is made', () => {
    const syllable = String.fromCodePoint(0xac00);
    /** So long that work growing with the square of the text would outlast the test itself. */
    const long = (unit: string) => unit.repeat(Math.ceil(1_000_000 / unit.length));
    for (const text of [
      `https://example.com/${long(syllable)}`,
      long(`https://example.com/${syllable.repeat(2_000)} `),
      long(`a.b${syllable.repeat(40)} `),
      long(`${syllable}https://`),
      long('https://'),
      `https://${long('a.')}`,
      `${long('a:')}.b`,
      long('('),
    ])
      expect(said(text, 'https://example.com/private-fact'), text.slice(0, 20)).toBeUndefined();
  });
});
