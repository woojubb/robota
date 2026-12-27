// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { A2UI_BASIC_CATALOG } from '../index.js';
import { A2UISurfaces, createA2UIRenderer } from '../react.js';

beforeEach(() => {
  // jsdom does not implement constructable stylesheet updates.
  vi.stubGlobal(
    'CSSStyleSheet',
    class extends CSSStyleSheet {
      override replaceSync(): void {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const create = { version: '1.0', createSurface: { surfaceId: 's', catalogId: A2UI_BASIC_CATALOG } };
const components = {
  version: '1.0',
  updateComponents: {
    surfaceId: 's',
    components: [
      {
        id: 'root',
        component: 'Button',
        child: 'title',
        action: { event: { name: 'select', context: { item: 'book' } } },
      },
      { id: 'title', component: 'Text', text: { '@path': '/name' } },
    ],
  },
};
const change = (value: string) => ({
  version: '1.0',
  updateDataModel: { surfaceId: 's', path: '/name', value },
});

it('mounts, updates and deletes an interactive surface without sending data on arrival', async () => {
  const onAction = vi.fn();
  const renderer = createA2UIRenderer({ onAction, allowedActions: ['select'] });
  const view = render(<A2UISurfaces renderer={renderer} />);
  await act(async () => renderer.apply([create, change('First'), components]));
  const element = view.getByRole('button');
  expect(element.textContent).toContain('First');
  expect(onAction).not.toHaveBeenCalled();
  await act(async () => renderer.apply([change('Next')]));
  expect(element.textContent).toContain('Next');
  await act(async () => {
    element.click();
  });
  expect(onAction).toHaveBeenCalledWith(
    expect.objectContaining({
      version: '1.0',
      action: expect.objectContaining({
        name: 'select',
        sourceComponentId: 'root',
        surfaceId: 's',
        context: { item: 'book' },
      }),
    }),
  );
  await act(async () => renderer.apply([{ version: '1.0', deleteSurface: { surfaceId: 's' } }]));
  expect(view.container.childElementCount).toBe(0);
  renderer.dispose();
  expect(() => renderer.apply([create])).toThrow(/closed/u);
});

it.each([
  { createSurface: { surfaceId: 's', catalogId: 'https://elsewhere.example/catalog.json' } },
  { createSurface: { surfaceId: 's', sendDataModel: true } },
  {
    updateComponents: {
      surfaceId: 's',
      components: [{ id: 'root', component: 'Image', url: 'https://example.com' }],
    },
  },
  {
    updateComponents: {
      surfaceId: 's',
      components: [{ id: 'root', component: 'Text', text: { '@call': 'openUrl' } }],
    },
  },
  { updateDataModel: { surfaceId: 's', path: '/__proto__/unsafe', value: true } },
])('rejects unsafe input %#', (payload) => {
  const renderer = createA2UIRenderer({ allowedActions: [], onAction: vi.fn() });
  expect(() => renderer.apply([{ version: '1.0', ...payload }])).toThrow();
  expect(renderer.snapshot()).toHaveLength(0);
  renderer.dispose();
});

it('delivers no action without a matching local grant', async () => {
  const onAction = vi.fn();
  const renderer = createA2UIRenderer({ allowedActions: ['other'], onAction });
  const view = render(<A2UISurfaces renderer={renderer} />);
  await act(async () => renderer.apply([create, change('Choose'), components]));
  await act(async () => {
    view.getByRole('button').click();
  });
  expect(onAction).not.toHaveBeenCalled();
  await act(async () => renderer.dispose());
  expect(view.container.childElementCount).toBe(0);
});

it.each([
  { id: 'root', component: 'Image', url: 'https://example.com' },
  { id: 'root', component: 'Text', text: 'Hidden', '@catalogId': 'unknown' },
])('checks inline component permissions before creating a surface %#', (component) => {
  const renderer = createA2UIRenderer({ allowedActions: [], onAction: vi.fn() });
  expect(() =>
    renderer.apply([
      { version: '1.0', createSurface: { ...create.createSurface, components: [component] } },
    ]),
  ).toThrow(/indices 0/u);
  expect(renderer.snapshot()).toHaveLength(0);
  renderer.dispose();
});

it('keeps valid messages on both sides of malformed and disallowed A2A updates', async () => {
  const renderer = createA2UIRenderer({ allowedActions: [], onAction: vi.fn() });
  const view = render(<A2UISurfaces renderer={renderer} />);
  const data = [
    {
      version: '1.0',
      createSurface: {
        ...create.createSurface,
        components: [{ id: 'root', component: 'Text', text: { '@path': '/name' } }],
      },
    },
    { version: '0.9' },
    {
      version: '1.0',
      updateComponents: {
        surfaceId: 's',
        components: [{ id: 'root', component: 'Image', url: 'https://example.com' }],
      },
    },
    change('After'),
  ];
  await act(async () => {
    expect(() =>
      renderer.applyPart({ data, metadata: { mimeType: 'application/a2ui+json' } }),
    ).toThrow(/1, 2/u);
  });
  expect(view.getByText('After')).toBeTruthy();
  expect(renderer.applyPart({ text: 'ordinary' })).toBe(false);
  await act(async () => renderer.dispose());
});

it('preserves existing data on a missing value and accepts the next valid change', async () => {
  const renderer = createA2UIRenderer({ onAction: vi.fn(), allowedActions: [] });
  const view = render(<A2UISurfaces renderer={renderer} />);
  await act(async () => renderer.apply([create, change('Before'), components]));
  await act(async () => {
    expect(() =>
      renderer.apply([{ version: '1.0', updateDataModel: { surfaceId: 's', path: '/name' } }]),
    ).toThrow();
  });
  expect(view.getByText('Before')).toBeTruthy();
  await act(async () => renderer.apply([change('After')]));
  expect(view.getByText('After')).toBeTruthy();
  await act(async () => renderer.dispose());
});

it.each(['parent first', 'child first'])(
  'assembles a streamed component tree with %s',
  async (order) => {
    const renderer = createA2UIRenderer({ onAction: vi.fn(), allowedActions: [] });
    const view = render(<A2UISurfaces renderer={renderer} />);
    const nodes = [
      { id: 'root', component: 'Column', children: ['message'] },
      { id: 'message', component: 'Text', text: 'Assembled' },
    ];
    await act(async () => renderer.apply([create]));
    if (order === 'child first') nodes.reverse();
    for (const node of nodes) {
      await act(async () =>
        renderer.apply([
          { version: '1.0', updateComponents: { surfaceId: 's', components: [node] } },
        ]),
      );
    }
    expect(view.getByText('Assembled')).toBeTruthy();
    await act(async () => renderer.dispose());
  },
);
