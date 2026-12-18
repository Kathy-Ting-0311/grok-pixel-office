import { describe, expect, it } from 'vitest';
import { classifySend } from '../../shared/liveControl';

// What the UI may do after POST /api/live-control/send. A refusal is safe to hand to the app; an
// unknown delivery must never be retried or prefilled (that could send the same prompt twice).
describe('classifySend', () => {
  it('accepted and queued receipts confirm delivery', () => {
    expect(classifySend(200, { ok: true, delivery: 'accepted' })).toBe('sent');
    expect(classifySend(200, { ok: false, delivery: 'accepted' })).toBe('unknown');
    expect(classifySend(200, { ok: true, delivery: 'queued' })).toBe('sent');
    expect(classifySend(200, {})).toBe('unknown');
  });

  it('treats a definite refusal as safe for the prompt-link fallback', () => {
    expect(classifySend(400, { ok: false, delivery: 'refused' })).toBe('refused');
    expect(classifySend(403, { ok: false, delivery: 'refused' })).toBe('refused');
    expect(classifySend(502, { ok: false, delivery: 'rejected' })).toBe('refused');
    expect(classifySend(401, {})).toBe('refused');
  });

  it('never falls back when delivery is unknown or the server errored', () => {
    expect(classifySend(502, { ok: false, delivery: 'unknown' })).toBe('unknown');
    expect(classifySend(502, { ok: false, delivery: 'queued' })).toBe('unknown');
    expect(classifySend(502, {})).toBe('unknown');
    expect(classifySend(500, { error: 'gateway' })).toBe('unknown');
  });
});
