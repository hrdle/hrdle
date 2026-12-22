import { describe, expect, test } from 'bun:test';
import { LOCATION_STALE_MS, PhoneLocationStore } from '../phone-location';

function store(start = 1_000_000_000_000) {
  let now = start;
  const s = new PhoneLocationStore(() => now);
  return { s, advance: (ms: number) => (now += ms), at: () => now };
}

describe('PhoneLocationStore', () => {
  test('holds nothing until a fix arrives', () => {
    expect(store().s.latest()).toBeNull();
  });

  test('a fix without a timestamp is dated by its arrival', () => {
    const { s, at } = store();
    s.record({ latitude: 1, longitude: 2 });
    expect(s.latest()).toMatchObject({ capturedAt: at(), receivedAt: at(), ageSeconds: 0, stale: false });
  });

  test('a timestamp far in the future is not believed; a little skew is clamped', () => {
    const { s, at } = store();
    s.record({ latitude: 1, longitude: 2, capturedAt: at() + 10 * 60_000 });
    expect(s.latest()?.capturedAt).toBe(at());
    s.clear();
    s.record({ latitude: 1, longitude: 2, capturedAt: at() + 20_000 });
    expect(s.latest()?.capturedAt).toBe(at());
  });

  test('an older fix arriving late does not replace a newer one', () => {
    const { s, at } = store();
    s.record({ latitude: 1, longitude: 1, capturedAt: at() - 1_000 });
    s.record({ latitude: 2, longitude: 2, capturedAt: at() - 60_000 });
    expect(s.latest()?.latitude).toBe(1);
  });

  test('only the latest is kept', () => {
    const { s, advance } = store();
    s.record({ latitude: 1, longitude: 1 });
    advance(1_000);
    s.record({ latitude: 2, longitude: 2, accuracy: 5 });
    expect(s.latest()).toMatchObject({ latitude: 2, longitude: 2, accuracy: 5 });
  });

  test('goes stale past thirty minutes', () => {
    const { s, advance } = store();
    s.record({ latitude: 1, longitude: 1 });
    advance(LOCATION_STALE_MS);
    expect(s.latest()?.stale).toBe(false);
    advance(1_000);
    expect(s.latest()).toMatchObject({ stale: true, ageSeconds: LOCATION_STALE_MS / 1000 + 1 });
  });

  test('a wait ends with the next fix, even one older than the fix held', async () => {
    const { s, at } = store();
    s.record({ latitude: 1, longitude: 1, capturedAt: at() });
    const wait = s.nextFix(1_000);
    s.record({ latitude: 2, longitude: 2, capturedAt: at() - 60_000 });
    expect(await wait).toBe(true);
    expect(s.latest()?.latitude).toBe(1);
  });

  test('a wait runs out, and switching sharing off ends it at once', async () => {
    const { s } = store();
    expect(await s.nextFix(5)).toBe(false);
    const wait = s.nextFix(60_000);
    s.clear();
    expect(await wait).toBe(false);
  });
});
