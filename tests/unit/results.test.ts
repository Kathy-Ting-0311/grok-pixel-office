import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArtifactStore, contentMatches, cleanSvg } from '../../backend/src/artifacts';
import { ResultStore, resultKey, titleOf, zip } from '../../backend/src/results';
import { turnsOf } from '../../backend/src/mausbot/resultSync';
import { safeArtifactName, splitAttachments, attachmentTag } from '../../shared/artifacts';
import sample from '../fixtures/mausbot/export-sample.json';

const fx = (n: string) => join(import.meta.dirname, '../fixtures/mausbot', n);
const made: string[] = [];
const ws = () => {
  const d = mkdtempSync(join(tmpdir(), 'po-art-'));
  made.push(d);
  return d;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const png = readFileSync(fx('red-circle.png'));
const docx = readFileSync(fx('summary.docx'));

describe('artifact store', () => {
  it('stores only allowlisted types whose content matches, once', () => {
    const s = new ArtifactStore(ws());
    const a = s.put({ name: 'red-circle.png', data: png, origin: 'upload' });
    expect(a.duplicate).toBe(false);
    expect(a.artifact).toMatchObject({ kind: 'image', mime: 'image/png', size: png.length });
    expect(s.put({ name: 'again.png', data: png, origin: 'upload' }).duplicate).toBe(true);
    expect(() => s.put({ name: 'fake.png', data: Buffer.from('not a png'), origin: 'upload' })).toThrow(/does not match/);
    expect(() => s.put({ name: 'tool.exe', data: Buffer.from('MZ'), origin: 'upload' })).toThrow(/not supported/);
    expect(() => s.put({ name: 'bin.txt', data: Buffer.from([0, 1, 2]), origin: 'upload' })).toThrow(/does not match/);
    expect(contentMatches('a.pdf', Buffer.from('%PDF-1.7'))).toBe(true);
    expect(contentMatches('a.docx', docx)).toBe(true);
  });

  it('serves files only by id, never outside the workspace or through a symlink', () => {
    const root = ws();
    const s = new ArtifactStore(root);
    const { artifact } = s.put({ name: '../../etc/passwd.txt', data: Buffer.from('hello'), origin: 'upload' });
    expect(artifact.name).toBe('passwd.txt');
    expect(s.filePath(artifact.id)?.startsWith(join(root, 'artifacts'))).toBe(false); // realpath (macOS /private)
    expect(s.read(artifact.id)?.toString()).toBe('hello');
    for (const bad of ['../x', '..%2F..%2Fetc', 'ABCDEF', '', 'a'.repeat(24)]) expect(s.read(bad)).toBeUndefined();
    // Swap the stored file for a symlink: it is refused.
    const p = s.filePath(artifact.id)!;
    const outside = join(ws(), 'secret.txt');
    writeFileSync(outside, 'secret');
    rmSync(p);
    symlinkSync(outside, p);
    expect(s.read(artifact.id)).toBeUndefined();
  });

  it('remembers deleted ids and maps stored paths back to ids', () => {
    const s = new ArtifactStore(ws());
    const id = ArtifactStore.botId('bot', 'task', 'msg', 'red-circle.png');
    const { artifact } = s.put({ name: 'red-circle.png', data: png, origin: 'bot', botId: 'bot', taskId: 'task', messageId: 'msg' }, id);
    expect(artifact.id).toBe(id);
    expect(s.idForPath(s.filePath(id)!)).toBe(id);
    expect(s.idForPath('/etc/passwd')).toBeUndefined();
    expect(s.delete(id)).toBe(true);
    expect(s.wasDeleted(id)).toBe(true);
    // A new store reads the same index (persistence across restarts).
    const again = new ArtifactStore(s.root);
    expect(again.wasDeleted(id)).toBe(true);
    expect(again.get(id)).toBeUndefined();
  });

  it('previews Office files, ZIPs and text without running anything', () => {
    const s = new ArtifactStore(ws());
    const d = s.put({ name: 'summary.docx', data: docx, origin: 'bot' }).artifact;
    const p = s.preview(d.id);
    expect(p.kind).toBe('text');
    expect(p.text).toContain('Summary');
    expect(p.text).toContain('HELIOTROPE-42');
    const z = zip([
      { name: 'xl/sharedStrings.xml', data: Buffer.from('<sst><si><t>Name</t></si><si><t>Qty</t></si></sst>') },
      { name: 'xl/worksheets/sheet1.xml', data: Buffer.from('<sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c><v>3</v></c><c><v>4</v></c></row></sheetData>') },
    ]);
    const x = s.put({ name: 'book.xlsx', data: z, origin: 'bot' }).artifact;
    expect(s.preview(x.id)).toMatchObject({ kind: 'table', text: 'Name\tQty\n3\t4' });
    const zz = s.put({ name: 'bundle.zip', data: zip([{ name: 'a.txt', data: Buffer.from('a') }]), origin: 'bot' }).artifact;
    expect(s.preview(zz.id).entries).toEqual([{ name: 'a.txt', size: 1 }]);
    const md = s.put({ name: 'notes.md', data: Buffer.from('# Hi'), origin: 'bot' }).artifact;
    expect(s.preview(md.id)).toMatchObject({ kind: 'text', text: '# Hi' });
  });

  it('cleans active SVG content and names', () => {
    expect(cleanSvg('<svg onload="x()"><script>x()</script><a href="javascript:x()"/></svg>')).toBe('<svg><a href="#"/></svg>');
    expect(safeArtifactName('C:\\a\\b\\..\\évil name?.PNG')).toBe('évil name_.png');
  });
});

describe('attachment tags', () => {
  it('round-trips the tags OpenMausBot reads and hides paths from display', () => {
    const tag = attachmentTag('image', '/w/artifacts/abc/a "b".png', 'a "b".png');
    const { text, attached } = splitAttachments(`Look at this\n\n${tag}`);
    expect(text).toBe('Look at this');
    expect(attached).toEqual([{ kind: 'image', path: '/w/artifacts/abc/a "b".png', name: 'a "b".png' }]);
  });
});

describe('result store', () => {
  const turn = (over = {}) => ({
    botId: 'bot-1',
    botName: 'Maple',
    taskId: 'task-1',
    requestId: 'req-1',
    request: 'Draw a red circle',
    requestedAt: '2026-12-05T10:00:00.000Z',
    status: 'running' as const,
    ...over,
  });

  const files = (id = 'a1', kind = 'image') => ({ artifacts: [id], artifactKinds: { [id]: kind }, fileMessageIds: [`msg-${id}`] });

  it('records only turns with file outputs, one per turn, and never moves a finished one back', () => {
    const r = new ResultStore(':memory:');
    // Text-only conversation (and a "running" placeholder) is not a result.
    expect(r.upsertTurn(turn())).toBeUndefined();
    expect(r.upsertTurn(turn({ status: 'done', reply: 'Just text.' }))).toBeUndefined();
    expect(r.list().results).toHaveLength(0);
    const done = r.upsertTurn(turn({ status: 'done', reply: 'Here it is.', replyId: 'rep-1', ...files() }))!;
    expect(done.created).toBe(true);
    expect(r.list().results).toHaveLength(1);
    expect(r.list().results[0]).toMatchObject({ key: resultKey('bot-1', 'task-1', 'req-1'), status: 'done', type: 'image', artifacts: 1, thumb: 'a1', read: false });
    // Registered with its bot, task (conversation), request and the message that carried the file.
    expect(r.get(done.id)).toMatchObject({ botId: 'bot-1', taskId: 'task-1', requestId: 'req-1', replyId: 'rep-1', fileMessageIds: ['msg-a1'] });
    // A late "running" read never moves a finished turn back.
    r.upsertTurn(turn());
    expect(r.get(done.id)!.status).toBe('done');
    // The same sync again changes nothing (no duplicate).
    expect(r.upsertTurn(turn({ status: 'done', reply: 'Here it is.', replyId: 'rep-1', ...files() }))!.changed).toBe(false);
  });

  it('hides older text-only records without deleting them', () => {
    const dir = ws();
    writeFileSync(join(dir, 'index.json'), JSON.stringify({ keep: 500, nextId: 3, deletedKeys: [], results: [
      { id: 1, key: 'mausbot:b:t:r1', title: 'chat', botId: 'b', botName: 'B', taskId: 't', time: '2026-12-01T00:00:00Z', status: 'done', type: 'text', artifacts: 0, pinned: false, read: false },
      { id: 2, key: 'mausbot:b:t:r2', title: 'chart', botId: 'b', botName: 'B', taskId: 't', time: '2026-12-01T00:00:00Z', status: 'done', type: 'image', artifacts: 1, pinned: false, read: false },
    ] }));
    writeFileSync(join(dir, '1.json'), '{}');
    const r = new ResultStore(dir);
    expect(r.list().results.map((x) => x.id)).toEqual([2]);
    expect(readFileSync(join(dir, '1.json'), 'utf8')).toBe('{}');
  });

  it('never resurrects a deleted result and keeps pinned ones', () => {
    const r = new ResultStore(':memory:', 10);
    const { id } = r.upsertTurn(turn({ status: 'done', ...files() }))!;
    expect(r.delete(id)).toBe(true);
    expect(r.upsertTurn(turn({ status: 'done', ...files() }))).toBeUndefined();
    const keep = r.upsertTurn(turn({ requestId: 'keep', status: 'done', ...files('k') }))!;
    r.patch(keep.id, { pinned: true });
    for (let i = 0; i < 15; i++) r.upsertTurn(turn({ requestId: `r${i}`, status: 'done', ...files(`f${i}`) }));
    expect(r.list().results.length).toBe(11);
    expect(r.get(keep.id)).toBeDefined();
  });

  it('titles from the first meaningful line', () => {
    expect(titleOf('## Plan\n- step')).toBe('Plan');
    expect(titleOf('')).toBe('OpenMausBot task');
  });

  it('persists across restarts', () => {
    const dir = ws();
    const a = new ResultStore(dir);
    const { id } = a.upsertTurn(turn({ status: 'done', reply: 'ok', ...files() }))!;
    const b = new ResultStore(dir);
    expect(b.get(id)?.output).toBe('ok');
    expect(b.upsertTurn(turn({ requestId: 'req-2', ...files('a2') }))!.id).toBe(id + 1);
  });

  it('ignores old-format (legacy) records', () => {
    const dir = ws();
    writeFileSync(join(dir, 'index.json'), JSON.stringify({ keep: 500, results: [{ id: 5, title: 'xAI', src: undefined }] }));
    expect(new ResultStore(dir).list().results).toEqual([]);
  });
});

describe('turns from a real OpenMausBot export', () => {
  it('derives request, reply, status and files per turn', () => {
    const turns = turnsOf(sample.transcript.messages as never);
    expect(turns).toHaveLength(1);
    const t = turns[0];
    expect(t.status).toBe('done');
    expect(t.request).toMatch(/^Read the attached brief/);
    expect(t.request).not.toContain('<attached-');
    expect(t.reply).toContain('summary.docx');
    expect(t.messageIds.has(sample.files[0].messageId)).toBe(true);
    expect(t.names.get(sample.files[0].link)).toBe('summary.docx');
  });

  it('never takes the owner\'s own upload as a bot file', () => {
    const [t] = turnsOf([
      { id: 'u1', at: 1, role: 'user', kind: 'text', text: 'What is this?\n\n<attached-image path="/w/a.png" name="a.png" />', attachments: [{ kind: 'image', path: '/omb/x.png', name: 'x.png' }] },
      // Captured from openmausbot 0.1.195: the image the engine read comes back on the reply with fromTool.
      { id: 'b1', at: 2, role: 'bot', kind: 'text', text: 'A red circle.', requestMessageId: 'u1', attachments: [{ kind: 'image', path: '/omb/read.png', mime: 'image/png', fromTool: true }] },
      { id: 'd1', at: 3, role: 'bot', kind: 'digest', requestMessageId: 'u1' },
    ]);
    expect(t.status).toBe('done');
    expect(t.messageIds.has('u1')).toBe(false);
    expect(t.messageIds.has('b1')).toBe(true);
    expect(t.readOnly.has('/omb/read.png')).toBe(true);
    expect(t.names.has('/omb/read.png')).toBe(false);
  });

  it('marks failed turns and superseded ones', () => {
    const turns = turnsOf([
      { id: 'u1', at: 1, role: 'user', kind: 'text', text: 'first' },
      { id: 'u2', at: 2, role: 'user', kind: 'text', text: 'second' },
      { id: 'd2', at: 3, role: 'bot', kind: 'digest', requestMessageId: 'u2', digest: { error: 'quota reached' } },
    ]);
    expect(turns.map((t) => t.status)).toEqual(['cancelled', 'failed']);
    expect(turns[1].error).toBe('quota reached');
  });
});
