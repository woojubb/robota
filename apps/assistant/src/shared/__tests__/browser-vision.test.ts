import { expect, it } from 'vitest';

import { asksForBrowserVision } from '../browser-vision';

it.each([
  'Find the latest official press release',
  'Search "screen" on https://example.org/',
  'Search "click here" on https://example.org/',
  'Search for \u201cpress the button\u201d',
  'Read https://example.org/click',
  'How do I take a screenshot?',
  'Check for screen repairs nearby',
  'Click the button, keep screenshots out of the model',
  'Please do not click anything',
  'Click the green link but use text only',
  'https://example.org/ \ubc84\ud2bc \ub204\ub974\uc9c0 \ub9c8',
  'https://example.org/ \ud654\uba74 \ub9d0\uace0 \ud14d\uc2a4\ud2b8\ub9cc \uc77d\uc5b4 \uc918',
  'https://example.org/ \ud654\uba74\uc744 \ubaa8\ub378\uc5d0 \ubcf4\ub0b4\uc9c0 \ub9d0\uace0 \ud14d\uc2a4\ud2b8\ub9cc',
  '\ud648\ud398\uc774\uc9c0\uc5d0\uc11c \u201c\ubc84\ud2bc \ub20c\ub7ec\uc918\u201d \uac80\uc0c9\ud574 \uc918',
  '\ud654\uba74 \ubcf4\ud638\uae30 \uac00\uaca9 \uc54c\ub824\uc918',
  '\ubc84\ud2bc \ub9cc\ub4dc\ub294 \ubc95 \uc54c\ub824 \uc918',
])('keeps text-only requests out of visual mode (%s)', (message) => {
  expect(asksForBrowserVision(message)).toBe(false);
});

it.each([
  'https://go.dev/ \ud654\uba74\uc744 \ubcf4\uace0 \ub178\ub780 \ubc84\ud2bc\uc744 \ud074\ub9ad\ud574\uc918',
  'https://example.org/ \uc624\ub978\ucabd \uba54\ub274 \uc880 \ub20c\ub7ec \ubd10',
  '\uba54\ub274\ub97c \ud3bc\uccd0\uc918',
  'https://example.org/ \uc2a4\ud06c\ub9b0\uc0f7 \ubcf4\uc5ec\uc918',
  'https://example.org/ \ud654\uba74\uc5d0\uc11c \uac00\uc7a5 \ud070 \uae00\uc528\ub97c \uc77d\uc5b4\uc918',
  'https://example.org/ \ud398\uc774\uc9c0 \ub808\uc774\uc544\uc6c3 \ud655\uc778\ud574\uc918',
  'Show me the page at https://example.org/',
  'Please click the blue button',
  'Press the green button to expand the menu',
  'Tap \u201cLearn more\u201d on https://example.org/',
  'Can you inspect the layout visually?',
  'Take a screenshot of this public page',
])('recognizes a direct visual request (%s)', (message) => {
  expect(asksForBrowserVision(message)).toBe(true);
});
