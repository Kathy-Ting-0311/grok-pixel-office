import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import {
  ARTIFACT_LIMITS,
  safeArtifactName,
  typeOf,
  type ArtifactMeta,
  type ArtifactOrigin,
} from '../../shared/artifacts';

/**
 * Workspace-scoped artifact storage: <root>/artifacts/<id>/<name> plus <root>/artifacts/index.json.
 * Only files whose type is allowlisted AND whose bytes match that type are stored. Every read goes through
 * `filePath`, which accepts only a well-formed id, resolves the real path and checks it is a regular file
 * inside the root (no symlinks, no traversal). Writes are atomic (tmp + rename).
 */

const ID = /^[a-f0-9]{24}$/;
export const isArtifactId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);

type Index = { artifacts: ArtifactMeta[]; deleted: string[] };

export class ArtifactError extends Error {}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** Magic bytes and text checks: a file must really be what its extension says. */
export function contentMatches(name: string, data: Buffer): boolean {
  const t = typeOf(name);
  if (!t || data.length === 0) return false;
  const head = (n: number) => data.subarray(0, n);
  const starts = (...b: number[]) => b.every((x, i) => data[i] === x);
  switch (t.kind) {
    case 'image': {
      const ext = name.toLowerCase().split('.').pop();
      if (ext === 'png') return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
      if (ext === 'jpg' || ext === 'jpeg') return starts(0xff, 0xd8, 0xff);
      if (ext === 'gif') return head(4).toString('latin1') === 'GIF8';
      if (ext === 'webp')
        return head(4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP';
      if (ext === 'svg') return isText(data) && /<svg[\s>]/i.test(data.subarray(0, 4096).toString('utf8'));
      return false;
    }
    case 'pdf':
      return head(5).toString('latin1') === '%PDF-';
    case 'docx':
    case 'xlsx':
    case 'pptx':
    case 'zip':
      return starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06);
    default:
      return isText(data);
  }
}

/** UTF-8 without NUL bytes. */
function isText(data: Buffer) {
  if (data.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

/** Strips anything active from an SVG. It is also only ever served with a sandbox CSP. */
export const cleanSvg = (svg: string) =>
  svg
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/((?:xlink:)?href\s*=\s*["']?)\s*(?:javascript|data):[^"'\s>]*/gi, '$1#');

export class ArtifactStore {
  readonly root: string;
  private index: Index = { artifacts: [], deleted: [] };

  constructor(root: string) {
    this.root = resolve(root);
    mkdirSync(join(this.root, 'artifacts'), { recursive: true });
    try {
      const i = JSON.parse(readFileSync(join(this.root, 'artifacts', 'index.json'), 'utf8')) as Partial<Index>;
      this.index = {
        artifacts: Array.isArray(i.artifacts) ? i.artifacts.filter((a) => isArtifactId(a?.id)) : [],
        deleted: Array.isArray(i.deleted) ? i.deleted.filter(isArtifactId) : [],
      };
    } catch {
      /* first start */
    }
  }

  private save() {
    const file = join(this.root, 'artifacts', 'index.json');
    writeFileSync(`${file}.tmp`, JSON.stringify(this.index));
    renameSync(`${file}.tmp`, file);
  }

  /** A fresh private temp folder inside the workspace (for CLI exports and outgoing message files). */
  tempDir(prefix: string) {
    const dir = join(this.root, 'tmp');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return mkdtempSync(join(dir, `${prefix}-`));
  }

  /** Stable id for a bot file: the same OpenMausBot message and file name always map to the same artifact. */
  static botId(botId: string, taskId: string, messageId: string, name: string) {
    return sha(`bot:${botId}:${taskId}:${messageId}:${name}`).slice(0, 24);
  }

  list(f: { botId?: string; taskId?: string; origin?: ArtifactOrigin } = {}) {
    return this.index.artifacts
      .filter(
        (a) =>
          (!f.botId || a.botId === f.botId) &&
          (!f.taskId || a.taskId === f.taskId) &&
          (!f.origin || a.origin === f.origin),
      )
      .map((a) => ({ ...a }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): ArtifactMeta | undefined {
    if (!isArtifactId(id)) return undefined;
    const a = this.index.artifacts.find((x) => x.id === id);
    return a && { ...a };
  }

  wasDeleted(id: string) {
    return this.index.deleted.includes(id);
  }

  /**
   * Stores one file. Refuses unknown types, mismatched content and oversize files. Returns the existing
   * artifact when the id is already stored (sync and repeated uploads never duplicate).
   */
  put(
    input: {
      name: string;
      data: Buffer;
      origin: ArtifactOrigin;
      botId?: string;
      taskId?: string;
      messageId?: string;
      roomId?: string;
      createdAt?: string;
    },
    id?: string,
  ): { artifact: ArtifactMeta; duplicate: boolean } {
    const name = safeArtifactName(input.name);
    const type = typeOf(name);
    if (!type) throw new ArtifactError(`${name}: this file type is not supported.`);
    if (input.data.length > ARTIFACT_LIMITS.bytes)
      throw new ArtifactError(`${name} is larger than ${ARTIFACT_LIMITS.bytes / 1024 / 1024} MB.`);
    if (!contentMatches(name, input.data))
      throw new ArtifactError(`${name}: the content does not match its file type.`);
    const data = type.kind === 'image' && name.toLowerCase().endsWith('.svg')
      ? Buffer.from(cleanSvg(input.data.toString('utf8')))
      : input.data;
    const digest = sha(data);
    const artifactId = id ?? sha(`upload:${digest}`).slice(0, 24);
    const existing = this.get(artifactId);
    if (existing) return { artifact: existing, duplicate: true };
    const dir = join(this.root, 'artifacts', artifactId);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, name);
    writeFileSync(`${file}.tmp`, data, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    const artifact: ArtifactMeta = {
      id: artifactId,
      name,
      mime: type.mime,
      kind: type.kind,
      size: data.length,
      sha256: digest,
      origin: input.origin,
      ...(input.botId ? { botId: input.botId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.messageId ? { messageId: input.messageId } : {}),
      ...(input.roomId ? { roomId: input.roomId } : {}),
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    this.index.artifacts.push(artifact);
    this.index.deleted = this.index.deleted.filter((d) => d !== artifactId);
    this.save();
    return { artifact: { ...artifact }, duplicate: false };
  }

  patch(id: string, p: { pinned?: boolean }) {
    const a = this.index.artifacts.find((x) => x.id === id);
    if (!a) return undefined;
    if (p.pinned !== undefined) a.pinned = p.pinned;
    this.save();
    return { ...a };
  }

  /** Deletes the file and remembers the id, so a later sync does not bring a bot file back. */
  delete(id: string) {
    if (!this.get(id)) return false;
    this.index.artifacts = this.index.artifacts.filter((a) => a.id !== id);
    this.index.deleted = [...this.index.deleted.slice(-5000), id];
    rmSync(join(this.root, 'artifacts', id), { recursive: true, force: true });
    this.save();
    return true;
  }

  /** The checked absolute path of a stored file, or undefined. Never follows a symlink. */
  filePath(id: string): string | undefined {
    const a = this.get(id);
    if (!a || a.name !== safeArtifactName(a.name)) return undefined;
    const base = join(this.root, 'artifacts');
    const p = resolve(base, id, a.name);
    if (!p.startsWith(resolve(base) + sep)) return undefined;
    try {
      const st = lstatSync(p);
      if (!st.isFile() || st.isSymbolicLink()) return undefined;
      const real = realpathSync(p);
      if (!real.startsWith(realpathSync(base) + sep)) return undefined;
      return real;
    } catch {
      return undefined;
    }
  }

  /** The artifact a stored file path belongs to (for attachment tags read back from OpenMausBot). */
  idForPath(path: string): string | undefined {
    let base: string;
    try {
      base = realpathSync(join(this.root, 'artifacts')) + sep;
    } catch {
      return undefined;
    }
    if (typeof path !== 'string' || !path.startsWith(base)) return undefined;
    const id = path.slice(base.length).split(sep)[0];
    return this.get(id) && this.filePath(id) === path ? id : undefined;
  }

  read(id: string): Buffer | undefined {
    const p = this.filePath(id);
    return p ? readFileSync(p) : undefined;
  }

  usage() {
    return {
      count: this.index.artifacts.length,
      bytes: this.index.artifacts.reduce((n, a) => n + a.size, 0),
      uploads: this.index.artifacts.filter((a) => a.origin === 'upload').length,
    };
  }

  /** Text for the preview pane, where the format allows it without running anything. */
  preview(id: string): { kind: 'text' | 'table' | 'entries' | 'none'; text?: string; entries?: { name: string; size: number }[]; truncated?: boolean } {
    const a = this.get(id);
    const data = a && this.read(id);
    if (!a || !data) return { kind: 'none' };
    const cap = (s: string) => ({
      text: s.slice(0, ARTIFACT_LIMITS.previewChars),
      truncated: s.length > ARTIFACT_LIMITS.previewChars,
    });
    try {
      switch (a.kind) {
        case 'markdown':
        case 'text':
        case 'code':
        case 'data':
          return { kind: 'text', ...cap(data.toString('utf8')) };
        case 'docx':
          return { kind: 'text', ...cap(docxText(readZip(data))) };
        case 'pptx':
          return { kind: 'text', ...cap(pptxText(readZip(data))) };
        case 'xlsx':
          return { kind: 'table', ...cap(xlsxText(readZip(data))) };
        case 'zip':
          return {
            kind: 'entries',
            entries: listZip(data).slice(0, 500),
          };
        default:
          return { kind: 'none' };
      }
    } catch {
      return { kind: 'none' };
    }
  }
}

// ---------------------------------------------------------------- minimal ZIP reader (previews only)

type ZipEntry = { name: string; method: number; compSize: number; size: number; offset: number };
const MAX_ENTRY = 4 * 1024 * 1024;

function centralDirectory(buf: Buffer): ZipEntry[] {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Error('not a zip');
  const count = Math.min(buf.readUInt16LE(end + 10), 5000);
  let p = buf.readUInt32LE(end + 16);
  const out: ZipEntry[] = [];
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    out.push({
      method: buf.readUInt16LE(p + 10),
      compSize: buf.readUInt32LE(p + 20),
      size: buf.readUInt32LE(p + 24),
      offset: buf.readUInt32LE(p + 42),
      name: buf.subarray(p + 46, p + 46 + nameLen).toString('utf8'),
    });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

export const listZip = (buf: Buffer) =>
  centralDirectory(buf)
    .filter((e) => !e.name.endsWith('/'))
    .map((e) => ({ name: e.name, size: e.size }));

/** Reads the small XML members of an Office file. Deflate output is capped (no zip bombs). */
function readZip(buf: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  for (const e of centralDirectory(buf)) {
    if (!/\.xml$/i.test(e.name) || e.size > MAX_ENTRY || e.compSize > MAX_ENTRY) continue;
    const h = e.offset;
    if (h + 30 > buf.length || buf.readUInt32LE(h) !== 0x04034b50) continue;
    const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28);
    const raw = buf.subarray(start, start + e.compSize);
    const data =
      e.method === 0 ? raw : e.method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_ENTRY }) : undefined;
    if (data) files.set(e.name, data.toString('utf8'));
  }
  return files;
}

const xmlText = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

function docxText(files: Map<string, string>) {
  const xml = files.get('word/document.xml') ?? '';
  return xml
    .split(/<\/w:p>/)
    .map((p) => [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => xmlText(m[1])).join(''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function pptxText(files: Map<string, string>) {
  const slides = [...files.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  return slides
    .map((k, i) => {
      const text = (files.get(k) ?? '')
        .split(/<\/a:p>/)
        .map((p) => [...p.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => xmlText(m[1])).join(''))
        .filter(Boolean)
        .join('\n');
      return `— Slide ${i + 1} —\n${text}`;
    })
    .join('\n\n');
}

function xlsxText(files: Map<string, string>) {
  const shared = [...(files.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    [...m[1].matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => xmlText(t[1])).join(''),
  );
  const sheet = files.get('xl/worksheets/sheet1.xml') ?? '';
  const rows = [...sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].slice(0, 500);
  return rows
    .map((r) =>
      [...r[1].matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)]
        .map((c) => {
          const attrs = c[1] ?? '';
          const body = c[2] ?? '';
          const v = /<v>([^<]*)<\/v>/.exec(body)?.[1];
          if (/t="s"/.test(attrs) && v !== undefined) return shared[Number(v)] ?? '';
          if (/t="inlineStr"/.test(attrs)) return xmlText(/<t[^>]*>([^<]*)<\/t>/.exec(body)?.[1] ?? '');
          return v !== undefined ? xmlText(v) : '';
        })
        .join('\t'),
    )
    .join('\n');
}
