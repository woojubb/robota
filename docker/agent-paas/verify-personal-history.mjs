// Executed in the disposable HTTPS client, with the private synthetic account fixture on stdin.
// The ordinary login and WS paths must still expose the original transcript after a round trip.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { url, code, session, marker } = JSON.parse(readFileSync('/client/reopen.json', 'utf8'));
const login = await fetch(new URL('/__monitor_login', url), {
  method: 'POST',
  redirect: 'manual',
  body: new URLSearchParams({ code }),
});
assert.equal(login.status, 303);
const page = await fetch(new URL(login.headers.get('location'), url), {
  headers: {
    cookie: login.headers
      .getSetCookie()
      .map((v) => v.split(';')[0])
      .join('; '),
  },
});
assert.equal(page.status, 200);
const wsUrl = /<meta name="ws-url" content="([^"]+)"/u.exec(await page.text())?.[1];
assert(wsUrl, 'authenticated page did not publish a socket');
const ws = new WebSocket(wsUrl.replaceAll('&amp;', '&'));
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Conversation did not reopen')), 10000);
    const finish = (fn) => {
      clearTimeout(timer);
      fn();
    };
    ws.addEventListener(
      'error',
      () => finish(() => reject(new Error('Could not connect to hosted chat'))),
      { once: true },
    );
    ws.addEventListener('open', () =>
      ws.send(
        JSON.stringify({ type: 'switch-session', sessionId: session, requestId: 'acceptance' }),
      ),
    );
    ws.addEventListener('message', ({ data }) => {
      const frame = JSON.parse(data);
      if (frame.type === 'session_switched' && frame.event?.sessionId === session)
        ws.send(JSON.stringify({ type: 'get-history' }));
      if (frame.type === 'history') {
        const body = JSON.stringify(frame);
        finish(() =>
          body.includes(marker) && body.includes('fixture-reply')
            ? resolve()
            : reject(new Error('Reopened chat did not have both saved messages')),
        );
      }
    });
  });
} finally {
  ws.close();
}
console.log('verified personal transcript');
