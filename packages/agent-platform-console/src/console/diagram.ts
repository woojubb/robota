/** The life of a run, drawn at a size that stays readable on a phone. */
import { svg } from './dom.js';

const LABEL =
  'A run is queued, then running, then succeeded, failed or cancelled. A running run may stop as requires_action; your answer queues it again.';

const box = (x: number, y: number, width: number, name: string, kind = ''): SVGElement =>
  svg(
    'g',
    { class: `state ${kind}`.trim() },
    svg('rect', { x, y, width, height: 30, rx: 5 }),
    svg('text', { x: x + width / 2, y: y + 19.5, 'text-anchor': 'middle' }, name),
  );

const arrow = (path: string): SVGElement =>
  svg('path', { d: path, class: 'arrow', 'marker-end': 'url(#arrow)' });

const note = (x: number, y: number, text: string, anchor = 'start'): SVGElement =>
  svg('text', { x, y, class: 'note', 'text-anchor': anchor }, text);

export function runDiagram(): SVGElement {
  return svg(
    'svg',
    { viewBox: '0 0 348 182', class: 'diagram', role: 'img', 'aria-label': LABEL },
    svg(
      'defs',
      {},
      svg(
        'marker',
        {
          id: 'arrow',
          viewBox: '0 0 8 8',
          refX: 7,
          refY: 4,
          markerWidth: 7,
          markerHeight: 7,
          orient: 'auto-start-reverse',
        },
        svg('path', { d: 'M0 0 8 4 0 8z', class: 'head' }),
      ),
    ),
    arrow('M68 57H111'),
    arrow('M183 50C210 50 222 19 251 19'),
    arrow('M183 57H251'),
    arrow('M183 64C210 64 222 95 251 95'),
    arrow('M148 73V133'),
    arrow('M89 149C50 149 34 120 34 75'),
    box(1, 42, 66, 'queued'),
    box(112, 42, 70, 'running'),
    box(252, 4, 92, 'succeeded', 'good'),
    box(252, 42, 92, 'failed', 'bad'),
    box(252, 80, 92, 'cancelled'),
    box(90, 134, 126, 'requires_action', 'wait'),
    note(156, 107, 'it asks you'),
    note(2, 166, 'you answer'),
  );
}
