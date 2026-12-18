import { describe, expect, it } from 'vitest';
import { matchCommands, mentionQuery, parseCommand, parseMentions, withoutMentions } from '../../shared/chatCommands';

const members = [
  { id: 'm1', name: 'Maple', department: 'Design' },
  { id: 'm2', name: 'Maple 2' },
  { id: 't1', name: 'Test', department: 'Design' },
];

describe('slash commands', () => {
  it('parses commands, leaves paths and plain text alone', () => {
    expect(parseCommand('/task @Maple Build a dashboard')).toMatchObject({ name: 'task', spec: { id: 'task' }, args: '@Maple Build a dashboard' });
    expect(parseCommand('/HELP')).toMatchObject({ name: 'help', spec: { id: 'help' }, args: '' });
    expect(parseCommand('/nope x')).toMatchObject({ name: 'nope', spec: undefined });
    expect(parseCommand('/usr/local/bin is a path')).toBeUndefined();
    expect(parseCommand('hello /task')).toBeUndefined();
    expect(matchCommands('st').map((c) => c.id)).toEqual(['status', 'stop']);
  });
});

describe('mentions (OpenMausBot room rules)', () => {
  it('longest name wins, by id; @all; departments; unknown and emails', () => {
    expect(parseMentions('@Maple 2 and @maple, please', members)).toMatchObject({ ids: ['m2', 'm1'], all: false, unknown: [] });
    expect(parseMentions('@Maple2 hi', members).ids).toEqual([]);
    expect(parseMentions('@all go', members)).toMatchObject({ all: true });
    expect(parseMentions('@Design review', members).ids).toEqual(['m1', 't1']);
    expect(parseMentions('mail a@Maple.com, ask @Ghost', members)).toMatchObject({ ids: [], unknown: ['Ghost'] });
    expect(parseMentions('@Twin', [{ id: 'a', name: 'Twin' }, { id: 'b', name: 'twin' }])).toMatchObject({ ids: [], ambiguous: ['Twin'] });
  });

  it('finds the @ word being typed, and strips mentions for a title', () => {
    expect(mentionQuery('/task @Ma', 9)).toEqual({ start: 6, query: 'Ma' });
    expect(mentionQuery('a@b', 3)).toBeUndefined();
    expect(withoutMentions('@Maple @Test Build a dashboard', members)).toBe('Build a dashboard');
  });
});
