import { svg } from './dom.js';

const paths = {
  overview: 'M3 3h7v10H3zM14 3h7v6h-7zM3 17h7v4H3zM14 13h7v8h-7z',
  usage: 'M4 20V9m5 11V4m5 16v-7m5 7V7',
  playground: 'M6 4a1 1 0 0 1 1.5-.86l13 8a1 1 0 0 1 0 1.72l-13 8A1 1 0 0 1 6 20Z',
  tools: 'M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10M9 4h4v4H9zM14 10h4v4h-4zM6 16h4v4H6z',
  connections:
    'M9 14a5 5 0 0 1 1-6l4-4a4.3 4.3 0 1 1 6 6l-2 2M15 10a5 5 0 0 1-1 6l-4 4a4.3 4.3 0 1 1-6-6l2-2',
  webhook: 'M6 14a4 4 0 1 0 3 4h8m-1-4a4 4 0 1 1-2 4M9 10a4 4 0 1 1 6 0M5 17l5-9m4 1 4 8',
  keys: 'M13 13a5.5 5.5 0 1 0-2-2l-8 8v3h4v-3h3v-3zM17 7h.01',
  settings:
    'M9 4l3-2 3 2 4 1 1 4 2 3-2 3-1 4-4 1-3 2-3-2-4-1-1-4-2-3 2-3 1-4zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  folder: 'M2.5 7a2 2 0 0 1 2-2H10l2 2h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  plus: 'M5 12h14M12 5v14',
  chevron: 'm9 6 6 6-6 6',
  account: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0',
} as const;

export function icon(name: keyof typeof paths): SVGElement {
  return svg(
    'svg',
    {
      class: 'glyph',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.75,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    },
    svg('path', { d: paths[name] }),
  );
}
