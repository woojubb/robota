import { describe, expect, it, vi } from 'vitest';
import { GeminiProvider } from './provider';
import { resolveGeminiEffortOptions } from './model-effort';
import { GEMINI_TABLES } from './models';
import {
  DEFAULT_GEMINI_PROVIDER_API_KEY_REFERENCE,
  DEFAULT_GEMINI_PROVIDER_MODEL,
  createGeminiProviderDefinition,
} from './provider-definition';

vi.mock('@google/genai', () => {
  class GoogleGenAI {
    public constructor(_options: { apiKey: string }) {}
  }
  return {
    GoogleGenAI,
    Type: {
      STRING: 'STRING',
      NUMBER: 'NUMBER',
      INTEGER: 'INTEGER',
      BOOLEAN: 'BOOLEAN',
      ARRAY: 'ARRAY',
      OBJECT: 'OBJECT',
    },
  };
});

describe('createGeminiProviderDefinition', () => {
  it('exposes Gemini as the canonical provider type with Google compatibility alias', () => {
    const definition = createGeminiProviderDefinition();

    expect(definition.type).toBe('gemini');
    expect(definition.aliases).toEqual(['google']);
    expect(definition.displayName).toBe('Gemini');
    expect(definition.defaults).toEqual({
      model: DEFAULT_GEMINI_PROVIDER_MODEL,
      apiKey: DEFAULT_GEMINI_PROVIDER_API_KEY_REFERENCE,
    });
    expect(definition.setupHelpLinks).toEqual([
      {
        kind: 'api-key',
        label: 'Google AI Studio API keys',
        url: 'https://aistudio.google.com/apikey',
        sourceUrl: 'https://ai.google.dev/gemini-api/docs/api-key',
        lastVerifiedAt: '2026-05-08',
      },
    ]);
  });

  it('creates the Gemini API provider implementation from generic provider config', () => {
    const definition = createGeminiProviderDefinition();

    const provider = definition.createProvider({
      name: 'gemini',
      model: 'gemini-3-flash-preview',
      apiKey: 'gemini-key',
    });

    expect(provider).toBeInstanceOf(GeminiProvider);
  });

  it('lists the current Pro preview and resolves its documented medium effort', () => {
    const catalog = createGeminiProviderDefinition().modelCatalog;

    expect(catalog?.entries?.map((entry) => entry.id)).toEqual([
      DEFAULT_GEMINI_PROVIDER_MODEL,
      'gemini-3.1-pro-preview',
    ]);
    expect(
      resolveGeminiEffortOptions(
        { effort: 'medium' },
        'gemini-3.1-pro-preview',
        GEMINI_TABLES.effort,
      ),
    ).toMatchObject({
      effortResolution: { effective: 'medium', disposition: 'exact' },
    });
  });

  it('fails clearly when apiKey is missing', () => {
    const definition = createGeminiProviderDefinition();

    expect(() =>
      definition.createProvider({
        name: 'gemini',
        model: 'gemini-3-flash-preview',
      }),
    ).toThrow('Provider gemini requires apiKey');
  });
});
