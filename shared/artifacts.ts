// Artifacts: files a bot produced (synced from OpenMausBot through the official CLI `export`) and files the
// user attached in chat. Shared by the backend store, the UI and the tests. Pure: no I/O here.

export type ArtifactKind =
  | 'image'
  | 'pdf'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'markdown'
  | 'text'
  | 'code'
  | 'data'
  | 'zip'
  | 'file';

/** Where an artifact came from: a bot's reply in OpenMausBot, or a file the user attached in the office. */
export type ArtifactOrigin = 'bot' | 'upload';

export type ArtifactMeta = {
  /** Stable id: hash of origin + OpenMausBot ids (+ name), or of the upload's content. */
  id: string;
  name: string;
  mime: string;
  kind: ArtifactKind;
  size: number;
  sha256: string;
  origin: ArtifactOrigin;
  /** OpenMausBot bot id (bot artifacts; uploads once they were sent to a bot). */
  botId?: string;
  /** OpenMausBot conversation (task) id. */
  taskId?: string;
  /** OpenMausBot message id that carried the file. */
  messageId?: string;
  /** OpenMausBot room, for a file posted in a group chat. */
  roomId?: string;
  createdAt: string;
  pinned?: boolean;
};

type TypeInfo = { mime: string; kind: ArtifactKind };

const T = (mime: string, kind: ArtifactKind): TypeInfo => ({ mime, kind });
const code = (lang = 'plain') => T(`text/plain; charset=utf-8; x-lang=${lang}`, 'code');

/**
 * The only file types the office stores or serves. Anything else is refused (uploads) or skipped (sync).
 * Active formats (HTML, JS) are stored as code and only ever served as text/plain or as a download.
 */
export const ARTIFACT_TYPES: Record<string, TypeInfo> = {
  png: T('image/png', 'image'),
  jpg: T('image/jpeg', 'image'),
  jpeg: T('image/jpeg', 'image'),
  gif: T('image/gif', 'image'),
  webp: T('image/webp', 'image'),
  svg: T('image/svg+xml', 'image'),
  pdf: T('application/pdf', 'pdf'),
  docx: T('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'),
  xlsx: T('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'),
  pptx: T('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'),
  md: T('text/markdown; charset=utf-8', 'markdown'),
  markdown: T('text/markdown; charset=utf-8', 'markdown'),
  txt: T('text/plain; charset=utf-8', 'text'),
  log: T('text/plain; charset=utf-8', 'text'),
  csv: T('text/csv; charset=utf-8', 'data'),
  tsv: T('text/tab-separated-values; charset=utf-8', 'data'),
  json: T('application/json; charset=utf-8', 'data'),
  yaml: T('text/plain; charset=utf-8', 'data'),
  yml: T('text/plain; charset=utf-8', 'data'),
  xml: T('text/plain; charset=utf-8', 'data'),
  zip: T('application/zip', 'zip'),
  py: code('python'),
  js: code('javascript'),
  mjs: code('javascript'),
  ts: code('typescript'),
  tsx: code('tsx'),
  jsx: code('jsx'),
  html: code('html'),
  css: code('css'),
  sql: code('sql'),
  sh: code('bash'),
  go: code('go'),
  rs: code('rust'),
  java: code('java'),
  c: code('c'),
  h: code('c'),
  cpp: code('cpp'),
  rb: code('ruby'),
  swift: code('swift'),
  kt: code('kotlin'),
};

export const extOf = (name: string) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
};

export const typeOf = (name: string): TypeInfo | undefined =>
  Object.hasOwn(ARTIFACT_TYPES, extOf(name)) ? ARTIFACT_TYPES[extOf(name)] : undefined;

/** Raster images a model can look at (SVG is shown, but never sent as an image). */
export const isRaster = (name: string) => /\.(png|jpe?g|gif|webp)$/i.test(name);

export const LANG_OF = (mime: string) => /x-lang=([a-z]+)/.exec(mime)?.[1];

/** A display/storage name: no directories, only safe characters, a known extension kept. */
export function safeArtifactName(raw: string): string {
  const base = (raw.split(/[\\/]/).pop() ?? '').normalize('NFKC');
  const ext = extOf(base);
  const stem = (ext ? base.slice(0, -(ext.length + 1)) : base)
    .replace(/[^\p{L}\p{N}._ -]/gu, '_')
    .replace(/^[.\s]+/, '')
    .trim()
    .slice(0, 80);
  return `${stem || 'file'}${ext ? `.${ext.replace(/[^a-z0-9]/g, '')}` : ''}`;
}

/** Limits shared by the upload route, the sync and the UI. */
export const ARTIFACT_LIMITS = {
  /** One file. */
  bytes: 25 * 1024 * 1024,
  /** Files per chat message. */
  perMessage: 5,
  /** Text shown in a preview. */
  previewChars: 64 * 1024,
};

export const fmtBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Attachment tags OpenMausBot reads in a message (its desktop app writes the same tags). */
export const ATTACHMENT_TAG = /<attached-(image|file|video)[\t ]+path="([^"\r\n]*)"(?:[\t ]+name="([^"\r\n]*)")?[\t ]*\/?>(?:<\/attached-(?:image|file|video)>)?/g;

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/[\r\n]/g, ' ');
export const unescapeAttr = (s: string) => s.replace(/&quot;/g, '"').replace(/&amp;/g, '&');

export function attachmentTag(kind: 'image' | 'file', path: string, name: string) {
  return `<attached-${kind} path="${escapeAttr(path)}" name="${escapeAttr(name)}" />`;
}

/** Removes attachment tags from a message; returns the plain text and what was attached. */
export function splitAttachments(text: string): {
  text: string;
  attached: { kind: string; path: string; name: string }[];
} {
  const attached: { kind: string; path: string; name: string }[] = [];
  const plain = text.replace(ATTACHMENT_TAG, (_m, kind: string, path: string, name?: string) => {
    const p = unescapeAttr(path);
    attached.push({ kind, path: p, name: unescapeAttr(name ?? '') || (p.split(/[\\/]/).pop() ?? 'file') });
    return '';
  });
  return { text: plain.replace(/\n{3,}/g, '\n\n').trim(), attached };
}

/** What a chat message carries, as the UI sees it (never a local path). */
export type MessageAttachment = { name: string; kind: ArtifactKind; artifactId?: string };
