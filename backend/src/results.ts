import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ResultEntry, ResultRecord, ResultStatus } from '../../shared/results';

// Results: one record per OpenMausBot turn (the user's request and the bot's outcome), synced from the real
// conversation. data/results/<id>.json + index.json. Every write is atomic (tmp + rename). The stable key
// `mausbot:<botId>:<taskId>:<requestMessageId>` prevents duplicates; a deleted key is remembered, so a later
// sync never brings it back. ':memory:' keeps everything in RAM for tests.

export type { ResultEntry, ResultRecord, ResultStatus };

type Index = { keep: number; nextId: number; results: ResultEntry[]; deletedKeys: string[] };

export const LIMITS = { outputChars: 200_000, requestChars: 20_000 };

export const resultKey = (botId: string, taskId: string, requestId: string) =>
  `mausbot:${botId}:${taskId}:${requestId}`;

/** First meaningful line, without Markdown markers, as a short title. */
export function titleOf(text: string, fallback = 'OpenMausBot task') {
  const line =
    text
      .split('\n')
      .map((l) =>
        l
          .replace(/^\s*(#{1,6}\s+|[-*+>]\s+|\d+\.\s+)/, '')
          .replace(/[*_`~]/g, '')
          .trim(),
      )
      .find(Boolean) ?? '';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line || fallback;
}

export const looksLikeMarkdown = (t: string) =>
  /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```|\|)|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\//.test(t);

export type TurnInput = {
  botId: string;
  /** Set for a group-chat result: the OpenMausBot room the file was posted in. */
  roomId?: string;
  roomName?: string;
  botName: string;
  /** Office character for the bot, when mapped. */
  agent?: string;
  taskId: string;
  requestId: string;
  request: string;
  requestedAt: string;
  status: ResultStatus;
  replyId?: string;
  reply?: string;
  finishedAt?: string;
  error?: string;
  artifacts?: string[];
  /** Kinds of the artifacts (for the list's type column and image thumbnails). */
  artifactKinds?: Record<string, string>;
  /** OpenMausBot message ids that carried the files. */
  fileMessageIds?: string[];
};

const typeOf = (reply: string, kinds: string[]): ResultEntry['type'] =>
  kinds.includes('image') ? 'image' : kinds.length ? 'file' : looksLikeMarkdown(reply) ? 'markdown' : 'text';

export class ResultStore {
  private mem = new Map<string, Buffer>();
  private index: Index;

  constructor(
    private readonly dir: string,
    defaultKeep = 500,
  ) {
    let i: Partial<Index> | undefined;
    try {
      i = JSON.parse(this.read('index.json')!.toString('utf8')) as Partial<Index>;
    } catch {
      i = undefined;
    }
    // Only records with a sync key belong to this store; anything older is legacy (see scripts/cleanup-legacy.ts).
    const results = Array.isArray(i?.results) ? i.results.filter((r) => typeof r?.key === 'string') : [];
    this.index = {
      keep: i?.keep ?? defaultKeep,
      nextId: Math.max(i?.nextId ?? 1, ...results.map((r) => r.id + 1)),
      results,
      deletedKeys: Array.isArray(i?.deletedKeys) ? i.deletedKeys : [],
    };
  }

  // ---- tiny storage layer (disk or memory) ----
  private read(rel: string): Buffer | undefined {
    if (this.dir === ':memory:') return this.mem.get(rel);
    try {
      return readFileSync(join(this.dir, rel));
    } catch {
      return undefined;
    }
  }
  private write(rel: string, data: string) {
    if (this.dir === ':memory:') return void this.mem.set(rel, Buffer.from(data));
    const file = join(this.dir, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, data);
    renameSync(`${file}.tmp`, file);
  }
  private remove(rel: string) {
    if (this.dir === ':memory:') return void this.mem.delete(rel);
    rmSync(join(this.dir, rel), { force: true });
  }
  private saveIndex() {
    this.write('index.json', JSON.stringify(this.index));
  }

  // ---- queries ----
  /**
   * Results with file outputs only. Older records without files (text-only turns synced before Results
   * became file-only, or "running" placeholders) are hidden, not deleted: nothing on disk is touched.
   */
  list() {
    return { keep: this.index.keep, results: this.index.results.filter((r) => r.artifacts > 0).sort((a, b) => b.id - a.id) };
  }
  get(id: number): ResultRecord | undefined {
    if (!this.index.results.some((r) => r.id === id)) return undefined;
    const b = this.read(`${id}.json`);
    return b ? (JSON.parse(b.toString('utf8')) as ResultRecord) : undefined;
  }
  byKey(key: string) {
    return this.index.results.find((r) => r.key === key);
  }
  wasDeleted(key: string) {
    return this.index.deletedKeys.includes(key);
  }
  /** Result ids that reference an artifact (so deleting one result keeps files another still uses). */
  usersOf(artifactId: string) {
    return this.index.results
      .filter((r) => r.artifacts > 0 && this.get(r.id)?.artifactIds.includes(artifactId))
      .map((r) => r.id);
  }

  /**
   * Creates or updates the result for one turn. Returns undefined when the user deleted that turn's
   * result (never resurrected). A finished result is never moved back to running.
   */
  upsertTurn(t: TurnInput): { id: number; created: boolean; changed: boolean } | undefined {
    const key = resultKey(t.botId, t.taskId, t.requestId);
    if (this.wasDeleted(key)) return undefined;
    const entry = this.byKey(key);
    const prev = entry ? this.get(entry.id) : undefined;
    // File outputs only: a turn with no stored file (now or before) is not a result.
    if (!t.artifacts?.length && !prev?.artifactIds.length) return undefined;
    const status: ResultStatus =
      prev && prev.status !== 'running' && t.status === 'running' ? prev.status : t.status;
    const artifacts = [...new Set([...(prev?.artifactIds ?? []), ...(t.artifacts ?? [])])];
    const kinds = { ...(prev?.artifactKinds ?? {}), ...(t.artifactKinds ?? {}) };
    const reply = (t.reply ?? prev?.output ?? '').slice(0, LIMITS.outputChars);
    const id = entry?.id ?? this.index.nextId++;
    const rec: ResultRecord = {
      id,
      key,
      title: titleOf(t.request, prev?.title ?? 'OpenMausBot task'),
      request: t.request.slice(0, LIMITS.requestChars),
      output: reply,
      output_type: looksLikeMarkdown(reply) ? 'markdown' : 'text',
      status,
      ...(t.error || prev?.error ? { error: t.error ?? prev?.error } : {}),
      botId: t.botId,
      botName: t.botName,
      ...(t.roomId ? { roomId: t.roomId, ...(t.roomName ?? prev?.roomName ? { roomName: t.roomName ?? prev?.roomName } : {}) } : {}),
      ...(t.agent ?? prev?.agent ? { agent: t.agent ?? prev?.agent } : {}),
      taskId: t.taskId,
      requestId: t.requestId,
      ...(t.replyId ?? prev?.replyId ? { replyId: t.replyId ?? prev?.replyId } : {}),
      created_at: t.requestedAt,
      ...(t.finishedAt ?? prev?.finished_at ? { finished_at: t.finishedAt ?? prev?.finished_at } : {}),
      artifactIds: artifacts,
      artifactKinds: kinds,
      fileMessageIds: [...new Set([...(prev?.fileMessageIds ?? []), ...(t.fileMessageIds ?? [])])],
    };
    const same = prev && JSON.stringify(prev) === JSON.stringify(rec);
    if (same) return { id, created: false, changed: false };
    this.write(`${id}.json`, JSON.stringify(rec, null, 1));
    const kindList = artifacts.map((a) => kinds[a]).filter(Boolean);
    const next: ResultEntry = {
      id,
      key,
      title: rec.title,
      botId: rec.botId,
      botName: rec.botName,
      ...(rec.roomId ? { roomId: rec.roomId, ...(rec.roomName ? { roomName: rec.roomName } : {}) } : {}),
      ...(rec.agent ? { agent: rec.agent } : {}),
      taskId: rec.taskId,
      time: rec.finished_at ?? rec.created_at,
      status,
      type: typeOf(reply, kindList),
      artifacts: artifacts.length,
      ...(artifacts.find((a) => kinds[a] === 'image') ? { thumb: artifacts.find((a) => kinds[a] === 'image') } : {}),
      pinned: entry?.pinned ?? false,
      // A newly finished turn is news again; running/edited ones keep their read mark.
      read: entry ? entry.read && !(prev?.status === 'running' && status !== 'running') : false,
    };
    if (entry) Object.assign(entry, next);
    else this.index.results.push(next);
    this.prune();
    this.saveIndex();
    return { id, created: !entry, changed: true };
  }

  /** Keeps the newest `keep` unpinned results; pinned ones are never deleted automatically. */
  private prune() {
    const unpinned = this.index.results.filter((r) => !r.pinned).sort((a, b) => b.id - a.id);
    for (const r of unpinned.slice(this.index.keep)) this.drop(r.id);
  }

  private drop(id: number) {
    const r = this.index.results.find((x) => x.id === id);
    if (r) this.index.deletedKeys = [...this.index.deletedKeys.slice(-10000), r.key];
    this.index.results = this.index.results.filter((x) => x.id !== id);
    this.remove(`${id}.json`);
  }
  delete(id: number) {
    if (!this.index.results.some((r) => r.id === id)) return false;
    this.drop(id);
    this.saveIndex();
    return true;
  }
  patch(id: number, p: Partial<Pick<ResultEntry, 'pinned' | 'read'>>) {
    const r = this.index.results.find((x) => x.id === id);
    if (!r) return undefined;
    Object.assign(r, p);
    this.saveIndex();
    return r;
  }
  setKeep(keep: number) {
    this.index.keep = keep;
    this.prune();
    this.saveIndex();
    return this.index.keep;
  }

  // ---- export ----
  exportMarkdown(artifactName: (id: string) => string | undefined = () => undefined) {
    const parts = this.list().results.map((e) => {
      const r = this.get(e.id);
      if (!r) return '';
      const files = r.artifactIds.map((a) => artifactName(a)).filter(Boolean);
      return (
        `## #${r.id} ${r.title}\n\n` +
        `- Bot: ${r.botName}\n- Status: ${r.status}\n- Requested: ${r.created_at}\n` +
        (r.finished_at ? `- Finished: ${r.finished_at}\n` : '') +
        `- OpenMausBot: task ${r.taskId}, message ${r.requestId}\n` +
        (files.length ? `- Files: ${files.join(', ')}\n` : '') +
        `\n**Request**\n\n${r.request}\n\n**Result**\n\n${r.output || r.error || '(no text reply)'}\n`
      );
    });
    return `# Pixel Office results\n\nExported ${new Date().toISOString()}\n\n${parts.join('\n---\n\n')}`;
  }

  exportZip(artifact: (id: string) => { name: string; data: Buffer } | undefined) {
    const entries: { name: string; data: Buffer }[] = [
      {
        name: 'results.md',
        data: Buffer.from(this.exportMarkdown((a) => artifact(a)?.name)),
      },
      { name: 'index.json', data: Buffer.from(JSON.stringify(this.list(), null, 1)) },
    ];
    for (const e of this.list().results) {
      const r = this.get(e.id);
      if (!r) continue;
      entries.push({ name: `${r.id}.json`, data: Buffer.from(JSON.stringify(r, null, 1)) });
      for (const a of r.artifactIds) {
        const f = artifact(a);
        if (f) entries.push({ name: `files/${r.id}/${f.name}`, data: f.data });
      }
    }
    return zip(entries);
  }
}

// ---- minimal ZIP writer (stored, no compression): no dependency needed ----
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
export function zip(entries: { name: string; data: Buffer }[]) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(e.data.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, e.data);
    centrals.push(central, name);
    offset += 30 + name.length + e.data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
