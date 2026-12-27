// A private child process. Only this entry point loads the credential reader.
import './register.mjs';

const { serveTelegram } = await import('../src/channels/node/telegram-worker.ts');
serveTelegram();
