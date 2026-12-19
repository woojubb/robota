import { describe, expect, it } from 'vitest';

import { decodeEntities, extractHtml, extractPlain } from '../extract.js';

describe('extractHtml', () => {
  const page = `<!DOCTYPE html><html><head><title>Our &amp; Shop</title><style>p{color:red}</style>
<script>var a = "<p>not text</p>";</script></head><body>
<header><a href="/">Home</a></header><nav><ul><li>Menu item</li></ul></nav>
<main><h1>Welcome</h1><p>We bake   bread
every day &mdash; fresh.</p><ul><li>Rye</li><li>Spelt &#38; oats</li></ul>
<!-- hidden --><aside>Ads</aside><form><input name="q">Search box</form><svg><text>icon</text></svg>
<noscript>Enable scripts</noscript><p>Open &#x31;0 hours.</p></main><footer>Copyright</footer></body></html>`;

  it('keeps the title and the readable text on separate lines', () => {
    const { title, text } = extractHtml(page);
    expect(title).toBe('Our & Shop');
    expect(text.split('\n')).toEqual([
      'Home',
      'Welcome',
      'We bake bread every day \u2014 fresh.',
      '- Rye',
      '- Spelt & oats',
      'Ads',
      'Search box',
      'Open 10 hours.',
      'Copyright',
    ]);
  });

  it('drops script, style, navigation, form fields, svg and comments', () => {
    const { text } = extractHtml(page);
    for (const gone of ['not text', 'color', 'Menu item', 'icon', 'Enable', 'hidden'])
      expect(text).not.toContain(gone);
  });

  it('handles attribute values with ">" and an unterminated tag', () => {
    expect(extractHtml('<p title="a > b">Text</p><p').text).toBe('Text');
  });

  it('uses the first heading when there is no title', () => {
    expect(extractHtml('<h1>Heading</h1><p>Body</p>').title).toBe('Heading');
  });

  it('skips several scripts without confusing their ends', () => {
    expect(extractHtml('<SCRIPT>a</SCRIPT><p>One</p><script>b</script><p>Two</p>').text).toBe(
      'One\nTwo',
    );
  });
});

describe('extractPlain and entities', () => {
  it('reads a Markdown title and collapses blank lines', () => {
    const out = extractPlain('# Title here\r\n\r\nLine   one\n\n\nLine two', true);
    expect(out.title).toBe('Title here');
    expect(out.text).toBe('# Title here\nLine one\nLine two');
  });

  it('decodes named and numeric entities and leaves unknown ones', () => {
    expect(decodeEntities('&lt;b&gt; &amp;amp; &#x1F600; &unknown; &#0;')).toBe(
      '<b> &amp; \u{1F600} &unknown;  ',
    );
  });
});

describe('the title of a page with drawings', () => {
  it('is the document title alone', () => {
    const page =
      '<html><head><title>Opening hours</title></head><body><svg><title>Logo</title><path/></svg>' +
      '<h1>Hours</h1><p>Open from ten.</p><svg><title>Arrow</title></svg></body></html>';
    expect(extractHtml(page)).toEqual({ title: 'Opening hours', text: 'Hours\nOpen from ten.' });
  });
});

describe('texts the page shows apart stay apart', () => {
  const text = (html: string) => extractHtml(html).text;

  it('separates the cells of a table row and keeps each row on its own line', () => {
    const out = text(
      '<table><tr><td>1</td><td>40,000</td></tr><tr><td>2</td><td>55,000</td></tr></table>',
    );
    expect(out.split('\n')).toEqual(['1 | 40,000', '2 | 55,000']);
    expect(out).not.toContain('140,000');
  });

  it('carries the header row into each row so a number keeps its meaning', () => {
    const out = text(
      '<table><thead><tr><th>Course</th><th>Price</th></tr></thead><tbody><tr><td>1</td><td>40,000</td></tr></tbody></table>',
    );
    expect(out.split('\n')).toEqual(['Course | Price', 'Course: 1 | Price: 40,000']);
  });

  it('keeps a cell with several paragraphs on one line', () => {
    expect(text('<table><tr><td><p>One</p><p>Two</p></td><td>Three</td></tr></table>')).toBe(
      'One Two | Three',
    );
  });

  it('survives a table inside a table and a row that is never closed', () => {
    expect(
      text('<table><tr><td>A<table><tr><td>B</td></tr></table></td><td>C</td></table>'),
    ).toContain('C');
    expect(text('<table><tr><td>x<td>y<tr><td>z<td>w</table>').split('\n')).toEqual([
      'x | y',
      'z | w',
    ]);
  });

  it('puts a space between neighbouring elements but keeps one word whole', () => {
    expect(text('<div><span>1</span><span>40,000</span></div>')).toBe('1 40,000');
    expect(text('<p>Hel<b>lo</b> wor<em>ld</em></p>')).toBe('Hello world');
    expect(text('<p>See <a href="/x">the page</a>.</p>')).toBe('See the page.');
    expect(text('<p><a>Price</a><a>$5</a></p>')).toBe('Price $5');
  });
});
