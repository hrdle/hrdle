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
  ...over,
});

describe('formatLocation', () => {
  test('says sharing is off rather than that nothing arrived', () => {
    const out = formatLocation({ sharing: false, request: 'not-asked', location: null });
    expect(out.found).toBe(false);
    expect(out.lines.join('\n')).toContain('sharing is off');
  });

  test('says why there is no position', () => {
    const noApp = formatLocation({ sharing: true, request: 'no-app', location: null });
    expect(noApp.found).toBe(false);
    expect(noApp.lines[0]).toContain('not open on the phone');
    const timeout = formatLocation({ sharing: true, request: 'timeout', location: null });
    expect(timeout.lines[0]).toContain('within 20 s');
  });

  test('prints the position, its accuracy and its age', () => {
    const out = formatLocation({ sharing: true, request: 'answered', location: fix() });
    expect(out.found).toBe(true);
    expect(out.lines[0]).toBe('35.681236, 139.767125 (within 12 m)');
    expect(out.lines[1]).toContain('3 min ago');
    expect(out.lines).toHaveLength(2);
  });

  test('says when the position is the last one rather than a reply', () => {
    const out = formatLocation({ sharing: true, request: 'no-app', location: fix() });
    expect(out.found).toBe(true);
    expect(out.lines[2]).toStartWith('not current:');
  });

  test('flags a stale position', () => {
    const out = formatLocation({
      sharing: true,
      request: 'timeout',
      location: fix({ accuracy: undefined, capturedAt: 0, receivedAt: 0, ageSeconds: 3 * 3600, stale: true }),
    });
    expect(out.lines[1]).toContain('3 h ago');
    expect(out.lines[3]).toStartWith('stale:');
  });
});
