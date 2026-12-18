import { describe, expect, it } from 'vitest';
import {
  applyEvent,
  classifySource,
  Deduper,
  emptyTaskState,
  reduceEvents,
  taskStats,
  activeTaskFor,
  filterTasks,
  botEventSchema,
} from '../../shared/events';
import { layoutBubbles } from '../../shared/bubbles';
import { applyGameEvent, emptyProgression } from '../../shared/progression';
import type { BotEvent } from '../../shared/types';

const ev = (
  id: string,
  type: BotEvent['type'],
  t: number,
  extra: Partial<BotEvent> = {},
): BotEvent => ({
  id,
  botId: 'b1',
  taskId: 't1',
  timestamp: new Date(t).toISOString(),
  type,
  source: 'real',
  payload: {},
  ...extra,
});

describe('task state transitions', () => {
  it('pending → active → completed with known progress', () => {
    let s = emptyTaskState();
    s = applyEvent(s, ev('1', 'task_created', 1000, { payload: { title: 'Write' } }));
    expect(s.tasks.t1.status).toBe('pending');
    s = applyEvent(s, ev('2', 'task_started', 2000));
    expect(s.tasks.t1).toMatchObject({ status: 'active', progress: null, title: 'Write' });
    s = applyEvent(s, ev('3', 'task_updated', 3000, { payload: { progress: 0.4 } }));
    expect(s.tasks.t1.progress).toBe(0.4);
    s = applyEvent(s, ev('4', 'task_completed', 4000));
    expect(s.tasks.t1).toMatchObject({ status: 'completed', progress: 1 });
  });
  it('keeps progress unknown (null) when the source never reports it', () => {
    const s = reduceEvents([
      ev('1', 'task_started', 1),
      ev('2', 'task_updated', 2),
      ev('3', 'task_completed', 3),
    ]);
    expect(s.tasks.t1.progress).toBeNull();
  });
  it('does not reopen a finished task and ignores updates for unknown tasks', () => {
    const s = reduceEvents([
      ev('1', 'task_started', 1),
      ev('2', 'task_failed', 2),
      ev('3', 'task_started', 3),
      ev('4', 'task_updated', 4, { taskId: 'zz' }),
    ]);
    expect(s.tasks.t1.status).toBe('failed');
    expect(s.tasks.zz).toBeUndefined();
  });
  it('picks the most recent active task for a bot', () => {
    const s = reduceEvents([
      ev('1', 'task_started', 1),
      ev('2', 'task_started', 5, { taskId: 't2' }),
    ]);
    expect(activeTaskFor(s, 'b1')?.id).toBe('t2');
  });
});

describe('statistics', () => {
  it('completion rate = completed / all observed tasks', () => {
    const s = reduceEvents([
      ev('1', 'task_completed', 1, { taskId: 'a' }),
      ev('2', 'task_failed', 1, { taskId: 'b' }),
      ev('3', 'task_started', 1, { taskId: 'c' }),
      ev('4', 'task_created', 1, { taskId: 'd' }),
    ]);
    const st = taskStats(Object.values(s.tasks));
    expect(st).toMatchObject({
      total: 4,
      completed: 1,
      failed: 1,
      active: 1,
      pending: 1,
      eligible: 4,
      completionRate: 25,
    });
    expect(taskStats([]).completionRate).toBeNull();
    expect(filterTasks(Object.values(s.tasks), { status: 'failed' }).map((t) => t.id)).toEqual([
      'b',
    ]);
  });
});

describe('deduplication & classification', () => {
  it('drops duplicates', () => {
    const d = new Deduper(3);
    expect(d.add('a')).toBe(true);
    expect(d.add('a')).toBe(false);
    d.add('b');
    d.add('c');
    d.add('d');
    expect(d.add('a')).toBe(true); // evicted after limit
  });
  it('never upgrades unlabelled data to real', () => {
    expect(classifySource(undefined, true)).toBe('unknown');
    expect(classifySource('real', false)).toBe('unknown');
    expect(classifySource('real', true)).toBe('real');
    expect(classifySource('simulated', true)).toBe('simulated');
    expect(classifySource('REAL!', true)).toBe('unknown');
  });
  it('validates event shape', () => {
    expect(botEventSchema.safeParse(ev('1', 'task_started', 1)).success).toBe(true);
    expect(
      botEventSchema.safeParse({ ...ev('1', 'task_started', 1), timestamp: 'nope' }).success,
    ).toBe(false);
  });
});

describe('speech bubble layout', () => {
  const vp = { width: 800, height: 600 };
  it('does not overlap visible bubbles', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({
      id: `b${i}`,
      x: 400 + i * 5,
      y: 300,
      width: 120,
      height: 30,
      priority: i,
    }));
    const out = layoutBubbles(items, { maxVisible: 10, viewport: vp });
    const vis = out.filter((o) => o.visible);
    for (const a of vis)
      for (const b of vis)
        if (a !== b) expect(Math.abs(a.y - b.y) >= 30 || Math.abs(a.x - b.x) >= 120).toBe(true);
    expect(out.find((o) => o.id === 'b5')!.lift).toBe(0); // highest priority keeps its anchor
  });
  it('respects maxVisible, viewport and distance', () => {
    const items = [
      { id: 'a', x: 100, y: 100, width: 50, height: 20, priority: 1 },
      { id: 'b', x: 300, y: 100, width: 50, height: 20, priority: 2 },
      { id: 'off', x: -500, y: 100, width: 50, height: 20, priority: 9 },
      { id: 'far', x: 500, y: 100, width: 50, height: 20, priority: 9, distance: 2 },
    ];
    const out = layoutBubbles(items, { maxVisible: 1, viewport: vp });
    expect(out.filter((o) => o.visible).map((o) => o.id)).toEqual(['b']);
  });
});

describe('game layer separation', () => {
  it('ignores unknown events for rewards', () => {
    const p = emptyProgression();
    expect(applyGameEvent(p, ev('1', 'task_completed', 1, { source: 'unknown' }))).toBe(p);
    expect(
      applyGameEvent(p, ev('1', 'task_completed', 1, { source: 'simulated' })).coins,
    ).toBeGreaterThan(p.coins);
  });
});
