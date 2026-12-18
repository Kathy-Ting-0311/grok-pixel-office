import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

/**
 * The office's Markdown renderer, used by every chat (bot chat, group chat), Results and file previews.
 *
 * Safe by construction: model text only ever becomes React elements (React escapes all text), so it can
 * never inject HTML. The one exception is math, rendered by KaTeX with `trust: false` (no \href, \url,
 * \htmlClass… and no raw HTML: KaTeX escapes every character of its input) and injected as KaTeX's own markup.
 * Links are limited to http(s) and mailto; images are never loaded from a message (they become links).
 *
 * GFM: headings, paragraphs with line breaks, **bold**, *italic*, ~~strike~~, `code`, links and bare URLs,
 * nested ordered/unordered lists, task lists, blockquotes (with nested blocks), tables (aligned, scrollable),
 * fenced code with highlighting and a copy button, horizontal rules, and LaTeX ($…$, $$…$$, \(…\), \[…\]).
 *
 * Streaming: an unclosed code fence or math block renders as an (open) block of the same shape it will have
 * when closed, and unclosed inline markers stay plain text, so text that grows token by token does not jump.
 */

// ------------------------------------------------------------------ copy + code

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn !min-h-0 !px-1.5 !py-0.5 !text-[10px]"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        } catch {
          /* clipboard blocked: nothing to do */
        }
      }}
      aria-label={label}
      data-testid="copy-btn"
    >
      {done ? <Check size={11} /> : <Copy size={11} />} {done ? 'Copied' : label}
    </button>
  );
}

const KEYWORDS: Record<string, string> = {
  js: 'await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield async as interface type enum implements private public protected readonly keyof',
  py: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self',
  sh: 'if then else elif fi for while do done case esac function in return export local echo exit set unset source',
  go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false',
  rs: 'as async await break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while',
  c: 'auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while class public private protected namespace new delete template typename bool true false null nullptr this virtual override using string',
  sql: 'select from where insert into values update set delete create table drop alter join left right inner outer on group by order having limit offset as and or not null is in like distinct union all primary key foreign references index view',
  rb: 'begin end def class module if elsif else unless while until for in do return yield nil true false self require puts',
};
const LANG: Record<string, string> = {
  js: 'js', javascript: 'js', jsx: 'js', ts: 'js', typescript: 'js', tsx: 'js', mjs: 'js', json: 'js', java: 'c', kotlin: 'c', swift: 'c', php: 'js',
  py: 'py', python: 'py', sh: 'sh', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', go: 'go', golang: 'go', rs: 'rs', rust: 'rs',
  c: 'c', h: 'c', cpp: 'c', 'c++': 'c', cs: 'c', csharp: 'c', sql: 'sql', rb: 'rb', ruby: 'rb',
};
const hashComments = new Set(['py', 'sh', 'rb', 'yaml', 'yml', 'toml', 'r', 'perl']);
const kwCache = new Map<string, Set<string>>();

/** A small, dependency-free highlighter: comments, strings, numbers, keywords. Never builds HTML. */
export function highlight(code: string, lang = ''): ReactNode[] {
  const l = lang.toLowerCase();
  const fam = LANG[l] ?? '';
  if (['', 'text', 'txt', 'plain', 'markdown', 'md'].includes(l) && !fam) return [code];
  let kw = kwCache.get(fam);
  if (!kw) kwCache.set(fam, (kw = new Set((KEYWORDS[fam] ?? `${KEYWORDS.js} ${KEYWORDS.py}`).split(' '))));
  const hash = hashComments.has(l) || hashComments.has(fam);
  const markup = ['html', 'xml', 'svg', 'vue'].includes(l);
  const re = markup
    ? /(<!--[\s\S]*?(?:-->|$))|("[^"\n]*"?|'[^'\n]*'?)|(<\/?[\w:-]+|\/?>)/g
    : new RegExp(
        [
          hash ? '(#.*)' : l === 'sql' ? '(--.*)' : '(\\/\\/.*|\\/\\*[\\s\\S]*?(?:\\*\\/|$))',
          '("(?:\\\\.|[^"\\\\\\n])*"?|\'(?:\\\\.|[^\'\\\\\\n])*\'?|`(?:\\\\.|[^`\\\\])*`?)',
          '(\\b(?:0x[\\da-fA-F]+|\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b)',
          '([A-Za-z_$][\\w$]*)',
        ].join('|'),
        'g',
      );
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of code.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push(code.slice(last, i));
    const [t, comment, str, third, word] = m;
    const cls = comment
      ? 'text-stone-400 italic'
      : str
        ? 'text-amber-200'
        : markup && third
          ? 'text-sky-300'
          : third
            ? 'text-fuchsia-300'
            : word && kw.has(word)
              ? 'text-sky-300 font-bold'
              : undefined;
    out.push(cls ? <span key={k++} className={cls}>{t}</span> : t);
    last = i + t.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

export function CodeBlock({ code, lang, open = false }: { code: string; lang?: string; open?: boolean }) {
  const body = useMemo(() => highlight(code, lang), [code, lang]);
  return (
    <div className="my-1.5 overflow-hidden rounded-md border border-ink/20 bg-ink text-[11px] text-lime-100" data-testid="md-code">
      <div className="flex items-center justify-between bg-black/30 px-2 py-0.5 text-[10px] text-stone-300">
        <span className="font-pixel">{lang || 'code'}</span>
        {!open && <CopyButton text={code} />}
      </div>
      <pre className="scroll-thin overflow-x-auto p-2 leading-4">
        <code>{body}</code>
      </pre>
    </div>
  );
}

// ------------------------------------------------------------------ math (KaTeX, loaded on first use)

type Katex = typeof import('katex').default;
let katex: Katex | undefined;
let loading: Promise<void> | undefined;
const waiting = new Set<() => void>();
function loadKatex() {
  loading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(
    ([m]) => {
      katex = m.default;
      for (const w of waiting) w();
      waiting.clear();
    },
    () => undefined,
  );
  return loading;
}

function TeX({ tex, display }: { tex: string; display: boolean }) {
  const [, ready] = useState(!!katex);
  useEffect(() => {
    if (katex) return;
    const w = () => ready(true);
    waiting.add(w);
    void loadKatex();
    return () => void waiting.delete(w);
  }, []);
  const html = useMemo(() => {
    if (!katex) return undefined;
    try {
      return katex.renderToString(tex, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', maxSize: 20, maxExpand: 500, output: 'htmlAndMathml' });
    } catch {
      return undefined;
    }
    // `katex` turns defined once; `ready` re-renders this component then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tex, display, katex]);
  if (!html)
    return display ? (
      <pre className="my-1.5 overflow-x-auto rounded bg-paper px-2 py-1 text-center font-mono text-[11px]">{tex}</pre>
    ) : (
      <code className="font-mono text-[11px]">{tex}</code>
    );
  return display ? (
    <div className="scroll-thin my-1.5 overflow-x-auto overflow-y-hidden py-0.5" data-testid="md-math" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span data-testid="md-math" dangerouslySetInnerHTML={{ __html: html }} />
  );
}

// ------------------------------------------------------------------ inline

const safeHref = (url: string) => (/^(https?:\/\/|mailto:)/i.test(url) ? url : undefined);

function Link({ href, children }: { href: string; children: ReactNode }) {
  const ok = safeHref(href);
  if (!ok) return <>{children}</>;
  return (
    <a href={ok} target="_blank" rel="noopener noreferrer nofollow" className="break-words text-sky-700 underline decoration-sky-700/40 hover:decoration-sky-700">
      {children}
    </a>
  );
}

const INLINE = new RegExp(
  [
    '(\\\\[\\\\`*_{}\\[\\]()#+\\-.!|~$<>])', // 1 escape
    '(`+)([\\s\\S]*?[^`])\\2(?!`)', // 2,3 code span
    '\\$\\$([^$]+?)\\$\\$', // 4 display math inline
    '\\$(?!\\s)([^$\\n]+?)(?<!\\s)\\$(?!\\d)', // 5 inline math
    '\\\\\\(([\\s\\S]+?)\\\\\\)', // 6 \( \)
    '!\\[([^\\]]*)\\]\\(\\s*<?((?:[^()\\s<>]|\\([^()\\s]*\\))+)>?(?:\\s+"[^"]*")?\\s*\\)', // 7,8 image (URL may hold balanced parens)
    '\\[((?:[^\\[\\]]|\\[[^\\]]*\\])+)\\]\\(\\s*<?((?:[^()\\s<>]|\\([^()\\s]*\\))+)>?(?:\\s+"[^"]*")?\\s*\\)', // 9,10 link
    '<((?:https?:\\/\\/|mailto:)[^>\\s]+)>', // 11 autolink
    '((?:https?:\\/\\/)[^\\s<]+[^\\s<.,:;"\')\\]!?])', // 12 bare URL
    '(\\*\\*|__)(?=\\S)([\\s\\S]*?\\S)\\13', // 13,14 strong
    '(~~)(?=\\S)([\\s\\S]*?\\S)~~', // 15,16 strike
    '(\\*|_)(?=[^\\s*_])([\\s\\S]*?[^\\s\\\\])\\17(?![\\w*])', // 17,18 em
    '(\\n)', // 19 line break
  ].join('|'),
  'g',
);

function inline(text: string, depth = 0): ReactNode[] {
  if (depth > 6) return [text];
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0;
    // `_` inside a word (snake_case) is not emphasis.
    if (m[17] === '_' && i > 0 && /\w/.test(text[i - 1])) continue;
    if (i > last) out.push(text.slice(last, i));
    last = i + m[0].length;
    if (m[1]) out.push(m[1].slice(1));
    else if (m[2])
      out.push(
        <code key={k++} className="rounded bg-ink/[0.07] px-1 py-px font-mono text-[10.5px]">
          {m[3].replace(/^ (.+) $/, '$1')}
        </code>,
      );
    else if (m[4] !== undefined) out.push(<TeX key={k++} tex={m[4]} display={false} />);
    else if (m[5] !== undefined) out.push(<TeX key={k++} tex={m[5]} display={false} />);
    else if (m[6] !== undefined) out.push(<TeX key={k++} tex={m[6]} display={false} />);
    else if (m[8] !== undefined)
      out.push(
        <Link key={k++} href={m[8]}>
          🖼 {m[7] || 'image'}
        </Link>,
      );
    else if (m[10] !== undefined)
      out.push(
        <Link key={k++} href={m[10]}>
          {inline(m[9], depth + 1)}
        </Link>,
      );
    else if (m[11]) out.push(<Link key={k++} href={m[11]}>{m[11].replace(/^mailto:/i, '')}</Link>);
    else if (m[12]) out.push(<Link key={k++} href={m[12]}>{m[12]}</Link>);
    else if (m[13]) out.push(<strong key={k++}>{inline(m[14], depth + 1)}</strong>);
    else if (m[15]) out.push(<s key={k++}>{inline(m[16], depth + 1)}</s>);
    else if (m[17]) out.push(<em key={k++}>{inline(m[18], depth + 1)}</em>);
    else if (m[19]) out.push(<br key={k++} />);
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// ------------------------------------------------------------------ blocks

type Align = 'left' | 'center' | 'right' | undefined;
type ListItem = { task?: boolean; checked?: boolean; blocks: Block[] };
export type Block =
  | { t: 'code'; lang: string; code: string; open: boolean }
  | { t: 'math'; tex: string; open: boolean }
  | { t: 'heading'; level: number; text: string }
  | { t: 'hr' }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[]; tight: boolean }
  | { t: 'table'; align: Align[]; head: string[]; rows: string[][] }
  | { t: 'para'; text: string };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)(.*)$/;
const QUOTE = /^ {0,3}>\s?/;
const TABLE_DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const indentOf = (l: string) => (/^\s*/.exec(l)![0].replace(/\t/g, '    ').length);

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let code = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '`') {
      code = !code;
      cur += c;
    } else if (c === '|' && !code) {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

const startsBlock = (line: string, next?: string) =>
  FENCE.test(line) ||
  HEADING.test(line) ||
  HR.test(line) ||
  QUOTE.test(line) ||
  ITEM.test(line) ||
  /^\s*(\$\$|\\\[)/.test(line) ||
  (line.includes('|') && next !== undefined && TABLE_DELIM.test(next) && next.includes('-'));

export function parseBlocks(lines: string[], depth = 0): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1];
      const body: string[] = [];
      i++;
      let open = true;
      while (i < lines.length) {
        const l = lines[i++];
        if (new RegExp(`^ {0,3}${mark[0] === '`' ? '`' : '~'}{${mark.length},}\\s*$`).test(l)) {
          open = false;
          break;
        }
        body.push(l);
      }
      blocks.push({ t: 'code', lang: fence[2], code: body.join('\n'), open });
      continue;
    }
    const math = /^\s*(\$\$|\\\[)(.*)$/.exec(line);
    if (math) {
      const close = math[1] === '$$' ? '$$' : '\\]';
      const rest = math[2];
      const end = rest.indexOf(close);
      if (end >= 0) {
        blocks.push({ t: 'math', tex: rest.slice(0, end).trim(), open: false });
        i++;
        continue;
      }
      const body = [rest];
      i++;
      let open = true;
      while (i < lines.length) {
        const l = lines[i++];
        const e = l.indexOf(close);
        if (e >= 0) {
          body.push(l.slice(0, e));
          open = false;
          break;
        }
        body.push(l);
      }
      blocks.push({ t: 'math', tex: body.join('\n').trim(), open });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      blocks.push({ t: 'heading', level: h[1].length, text: h[2] ?? '' });
      i++;
      continue;
    }
    if (HR.test(line)) {
      blocks.push({ t: 'hr' });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const q: string[] = [];
      while (i < lines.length && (QUOTE.test(lines[i]) || (lines[i].trim() && q.length && !startsBlock(lines[i]) && q[q.length - 1].trim())))
        q.push(lines[i++].replace(QUOTE, ''));
      blocks.push({ t: 'quote', blocks: depth < 8 ? parseBlocks(q, depth + 1) : [{ t: 'para', text: q.join('\n') }] });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_DELIM.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = splitRow(line);
      const align: Align[] = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : undefined));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !FENCE.test(lines[i])) rows.push(splitRow(lines[i++]));
      blocks.push({ t: 'table', align, head, rows });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const base = indentOf(item[1]);
      const ordered = /\d/.test(item[2]);
      const start = ordered ? parseInt(item[2], 10) : 1;
      const items: ListItem[] = [];
      let tight = true;
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        if (!m || indentOf(m[1]) !== base || /\d/.test(m[2]) !== ordered) break;
        const contentIndent = base + m[2].length + Math.max(1, Math.min(4, m[3].length || 1));
        const body: string[] = [m[4]];
        i++;
        let blank = false;
        while (i < lines.length) {
          const l = lines[i];
          if (!l.trim()) {
            blank = true;
            body.push('');
            i++;
            continue;
          }
          const ind = indentOf(l);
          const sameLevel = ITEM.exec(l);
          if (ind >= contentIndent || (sameLevel && ind > base)) {
            body.push(l.replace(/\t/g, '    ').slice(Math.min(ind, contentIndent)));
            if (blank) tight = false;
            blank = false;
            i++;
            continue;
          }
          // Lazy continuation of the item's paragraph.
          if (!blank && !startsBlock(l, lines[i + 1]) && ind > base - 1 && body[body.length - 1].trim()) {
            body.push(l.trim());
            i++;
            continue;
          }
          break;
        }
        while (body.length && !body[body.length - 1].trim()) body.pop();
        const task = /^\[([ xX])\]\s+/.exec(body[0] ?? '');
        if (task) body[0] = body[0].slice(task[0].length);
        items.push({ ...(task ? { task: true, checked: task[1] !== ' ' } : {}), blocks: depth < 8 ? parseBlocks(body, depth + 1) : [{ t: 'para', text: body.join('\n') }] });
        // A blank line between items makes a loose list; a blank before something else ends it.
        if (blank && !(i < lines.length && ITEM.test(lines[i]) && indentOf(ITEM.exec(lines[i])![1]) === base)) break;
        if (blank) tight = false;
      }
      blocks.push({ t: 'list', ordered, start, items, tight });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !(para.length && startsBlock(lines[i], lines[i + 1]))) {
      // A table header needs its delimiter line next.
      if (!para.length && startsBlock(lines[i], lines[i + 1]) && !lines[i].includes('|')) break;
      para.push(lines[i++]);
    }
    if (!para.length) para.push(lines[i++]);
    blocks.push({ t: 'para', text: para.join('\n').trim() });
  }
  return blocks;
}

const HEAD_SIZE = ['text-[15px]', 'text-sm', 'text-[13px]', 'text-xs', 'text-xs', 'text-[11px]'];
const alignClass = (a: Align) => (a === 'center' ? 'text-center' : a === 'right' ? 'text-right' : 'text-left');

function renderBlocks(blocks: Block[], tight = false): ReactNode[] {
  return blocks.map((b, k) => {
    switch (b.t) {
      case 'code':
        return <CodeBlock key={k} code={b.code} lang={b.lang} open={b.open} />;
      case 'math':
        return b.open ? (
          <pre key={k} className="my-1.5 overflow-x-auto rounded bg-paper px-2 py-1 text-center font-mono text-[11px]">
            {b.tex}
          </pre>
        ) : (
          <TeX key={k} tex={b.tex} display />
        );
      case 'heading':
        return (
          <div key={k} className={`${HEAD_SIZE[b.level - 1]} mb-1 mt-2.5 font-extrabold leading-snug first:mt-0 ${b.level >= 5 ? 'text-stone-600' : ''}`} role="heading" aria-level={b.level}>
            {inline(b.text)}
          </div>
        );
      case 'hr':
        return <hr key={k} className="my-2 border-ink/20" />;
      case 'quote':
        return (
          <blockquote key={k} className="my-1.5 border-l-4 border-amber-300 bg-amber-50/50 py-0.5 pl-2 text-stone-700">
            {renderBlocks(b.blocks)}
          </blockquote>
        );
      case 'list': {
        const List = b.ordered ? 'ol' : 'ul';
        const isTask = b.items.some((it) => it.task);
        return (
          <List key={k} start={b.ordered && b.start !== 1 ? b.start : undefined} className={`my-1 space-y-0.5 ${isTask ? 'pl-1' : 'pl-5'} ${b.ordered ? 'list-decimal' : isTask ? 'list-none' : 'list-disc'} [&_ol]:my-0.5 [&_ul]:my-0.5`}>
            {b.items.map((it, j) => (
              <li key={j} className={it.task ? 'flex items-start gap-1.5' : ''}>
                {it.task && <input type="checkbox" checked={!!it.checked} readOnly disabled className="mt-1 shrink-0 accent-emerald-600" aria-label={it.checked ? 'Done' : 'Not done'} />}
                <div className="min-w-0">{renderBlocks(it.blocks, b.tight)}</div>
              </li>
            ))}
          </List>
        );
      }
      case 'table':
        return (
          <div key={k} className="scroll-thin my-1.5 max-w-full overflow-x-auto rounded border border-ink/20" data-testid="md-table">
            <table className="w-full border-collapse text-[11px]">
              <thead className="bg-paper">
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} className={`border-b border-ink/20 px-2 py-1 font-bold ${alignClass(b.align[j])} whitespace-nowrap`}>
                      {inline(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j} className="odd:bg-white even:bg-paper/40">
                    {b.head.map((_, c) => (
                      <td key={c} className={`border-t border-ink/10 px-2 py-1 align-top ${alignClass(b.align[c])}`}>
                        {inline(r[c] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default:
        return tight ? (
          <div key={k}>{inline(b.text)}</div>
        ) : (
          <p key={k} className="my-1.5 first:mt-0 last:mb-0">
            {inline(b.text)}
          </p>
        );
    }
  });
}

/** Renders Markdown. Re-parses only when the text changes (streamed text re-renders cheaply). */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseBlocks(text.replace(/\r\n?/g, '\n').split('\n')), [text]);
  return (
    <div className="md min-w-0 break-words text-xs leading-5 [overflow-wrap:anywhere]" data-testid="markdown">
      {renderBlocks(blocks)}
    </div>
  );
});
