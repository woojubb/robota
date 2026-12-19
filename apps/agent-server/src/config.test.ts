import { describe, expect, it } from 'vitest';

import { readConfig } from './config.js';

const base = {
  ROBOTA_SERVER_EXECUTOR: 'fixture',
  ROBOTA_SERVER_OPERATOR_TOKENS: 'operator-token-0123456789',
};

describe('server configuration', () => {
  it('defaults to a standalone server and splits token lists for rotation', () => {
    const config = readConfig({
      ...base,
      ROBOTA_SERVER_OPERATOR_TOKENS: 'a-token-0123456789, b-token-0123456789',
    });
    expect(config.role).toBe('standalone');
    expect(config.operatorTokens).toEqual(['a-token-0123456789', 'b-token-0123456789']);
    expect(config.models).toEqual(['fixture-echo']);
  });

  it('refuses a role without what it needs', () => {
    expect(() => readConfig({ ROBOTA_SERVER_EXECUTOR: 'fixture' })).toThrow(/OPERATOR_TOKENS/);
    expect(() => readConfig({ ROBOTA_SERVER_ROLE: 'data' })).toThrow(/DB_PATH/);
    expect(() => readConfig({ ...base, ROBOTA_SERVER_ROLE: 'executor' })).toThrow(/DATA_URL/);
    expect(() => readConfig({ ...base, ROBOTA_SERVER_ROLE: 'nonsense' })).toThrow(/ROLE/);
    expect(() =>
      readConfig({ ROBOTA_SERVER_OPERATOR_TOKENS: 'operator-token-0123456789' }),
    ).toThrow(/MODELS/);
  });

  it('refuses provider options that are not a JSON object, without repeating them', () => {
    for (const options of ['{"models":', '[]', 'null'])
      expect(() => readConfig({ ...base, ROBOTA_SERVER_PROVIDER_OPTIONS: options })).toThrow(
        /^ROBOTA_SERVER_PROVIDER_OPTIONS must be a JSON object$/,
      );
  });

  it('accepts a complete split deployment', () => {
    const shared = {
      ROBOTA_SERVER_DATA_URL: 'http://data.internal/',
      ROBOTA_SERVER_DATA_TOKEN: 'data-token-0123456789',
    };
    expect(
      readConfig({
        ROBOTA_SERVER_ROLE: 'data',
        ROBOTA_SERVER_DB_PATH: '/tmp/x.db',
        ROBOTA_SERVER_GATEWAY_TOKENS: 'g',
        ROBOTA_SERVER_EXECUTOR_TOKENS: 'e',
      }).role,
    ).toBe('data');
    expect(
      readConfig({
        ...base,
        ...shared,
        ROBOTA_SERVER_ROLE: 'executor',
        ROBOTA_SERVER_DISPATCH_TOKENS: 'd',
      }).role,
    ).toBe('executor');
    expect(
      readConfig({
        ...base,
        ...shared,
        ROBOTA_SERVER_ROLE: 'gateway',
        ROBOTA_SERVER_EXECUTOR_URL: 'http://exec.internal',
        ROBOTA_SERVER_DISPATCH_TOKENS: 'd',
      }).role,
    ).toBe('gateway');
  });

  it('takes a list of dispatch tokens for the gateway and requires at least one', () => {
    const gateway = {
      ...base,
      ROBOTA_SERVER_ROLE: 'gateway',
      ROBOTA_SERVER_DATA_URL: 'http://data.internal/',
      ROBOTA_SERVER_DATA_TOKEN: 'data-token-0123456789',
      ROBOTA_SERVER_EXECUTOR_URL: 'http://exec.internal',
    };
    expect(
      readConfig({ ...gateway, ROBOTA_SERVER_DISPATCH_TOKENS: 'new-token, old-token' })
        .dispatchTokens,
    ).toEqual(['new-token', 'old-token']);
    expect(() => readConfig(gateway)).toThrow(/ROBOTA_SERVER_DISPATCH_TOKENS/);
  });

  it('offers no web unless it is told who searches, and stops at a name it does not know', () => {
    expect(readConfig(base).webSearch).toBe('');
    const web = { ...base, ROBOTA_SERVER_WEB_SEARCH: 'vercel-ai-gateway' };
    expect(readConfig(web).webSearch).toBe('vercel-ai-gateway');
    expect(() => readConfig({ ...web, ROBOTA_SERVER_WEB_SEARCH: 'nonsense' })).toThrow(
      /ROBOTA_SERVER_WEB_SEARCH/,
    );
  });

  it("hands the provider's key to a search only of the same service", () => {
    const searching = {
      ROBOTA_SERVER_OPERATOR_TOKENS: 'operator-token-0123456789',
      ROBOTA_SERVER_MODELS: 'vendor/model-1',
      ROBOTA_SERVER_WEB_SEARCH: 'vercel-ai-gateway',
    };
    expect(() => readConfig(searching)).toThrow(/ROBOTA_SERVER_PROVIDER/);
    expect(
      readConfig({ ...searching, ROBOTA_SERVER_PROVIDER: 'vercel-ai-gateway' }).webSearch,
    ).toBe('vercel-ai-gateway');
  });
});
