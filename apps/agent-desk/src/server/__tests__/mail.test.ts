import { describe, expect, it } from 'vitest';

import { composeCode, composeNotice, composeReport } from '../mail';
import { catalog } from '../messages';

describe('mail', () => {
  it('carries the sign-in code in the subject and the body', () => {
    const mail = composeCode({ to: 'a@x.com', from: 'desk@m.com', code: '123456', locale: 'en' });
    expect(mail.subject).toContain('123456');
    expect(mail.text).toContain('123456');
    expect(mail.html).toContain('123456');
  });

  it('is written in the recipient language', () => {
    const ko = composeCode({ to: 'a@x.com', from: 'desk@m.com', code: '123456', locale: 'ko' });
    const en = composeCode({ to: 'a@x.com', from: 'desk@m.com', code: '123456', locale: 'en' });
    expect(ko.subject).toBe(catalog('ko').mail.code.subject.replace('{code}', '123456'));
    expect(ko.subject).not.toBe(en.subject);
  });

  it('escapes everything interpolated into html and keeps headers on one line', () => {
    const mail = composeNotice({
      to: 'owner@x.com\r\nbcc: evil@x.com',
      from: 'desk@m.com',
      locale: 'en',
      agent: 'Mina\r\nBcc: evil@x.com',
      url: 'https://desk.test/app',
      name: '<b>Jo</b>',
      contact: '"><script>alert(1)</script>',
      note: "line one\nline <two> & 'three'",
    });
    expect(mail.subject).not.toMatch(/[\r\n]/u);
    expect(mail.to).not.toMatch(/[\r\n]/u);
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).not.toContain('<b>Jo');
    expect(mail.html).toContain('&lt;b&gt;Jo&lt;/b&gt;');
    expect(mail.html).toContain('line one<br>line &lt;two&gt; &amp; &#39;three&#39;');
    expect(mail.text).toContain("line <two> & 'three'");
  });

  it('writes the operator report in English', () => {
    const mail = composeReport({
      to: 'op@x.com',
      from: 'desk@m.com',
      slug: 'abcdefghjk',
      url: 'https://desk.test/a/abcdefghjk',
      ownerId: 'owner-7',
      reason: 'harmful',
      detail: '<i>x</i>',
    });
    expect(mail.subject).toBe('Report on abcdefghjk: harmful');
    expect(mail.html).toContain('&lt;i&gt;x&lt;/i&gt;');
    // With this id the operator can act on the owner.
    expect(mail.text).toContain('id is owner-7.');
  });
});
