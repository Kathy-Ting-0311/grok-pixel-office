/**
 * One-time cleanup of records from removed features: the xAI task queue and its chats, Simulation Mode and the
 * demo data, Grok Desktop/manual tracking, and old-format results. Everything is BACKED UP first to
 * data/backups/legacy-<time>/ (with a manifest), then removed from the active workspace. Synced OpenMausBot
 * results (records with a sync key), artifacts, layout, appearances, profiles and settings are kept.
 *
 *   npx tsx scripts/cleanup-legacy.ts --dry-run     # report only
 *   npx tsx scripts/cleanup-legacy.ts               # back up, then clean
 *   npx tsx scripts/cleanup-legacy.ts --data DIR    # another data folder (default ./data)
 *
 * Idempotent: a second run finds nothing and writes no backup.
 */
import { DatabaseSync } from 'node:sqlite';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const dataDir = resolve(args.includes('--data') ? args[args.indexOf('--data') + 1] : 'data');

/** Event rows from removed sources: simulation, the mock roster, xAI placed tasks and their chats. */
const LEGACY_EVENTS =
  "source = 'simulated' OR bot_id LIKE 'mock-%' OR id LIKE 'placed-%' OR id LIKE 'chat-mock%' OR id LIKE 'sim%'";
const LEGACY_KV = ['source:simulation', 'source:grokbot-roster'];
const LEGACY_PATHS = ['tasks.json', 'chats.json', 'demo', 'grok-desktop', 'mausbot/tasks.json'];

type Plan = {
  paths: string[];
  results: { id: string; title: string; why: string }[];
  events: number;
  kv: string[];
};

function plan(): Plan {
  const p: Plan = { paths: [], results: [], events: 0, kv: [] };
  for (const rel of LEGACY_PATHS) if (existsSync(join(dataDir, rel))) p.paths.push(rel);
  const idxFile = join(dataDir, 'results', 'index.json');
  if (existsSync(idxFile)) {
    const idx = JSON.parse(readFileSync(idxFile, 'utf8')) as { results?: { id: number; key?: string; title?: string; src?: string }[] };
    for (const r of idx.results ?? [])
      if (typeof r.key !== 'string')
        p.results.push({ id: String(r.id), title: r.title ?? '', why: r.src === 'grok-desktop' ? 'Grok Desktop' : 'xAI task / old format' });
    // Record files on disk that the index no longer lists are legacy too.
    for (const f of readdirSync(join(dataDir, 'results')))
      if (/^\d+\.json$/.test(f) && !(idx.results ?? []).some((r) => `${r.id}.json` === f)) {
        const rec = JSON.parse(readFileSync(join(dataDir, 'results', f), 'utf8')) as { key?: string; title?: string };
        if (typeof rec.key !== 'string') p.results.push({ id: f.slice(0, -5), title: rec.title ?? '', why: 'orphan record' });
      }
  }
  const dbFile = join(dataDir, 'office.db');
  if (existsSync(dbFile)) {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    p.events = (db.prepare(`SELECT COUNT(*) AS n FROM events WHERE ${LEGACY_EVENTS}`).get() as { n: number }).n;
    for (const k of LEGACY_KV) if (db.prepare('SELECT 1 FROM kv WHERE key = ?').get(k)) p.kv.push(k);
    db.close();
  }
  return p;
}

const p = plan();
const nothing = !p.paths.length && !p.results.length && !p.events && !p.kv.length;
console.log(
  `Legacy records in ${dataDir}:\n` +
    `  files/folders: ${p.paths.join(', ') || 'none'}\n` +
    `  results: ${p.results.length}${p.results.length ? ` (${p.results.map((r) => `#${r.id} ${r.why}`).join('; ')})` : ''}\n` +
    `  events: ${p.events}\n  settings keys: ${p.kv.join(', ') || 'none'}`,
);
if (nothing) {
  console.log('Nothing to clean.');
  process.exit(0);
}
if (dry) {
  console.log('Dry run: nothing was changed.');
  process.exit(0);
}

const backup = join(dataDir, 'backups', `legacy-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`);
mkdirSync(backup, { recursive: true });

// 1. Copy everything first. Nothing is removed unless every copy succeeded.
for (const rel of p.paths) cpSync(join(dataDir, rel), join(backup, rel), { recursive: true });
if (p.results.length) {
  mkdirSync(join(backup, 'results'), { recursive: true });
  cpSync(join(dataDir, 'results', 'index.json'), join(backup, 'results', 'index.json'));
  for (const r of p.results) {
    const rec = join(dataDir, 'results', `${r.id}.json`);
    if (existsSync(rec)) cpSync(rec, join(backup, 'results', `${r.id}.json`));
    const files = join(dataDir, 'results', 'files', r.id);
    if (existsSync(files)) cpSync(files, join(backup, 'results', 'files', r.id), { recursive: true });
  }
}
const dbFile = join(dataDir, 'office.db');
if (p.events || p.kv.length) {
  const db = new DatabaseSync(dbFile);
  const rows = db.prepare(`SELECT * FROM events WHERE ${LEGACY_EVENTS} ORDER BY ts_ms`).all();
  writeFileSync(join(backup, 'events.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  const kv = Object.fromEntries(
    p.kv.map((k) => [k, (db.prepare('SELECT value FROM kv WHERE key = ?').get(k) as { value: string }).value]),
  );
  writeFileSync(join(backup, 'kv.json'), JSON.stringify(kv, null, 1));
  // 2. Remove from the database in one transaction.
  db.exec('BEGIN');
  try {
    db.prepare(`DELETE FROM events WHERE ${LEGACY_EVENTS}`).run();
    for (const k of p.kv) db.prepare('DELETE FROM kv WHERE key = ?').run(k);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.close();
}
// 3. Remove the backed-up files and results from the active workspace.
for (const rel of p.paths) rmSync(join(dataDir, rel), { recursive: true, force: true });
if (p.results.length) {
  const idxFile = join(dataDir, 'results', 'index.json');
  const idx = JSON.parse(readFileSync(idxFile, 'utf8')) as { results?: { id: number; key?: string }[] };
  idx.results = (idx.results ?? []).filter((r) => typeof r.key === 'string');
  writeFileSync(`${idxFile}.tmp`, JSON.stringify(idx));
  renameSync(`${idxFile}.tmp`, idxFile);
  for (const r of p.results) {
    rmSync(join(dataDir, 'results', `${r.id}.json`), { force: true });
    rmSync(join(dataDir, 'results', 'files', r.id), { recursive: true, force: true });
  }
}
writeFileSync(
  join(backup, 'manifest.json'),
  JSON.stringify({ createdAt: new Date().toISOString(), dataDir, ...p }, null, 1),
);
console.log(`Backed up to ${backup} and removed from the active workspace.`);
