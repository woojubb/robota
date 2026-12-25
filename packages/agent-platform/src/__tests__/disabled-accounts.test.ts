import { afterEach, describe, expect, it } from 'vitest';

import { PlatformApiError, PlatformClient } from '../client/client.js';
import { sha256Hex } from '../kernel/ids.js';
import { CONSOLE_URL, capturingMailer, linkIn, startHarness, type IHarness } from './helpers.js';
import { STORAGES } from './storages.js';
import { TEXT_ECHO, createGate, textEchoBinding } from './toy.js';

const PASSWORD = 'correct horse battery';
const ADDRESS = 'dev@example.com';

const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof PlatformApiError) return error.code;
    throw error;
  }
};

describe.each(STORAGES)('an account an operator disabled, over %s storage', (_name, make) => {
  const open: IHarness[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((harness) => harness.close()));
  });

  /** A deployment that proves addresses by mail, and a browser that keeps its session cookie. */
  async function start() {
    const storage = make();
    const mail = capturingMailer();
    let now = new Date('2026-12-19T10:00:00.000Z');
    const pending: Promise<unknown>[] = [];
    const gate = createGate();
    const harness = await startHarness({
      storage,
      capabilities: [textEchoBinding({ gate })],
      heartbeatMs: 20,
      accountMail: { mailer: mail.mailer, publicUrl: CONSOLE_URL },
      clock: () => now,
      defer: (work) => void pending.push(work),
    });
    open.push(harness);
    const browser = () => {
      let cookie = '';
      return new PlatformClient({
        baseUrl: harness.baseUrl,
        fetch: (async (input: RequestInfo | URL, init: RequestInit = {}) => {
          const headers = new Headers(init.headers);
          if (cookie) headers.set('cookie', cookie);
          headers.set('sec-fetch-site', 'same-origin');
          const response = await fetch(input, { ...init, headers });
          await Promise.all(pending.splice(0));
          cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
          return response;
        }) as typeof fetch,
      });
    };
    const signUp = async () => {
      const person = browser();
      await person.signUp(ADDRESS);
      await person.confirmAccount(linkIn(mail.sent.at(-1)).token, PASSWORD);
      return person;
    };
    return {
      ...harness,
      operator: harness.client,
      storage,
      sent: mail.sent,
      gate,
      browser,
      signUp,
      nextDay: () => (now = new Date(now.getTime() + 86_400_000)),
    };
  }

  it('has no session, sign-in, key, run or new project, and gets no mail', async () => {
    const { operator, browser, signUp, sent, gate, nextDay } = await start();
    const person = await signUp();
    const account = await person.account();
    const project = await person.createProject('one');
    const caller = operator.withToken((await person.issueKey(project.id, 'k')).secret);
    await caller.putRun('run-working', { capability: TEXT_ECHO, request: { text: 'x' } });
    await gate.reached;

    expect(await operator.disableAccount(account.id)).toEqual({
      disabled: true,
      account: { ...account, status: 'disabled' },
    });

    expect((await person.session()).signedIn).toBe(false);
    expect(await code(person.createProject('two'))).toBe('unauthenticated');
    expect(await code(browser().openSession(ADDRESS, PASSWORD))).toBe('unauthenticated');
    expect(await code(caller.usage())).toBe('unauthenticated');
    expect(
      await code(caller.putRun('run-after-it', { capability: TEXT_ECHO, request: { text: 'x' } })),
    ).toBe('unauthenticated');
    // What was already working is stopped.
    let working = await operator.getProjectRun(project.id, 'run-working', 5);
    while (working.status === 'running')
      working = await operator.getProjectRun(project.id, 'run-working', 5);
    expect(working.status).toBe('cancelled');
    nextDay();
    const before = sent.length;
    await browser().signUp(ADDRESS);
    await browser().recoverAccount(ADDRESS);
    expect(sent).toHaveLength(before);
  });

  it('cannot be followed by a new account at the address, even once it is deleted', async () => {
    const { operator, storage, browser, signUp, sent, nextDay } = await start();
    const account = await (await signUp()).account();
    await operator.disableAccount(ADDRESS.toUpperCase());
    await operator.removeAccount(account.id);
    nextDay();
    const before = sent.length;
    // The answer says nothing of it, as for any address.
    expect(await browser().signUp(ADDRESS)).toMatchObject({ confirmationSent: true });
    expect(sent).toHaveLength(before);
    expect(await operator.listAccounts()).toEqual([]);
    expect(await code(operator.createAccount(ADDRESS, PASSWORD))).toBe('forbidden');
    // Only a digest of the address is left.
    expect(await storage.transaction((tx) => tx.listBannedAddresses())).toEqual([
      await sha256Hex(ADDRESS),
    ]);

    expect(await operator.enableAccount(ADDRESS)).toEqual({ disabled: false });
    expect(await storage.transaction((tx) => tx.listBannedAddresses())).toEqual([]);
    await browser().signUp(ADDRESS);
    expect(sent).toHaveLength(before + 1);
  });

  it('works again when enabled, with its projects as they were and no old session', async () => {
    const { operator, browser, signUp } = await start();
    const person = await signUp();
    const { id } = await person.account();
    const kept = await person.createProject('kept');
    const stopped = await person.createProject('stopped');
    await operator.suspendProject(stopped.id);
    const { secret } = await person.issueKey(kept.id, 'k');
    await operator.disableAccount(id);
    await operator.disableAccount(ADDRESS);
    expect((await operator.getProject(kept.id)).status).toBe('suspended');

    expect(await operator.enableAccount(id)).toMatchObject({
      disabled: false,
      account: { id, status: 'active' },
    });
    expect((await operator.getProject(kept.id)).status).toBe('active');
    expect((await operator.getProject(stopped.id)).status).toBe('suspended');
    expect((await operator.withToken(secret).usage()).projectId).toBe(kept.id);
    expect((await person.session()).signedIn).toBe(false);
    expect((await browser().openSession(ADDRESS, PASSWORD)).signedIn).toBe(true);
  });

  it('is not followed by one at another spelling of its mailbox, which no one else is kept from', async () => {
    const { operator, browser, sent } = await start();
    const mails = async (address: string) => {
      const before = sent.length;
      await browser().signUp(address);
      return sent.length - before;
    };
    await operator.disableAccount('ada+old@example.com');
    expect(await mails('ada@example.com')).toBe(0);
    expect(await mails('ada+new@example.com')).toBe(0);
    expect(await code(operator.createAccount('ada+2@example.com', PASSWORD))).toBe('forbidden');
    expect(await mails('a.da@example.com')).toBe(1);
    await operator.disableAccount('some.one@gmail.com');
    expect(await mails('someone+1@googlemail.com')).toBe(0);
    await operator.enableAccount('ada@example.com');
    expect(await mails('ada+new@example.com')).toBe(1);
  });

  it('can be an address with no account, and is confirmed afterwards when it never was', async () => {
    const { operator, browser, sent } = await start();
    expect(await operator.disableAccount(ADDRESS)).toEqual({
      disabled: true,
      message: 'No account has this address; nobody can sign up with it now',
    });
    await browser().signUp(ADDRESS);
    expect(sent).toHaveLength(0);
    await operator.enableAccount(ADDRESS);
    await browser().signUp(ADDRESS);
    const { token } = linkIn(sent.at(-1));
    await operator.disableAccount(ADDRESS);
    expect(await code(browser().confirmAccount(token, PASSWORD))).toBe('invalid_request');
    expect((await operator.enableAccount(ADDRESS)).account?.status).toBe('unconfirmed');
  });

  it('is an operating power that keeps the last admin and names what it cannot find', async () => {
    const { operator, signUp } = await start();
    const person = await signUp();
    const { id } = await person.account();
    expect(await code(person.disableAccount(id))).toBe('forbidden');
    expect(await code(person.enableAccount(id))).toBe('forbidden');
    expect(await code(operator.disableAccount('a_unknown'))).toBe('not_found');
    expect(await code(operator.disableAccount('not an address@'))).toBe('invalid_request');
    expect(await code(operator.enableAccount('nobody@example.com'))).toBe('not_found');
    await operator.setAccountRole(id, 'admin');
    expect(await code(operator.disableAccount(id))).toBe('invalid_request');
  });
});
