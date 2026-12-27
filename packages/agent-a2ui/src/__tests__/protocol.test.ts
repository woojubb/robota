import { expect, it } from 'vitest';

import {
  A2UI_BASIC_CATALOG,
  A2UI_MIME_TYPE,
  a2uiRendererMetadata,
  parseA2UI,
  readA2UIActions,
  readA2UIPart,
  toA2UIActionPart,
  toA2UIPart,
} from '../index.js';

const messages = [
  { version: '1.0', createSurface: { surfaceId: 'example', catalogId: A2UI_BASIC_CATALOG } },
  {
    version: '1.0',
    updateComponents: {
      surfaceId: 'example',
      components: [{ id: 'root', component: 'Text', text: 'Hello' }],
    },
  },
  { version: '1.0', updateDataModel: { surfaceId: 'example', path: '/name', value: 'Ada' } },
  { version: '1.0', deleteSurface: { surfaceId: 'example' } },
] as const;

it('round-trips the standard A2A data list and advertises the catalog per turn', () => {
  const part = toA2UIPart(parseA2UI(messages));
  expect(part).toEqual({ metadata: { mimeType: 'application/a2ui+json' }, data: messages });
  expect(readA2UIPart(part)).toEqual(messages);
  expect(
    readA2UIPart({ metadata: part.metadata, content: { $case: 'data', value: messages } }),
  ).toEqual(messages);
  expect(a2uiRendererMetadata()).toEqual({
    a2uiRendererCapabilities: { '1.0': { supportedCatalogIds: [A2UI_BASIC_CATALOG] } },
  });
  expect(readA2UIPart({ text: 'plain' })).toBeUndefined();
});

it('keeps renderer actions separate from incoming UI', () => {
  const event = {
    version: '1.0' as const,
    action: {
      name: 'select',
      sourceComponentId: 'ok',
      surfaceId: 'example',
      timestamp: '2026-01-15T12:00:00Z',
      context: { id: 42 },
    },
  };
  const part = toA2UIActionPart(event);
  expect(readA2UIActions(part)).toEqual([event]);
  expect(() => readA2UIPart(part)).toThrow();
  expect(() => readA2UIActions(toA2UIPart(parseA2UI(messages)))).toThrow();
});

it.each([
  null,
  [],
  messages[0],
  [{ version: '0.9', deleteSurface: { surfaceId: 'example' } }],
  [{ version: '1.0', createSurface: { surfaceId: 'a' }, deleteSurface: { surfaceId: 'a' } }],
])('refuses invalid typed payload %#', (data) => {
  expect(() => readA2UIPart({ data, metadata: { mimeType: A2UI_MIME_TYPE } })).toThrow();
});

it('requires a data value and reserves null for explicit deletion', () => {
  const payload = { surfaceId: 's', path: '/name' };
  const remove = { version: '1.0', updateDataModel: { ...payload, value: null } };
  expect(parseA2UI([remove])).toEqual([remove]);
  expect(() => parseA2UI([{ version: '1.0', updateDataModel: payload }])).toThrow();
  expect(() =>
    parseA2UI([{ version: '1.0', updateDataModel: { ...payload, value: undefined } }]),
  ).toThrow();
});
