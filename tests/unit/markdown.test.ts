import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import katex from 'katex';
import { Markdown, parseBlocks } from '../../frontend/src/ui/Markdown';

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));
const blocks = (text: string) => parseBlocks(text.split('\n'));

describe('Markdown', () => {
  it('parses GFM tables, nested and task lists, quotes, headings and code', () => {
    const b = blocks(
      ['# Title', '', '| a | b |', '|:--|--:|', '| 1 | `x|y` |', '', '- one', '  - nested', '- [x] done', '- [ ] todo', '', '> quote', '> - in quote', '', '```ts', 'const a = 1;', '```'].join('\n'),
    );
    expect(b.map((x) => x.t)).toEqual(['heading', 'table', 'list', 'quote', 'code']);
    expect(b[1]).toMatchObject({ t: 'table', align: ['left', 'right'], head: ['a', 'b'], rows: [['1', '`x|y`']] });
    const list = b[2] as Extract<(typeof b)[number], { t: 'list' }>;
    expect(list.items[0].blocks.map((x) => x.t)).toEqual(['para', 'list']);
    expect(list.items.slice(1).map((i) => i.checked)).toEqual([true, false]);
    expect((b[3] as { blocks: { t: string }[] }).blocks.map((x) => x.t)).toEqual(['para', 'list']);
    const out = html('| a |\n|---|\n| 1 |\n\n```js\nconst x = "s"; // c\n```');
    expect(out).toContain('<table');
    expect(out).toContain('overflow-x-auto');
    expect(out).toContain('data-testid="copy-btn"');
    expect(out).toContain('text-sky-300 font-bold">const</span>');
  });

  it('keeps the shape of unfinished (streaming) code and math', () => {
    expect(blocks('Look:\n```py\nprint(1)')).toMatchObject([{ t: 'para' }, { t: 'code', lang: 'py', code: 'print(1)', open: true }]);
    expect(blocks('$$\nx^2')).toMatchObject([{ t: 'math', tex: 'x^2', open: true }]);
    expect(blocks('$$x^2$$')).toMatchObject([{ t: 'math', tex: 'x^2', open: false }]);
    // An unclosed bold marker stays text.
    expect(html('**half')).toContain('**half');
  });

  it('never renders HTML from the text and allows only safe links', () => {
    const out = html('<script>alert(1)</script> <img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](https://ok.example) ![i](https://x.example/p.png) [w](https://en.wikipedia.org/wiki/Foo_(bar))');
    expect(out).not.toMatch(/<script|<img|href="javascript/i);
    expect(out).toContain('&lt;script&gt;');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(out).toContain('href="https://en.wikipedia.org/wiki/Foo_(bar)"');
    expect(out).toContain('href="https://ok.example"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
    // KaTeX as configured refuses \href and raw HTML.
    const k = katex.renderToString('\\href{javascript:alert(1)}{x}', { trust: false, throwOnError: false });
    expect(k).not.toMatch(/<a\b|href=/);
  });
});
