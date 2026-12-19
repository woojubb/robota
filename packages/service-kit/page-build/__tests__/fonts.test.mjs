import { expect, it } from 'vitest';

import { facesFor } from '../index.mjs';

const face = (name, range) =>
  `@font-face {\n  src: url(./${name}.woff2) format('woff2'), url(./${name}.woff) format('woff');\n  unicode-range: ${range};\n}`;

it('a typeface comes in the slices the words need', () => {
  const sheet = [
    face('latin', 'U+0000-00FF'),
    face('dash', 'U+2014,U+2026'),
    face('rest', 'U+d723-d728'),
  ].join('\n\n');
  const faces = facesFor(sheet, 'wait\u2026');
  expect(faces).toContain('latin.woff2');
  expect(faces).toContain('dash.woff2');
  expect(faces).not.toMatch(/rest|\.woff\)/u);
});
