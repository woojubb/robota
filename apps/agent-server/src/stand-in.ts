/** What tests of the executor share: the hosted server's own settings, and a gateway that answers them. */
import { readFileSync } from 'node:fs';

import ts from 'typescript';

import { readConfig } from './config.js';

export const env = {
  ROBOTA_SERVER_OPERATOR_TOKENS: 'operator-token-0123456789',
  ROBOTA_SERVER_MODELS: 'vendor/model-1',
  ROBOTA_SERVER_PROVIDER: 'vercel-ai-gateway',
  ROBOTA_SERVER_PROVIDER_API_KEY: 'fixture-key',
};

/** The executor's settings as the Worker of an environment hands them over, with a stand-in key. */
export function hosted(environment: 'production' | 'staging' = 'production') {
  const file = new URL('../wrangler.jsonc', import.meta.url);
  const { config } = ts.parseConfigFileTextToJson(file.pathname, readFileSync(file, 'utf8'));
  const vars = environment === 'staging' ? config.env.staging.vars : config.vars;
  return readConfig({
    ...env,
    ROBOTA_SERVER_MODELS: vars.MODELS,
    ROBOTA_SERVER_PROVIDER: vars.PROVIDER,
    ROBOTA_SERVER_PROVIDER_BASE_URL: vars.PROVIDER_BASE_URL,
    ROBOTA_SERVER_PROVIDER_OPTIONS: vars.PROVIDER_OPTIONS && JSON.stringify(vars.PROVIDER_OPTIONS),
    ROBOTA_SERVER_WEB_SEARCH: vars.WEB_SEARCH,
    ROBOTA_SERVER_PROJECT_WEB: vars.PROJECT_WEB,
    ROBOTA_SERVER_EXECUTOR: vars.EXECUTOR_MODE,
  });
}

/** The gateway's answer to one call, streamed when asked to, stating what it debited: words, or a tool call. */
export function answer(init?: RequestInit, call?: { name: string; arguments: string }): Response {
  const asked = JSON.parse(String(init?.body)) as { model: string; stream?: boolean };
  const base = { id: 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAV', created: 1, model: asked.model };
  const usage = {
    prompt_tokens: 12,
    completion_tokens: 3,
    total_tokens: 15,
    cost: 0.0000371,
    is_byok: false,
  };
  if (!asked.stream) {
    const message = { role: 'assistant', content: 'ok' };
    const choices = [{ index: 0, finish_reason: 'stop', message }];
    return Response.json({ ...base, object: 'chat.completion', choices, usage });
  }
  const said = call
    ? { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: call }] }
    : { content: 'ok' };
  const finish_reason = call ? 'tool_calls' : 'stop';
  const chunks = [
    { choices: [{ index: 0, delta: { role: 'assistant', ...said }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason }] },
    { choices: [], usage },
  ].map((part) => JSON.stringify({ ...base, object: 'chat.completion.chunk', ...part }));
  return new Response([...chunks, '[DONE]'].map((data) => `data: ${data}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}
