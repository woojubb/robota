// Execute the production worker with an in-process stand-in for its DNS and HTTP ports.
import '../../bin/register.mjs';
const { serveTelegram } = await import('../channels/node/telegram-worker.ts');
const owner = 4_000_000_001;
const chat = { id: owner, type: 'private' };
const ok = (result) => Response.json({ ok: true, result });
serveTelegram({
  lookup: async () => ['203.0.113.10'],
  fetch: async (url, init) => {
    if (
      process.env.PATH ||
      process.env.HOME ||
      process.argv.join(' ').includes('synthetic_fixture')
    ) {
      throw new Error('Unexpected inherited authority');
    }
    const method = String(url).split('/').pop();
    if (!String(url).startsWith('https://api.telegram.org/bot54321:synthetic_fixture/'))
      throw new Error();
    const body = JSON.parse(init.body);
    if (method === 'getMe') return ok({ id: 54321, is_bot: true });
    if (method === 'getWebhookInfo') return ok({ url: '' });
    if (method === 'sendMessage' && body.chat_id === owner) return ok({ message_id: 13, chat });
    if (method === 'getUpdates' && !body.offset) {
      return ok([
        {
          update_id: 12,
          message: {
            chat,
            message_id: 1,
            text: 'hello',
            from: { id: owner, is_bot: false },
            date: Math.floor(Date.now() / 1000),
          },
        },
      ]);
    }
    if (method === 'getUpdates') return new Promise(() => {});
    throw new Error('Unexpected request');
  },
});
