import { describe, expect, it } from 'vitest';

import { buildMail, mailAnswerOf, recipientRefused, renderMail, sendMail } from '../index.js';

const failure = (code?: string) => Object.assign(new Error('no'), code ? { code } : {});

describe('what is known of a mail the service did not take', () => {
  it.each([
    ['refused', 'E_RECIPIENT_SUPPRESSED'],
    ['refused', 'E_RECIPIENT_NOT_ALLOWED'],
    ['refused', 'E_VALIDATION_ERROR'],
    ['refused', 'E_FIELD_MISSING'],
    ['refused', 'E_TOO_MANY_RECIPIENTS'],
    ['refused', 'E_SENDER_NOT_VERIFIED'],
    ['refused', 'E_ACCOUNT_SUSPENDED'],
    ['refused', 'E_CONTENT_TOO_LARGE'],
    ['refused', 'E_HEADER_NOT_ALLOWED'],
    ['refused', 'E_HEADERS_TOO_LARGE'],
    ['later', 'E_RATE_LIMIT_EXCEEDED'],
    ['later', 'E_DAILY_LIMIT_EXCEEDED'],
    ['later', 'E_EMAIL_SENDING_NOT_READY'],
    ['unknown', 'E_DELIVERY_FAILED'],
    ['unknown', 'E_INTERNAL_SERVER_ERROR'],
    ['unknown', 'E_SOMETHING_NEW'],
    ['unknown', undefined],
  ])('%s: %s', (answer, code) => {
    expect(mailAnswerOf(failure(code))).toBe(answer);
  });

  it('a mail the service did not even take for one is refused', () => {
    expect(mailAnswerOf(new TypeError('malformed'))).toBe('refused');
    expect(mailAnswerOf(Object.assign(new TypeError('x'), { code: 'E_DELIVERY_FAILED' }))).toBe(
      'unknown',
    );
  });

  it('tells an address that is no good from a service that could not send', () => {
    for (const code of ['E_RECIPIENT_SUPPRESSED', 'E_VALIDATION_ERROR', 'E_FIELD_MISSING'])
      expect(recipientRefused(failure(code))).toBe(true);
    for (const code of ['E_SENDER_NOT_VERIFIED', 'E_RATE_LIMIT_EXCEEDED', undefined])
      expect(recipientRefused(failure(code))).toBe(false);
  });
});

describe('handing a mail over', () => {
  const mail = {
    to: 'a@example.org',
    from: 'b@post.test',
    senderName: 'B',
    subject: 's',
    text: 't',
  };
  const binding = (answer: () => Promise<unknown> = () => Promise.resolve()) => {
    const sent: unknown[] = [];
    return { sent, send: (message: unknown) => (sent.push(message), answer()) };
  };

  it('names the sender, and only what there is besides', async () => {
    const post = binding();
    await sendMail(post, mail);
    const headers = { 'List-Unsubscribe': '<https://a.test/stop>' };
    await sendMail(post, { ...mail, html: 'h', replyTo: 'c@example.org', headers });
    const plain = { to: mail.to, from: { email: mail.from, name: 'B' }, subject: 's', text: 't' };
    expect(post.sent).toEqual([plain, { ...plain, html: 'h', replyTo: 'c@example.org', headers }]);
  });

  it('gives the error of the service as it is', async () => {
    const full = failure('E_RATE_LIMIT_EXCEEDED');
    await expect(
      sendMail(
        binding(() => Promise.reject(full)),
        mail,
      ),
    ).rejects.toBe(full);
  });
});

describe('the body of a mail', () => {
  it('keeps the lines of what somebody wrote, and escapes the rest', () => {
    const { text, html } = renderMail({
      paragraphs: ['From <me>'],
      after: ['Dear all,\nsee you\n\nMe'],
    });
    expect(text).toBe('From <me>\n\nDear all,\nsee you\n\nMe');
    expect(html).toContain(
      '<p>From &lt;me&gt;</p><p>Dear all,<br>see you<br><br>Me</p></body></html>',
    );
  });

  it('never lets a value break out of a header', () => {
    const mail = buildMail('a@x.org\r\nbcc: b@x.org', 'c@x.org', 'Hi\nthere', {
      paragraphs: ['x'],
    });
    expect(mail).toMatchObject({ to: 'a@x.org bcc: b@x.org', subject: 'Hi there' });
  });
});
