import { describe, expect, test } from 'bun:test';
import { formatLocation } from '../location';

const fix = (over: Record<string, unknown> = {}) => ({
  latitude: 35.6812362,
  longitude: 139.7671248,
  accuracy: 12.4,
  capturedAt: Date.now() - 180_000,
  receivedAt: Date.now() - 170_000,
  ageSeconds: 180,
  stale: false,
  source: 'companion' as const,
  ...over,
});

describe('formatLocation', () => {
  test('says of each app why there is no position', () => {
    const out = formatLocation({ current: false, location: null, companion: 'location-off', glasses: 'no-app' });
    expect(out.found).toBe(false);
    expect(out.lines[1]).toStartWith('companion app: location sharing is off');
    expect(out.lines[2]).toBe('glasses app: not open on the phone');
  });

  test('names a reason it has no words for', () => {
    const out = formatLocation({ current: false, location: null, companion: 'failed', glasses: 'sharing-off' });
    expect(out.lines[1]).toBe('companion app: failed');
  });

  test('prints the position, its accuracy, its age and which app gave it', () => {
    const out = formatLocation({ current: true, location: fix(), companion: 'answered', glasses: 'not-asked' });
    expect(out.found).toBe(true);
    expect(out.lines[0]).toBe('35.681236, 139.767125 (within 12 m)');
    expect(out.lines[1]).toContain('3 min ago, from the companion app');
    expect(out.lines).toHaveLength(2);
  });

  test('says how fast the phone moved, when it told', () => {
    const at = (speed: number) =>
      formatLocation({ current: true, location: fix({ speed }), companion: 'answered', glasses: 'not-asked' }).lines[0];
    expect(at(12.5)).toEndWith('(within 12 m), moving at 45 km/h');
    expect(at(0)).toEndWith('moving at 0 km/h');
  });

  test('says when the position is the last one rather than a reply, and flags a stale one', () => {
    const out = formatLocation({
      current: false,
      companion: 'not-connected',
      glasses: 'timeout',
      location: fix({ accuracy: undefined, capturedAt: 0, receivedAt: 0, ageSeconds: 3 * 3600, stale: true, source: 'glasses' }),
    });
    expect(out.found).toBe(true);
    expect(out.lines[1]).toContain('3 h ago, from the glasses app');
    expect(out.lines[2]).toStartWith('not current:');
    expect(out.lines[3]).toContain('not connected');
    expect(out.lines[4]).toContain('within 20 s');
    expect(out.lines[5]).toStartWith('stale:');
  });
});
