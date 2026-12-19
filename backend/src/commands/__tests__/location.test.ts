import { describe, expect, test } from 'bun:test';
import { formatLocation } from '../location';

describe('formatLocation', () => {
  test('says sharing is off rather than that nothing arrived', () => {
    const out = formatLocation({ sharing: false, location: null });
    expect(out.found).toBe(false);
    expect(out.lines.join('\n')).toContain('sharing is off');
  });

  test('says where to look when sharing is on and nothing arrived', () => {
    const out = formatLocation({ sharing: true, location: null });
    expect(out.found).toBe(false);
    expect(out.lines.join('\n')).toContain('No location yet');
  });

  test('prints the position, its accuracy and its age', () => {
    const out = formatLocation({
      sharing: true,
      location: {
        latitude: 35.6812362,
        longitude: 139.7671248,
        accuracy: 12.4,
        capturedAt: Date.now() - 180_000,
        receivedAt: Date.now() - 170_000,
        ageSeconds: 180,
        stale: false,
      },
    });
    expect(out.found).toBe(true);
    expect(out.lines[0]).toBe('35.681236, 139.767125 (within 12 m)');
    expect(out.lines[1]).toContain('3 min ago');
    expect(out.lines).toHaveLength(2);
  });

  test('flags a stale position', () => {
    const out = formatLocation({
      sharing: true,
      location: { latitude: 1, longitude: 2, capturedAt: 0, receivedAt: 0, ageSeconds: 3 * 3600, stale: true },
    });
    expect(out.lines[1]).toContain('3 h ago');
    expect(out.lines[2]).toStartWith('stale:');
  });
});
