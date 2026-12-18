import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../../frontend/src/store';
import type { BotEvent } from '../../shared/types';

// A live Grok Bot reply arrives through the poll a little after it was written. It must still get a speech
// bubble with its text, while an old transcript read on Resume, or ordinary simulated chatter, must not.

const message = (kind: string, ageMs: number): BotEvent => ({
  id: `bubble-test-${kind}-${ageMs}`,
  botId: 'mock-chief-01',
  timestamp: new Date(Date.now() - ageMs).toISOString(),
  type: 'message',
  source: kind === 'mausbot-live' ? 'real' : 'simulated',
  payload: { text: 'Reply text from the Bot', kind },
});

describe('reply bubbles', () => {
  beforeEach(() => {
    useStore.setState({ mode: 'live', bubbles: {}, events: [], conversations: [] });
  });

  it('bubbles a live reply read 90 seconds late, with its text', () => {
    useStore.getState().ingest([message('mausbot-live', 90_000)]);
    const bubble = useStore.getState().bubbles['mock-chief-01'];
    expect(bubble?.text).toBe('Reply text from the Bot');
    expect(bubble?.source).toBe('real');
  });

  it('does not bubble a live reply older than two minutes (a transcript read on Resume)', () => {
    useStore.getState().ingest([message('mausbot-live', 180_000)]);
    expect(useStore.getState().bubbles['mock-chief-01']).toBeUndefined();
  });

  it('keeps the shorter window for simulated chatter', () => {
    useStore.getState().ingest([message('chat', 90_000)]);
    expect(useStore.getState().bubbles['mock-chief-01']).toBeUndefined();
  });
});
