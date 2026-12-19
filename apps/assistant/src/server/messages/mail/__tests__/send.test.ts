import { describe, expect, it } from 'vitest';

import { CHECK_ADDRESS } from '../../../directory/people';
import { answerOf, handOver } from '../send';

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
    expect(answerOf(failure(code))).toBe(answer);
  });
});

it('a mail the service did not even take for one is refused', () => {
  expect(answerOf(new TypeError('malformed'))).toBe('refused');
  expect(answerOf(Object.assign(new TypeError('x'), { code: 'E_DELIVERY_FAILED' }))).toBe(
    'unknown',
  );
});

describe('handing a mail over', () => {
  const mail = { to: 'a@example.org', from: 'desk@post.test', subject: 's', text: 't', html: 'h' };
  const binding = () => {
    const sent: unknown[] = [];
    const send = (message: unknown) => {
      sent.push(message);
      return Promise.resolve({ messageId: '1' });
    };
    return { sent, send } as unknown as SendEmail & { sent: unknown[] };
  };

  it('names the sender, and where an answer goes when that is somebody else', async () => {
    const post = binding();
    await handOver(post, mail);
    const headers = { 'List-Unsubscribe': '<https://desk.test/stop>' };
    await handOver(post, { ...mail, replyTo: 'b@example.org', senderName: 'Jiwoo', headers });
    const from = { email: 'desk@post.test', name: 'Desk' };
    expect(post.sent).toEqual([
      { ...mail, from },
      { ...mail, from: { ...from, name: 'Jiwoo' }, replyTo: 'b@example.org', headers },
    ]);
  });

  it('sends nothing in a local run, and never anything to the account of the check', async () => {
    const post = binding();
    await handOver(undefined, mail);
    await handOver(post, { ...mail, to: CHECK_ADDRESS });
    expect(post.sent).toEqual([]);
  });
});
