import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GlassesBatteryStatus } from '../../../shared/types';
import { atomicWriteFile, ensureDataDir, getDataDir } from '../utils/storage';

/**
 * The G2 glasses' battery for the dashboard, as the glasses app reports it.
 *
 * Only the app can know it: the host pushes `onDeviceStatusChanged` into the
 * app's WebView and nowhere else. So the app forwards each change over its
 * `/ws/mux` socket (`glasses-device`), and the reading lives exactly as long as
 * that socket. A socket that closes takes its reading with it, because the app
 * can be killed without a word and a level left standing after that would be a
 * number nobody is measuring any more.
 *
 * Whether the card is shown at all is a separate fact, kept on disk: has the
 * glasses app ever connected to this server from a device. A person who has
 * never run the app has no use for a card that only ever says "unknown", while
 * one who has wants to see "unknown" rather than have the card vanish each
 * time the glasses come off. The last reading is kept beside it so "unknown"
 * can say what it was and when.
 */

const STORE_FILE = 'glasses-device.json';
/** A reconnect storm should not mean a write per reconnect. */
const SEEN_REWRITE_MS = 60 * 60 * 1000;

interface Reading {
  level: number;
  charging?: boolean;
  at: number;
}

interface Store {
  lastSeenAt: number;
  lastKnown?: Reading;
}

export interface DeviceReport {
  linked: boolean;
  batteryLevel?: number;
  charging?: boolean;
}

export function parseStore(raw: unknown): Store | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.lastSeenAt !== 'number') return null;
  const store: Store = { lastSeenAt: r.lastSeenAt };
  const k = r.lastKnown as Record<string, unknown> | undefined;
  if (k && typeof k.level === 'number' && typeof k.at === 'number') {
    store.lastKnown = {
      level: k.level,
      at: k.at,
      ...(typeof k.charging === 'boolean' ? { charging: k.charging } : {}),
    };
  }
  return store;
}

export class GlassesDeviceService {
  /** Keyed by the socket that reported it; the newest report wins. */
  private readonly live = new Map<object, Reading>();
  private store: Store | null = null;
  private loaded: Promise<void> | null = null;

  constructor(
    private readonly filePath: () => string = () => join(getDataDir(), STORE_FILE),
    private readonly now: () => number = Date.now,
  ) {}

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      try {
        this.store = parseStore(JSON.parse(await readFile(this.filePath(), 'utf8')));
      } catch {
        this.store = null;
      }
    })();
    return this.loaded;
  }

  private async save(): Promise<void> {
    if (!this.store) return;
    try {
      await ensureDataDir();
      await atomicWriteFile(this.filePath(), `${JSON.stringify(this.store)}\n`);
    } catch (err) {
      console.warn(`[glasses-device] could not save: ${err}`);
    }
  }

  /** The glasses app connected from a device (not the simulator). */
  async noteAppSeen(): Promise<void> {
    await this.load();
    const t = this.now();
    if (this.store && t - this.store.lastSeenAt < SEEN_REWRITE_MS) return;
    this.store = { ...this.store, lastSeenAt: t };
    await this.save();
  }

  async report(socket: object, report: DeviceReport): Promise<void> {
    await this.load();
    const t = this.now();
    if (!report.linked || report.batteryLevel === undefined) {
      this.live.delete(socket);
      await this.noteAppSeen();
      return;
    }
    const reading: Reading = {
      level: Math.round(report.batteryLevel),
      at: t,
      ...(report.charging !== undefined ? { charging: report.charging } : {}),
    };
    this.live.set(socket, reading);
    const previous = this.store?.lastKnown;
    this.store = { lastSeenAt: t, lastKnown: reading };
    // A level moves a percent every few minutes; the timestamp alone is not
    // worth a write.
    if (previous?.level !== reading.level || previous?.charging !== reading.charging) {
      await this.save();
    }
  }

  forget(socket: object): void {
    this.live.delete(socket);
  }

  /** `null` until the glasses app has ever connected here from a device. */
  async getStatus(): Promise<GlassesBatteryStatus | null> {
    await this.load();
    if (!this.store && this.live.size === 0) return null;
    let current: Reading | undefined;
    for (const r of this.live.values()) {
      if (!current || r.at > current.at) current = r;
    }
    const status: GlassesBatteryStatus = {};
    if (current) {
      status.level = current.level;
      if (current.charging !== undefined) status.charging = current.charging;
      status.updatedAt = new Date(current.at).toISOString();
    }
    const k = this.store?.lastKnown;
    if (k) {
      status.lastKnown = {
        level: k.level,
        at: new Date(k.at).toISOString(),
        ...(k.charging !== undefined ? { charging: k.charging } : {}),
      };
    }
    return status;
  }
}

export const glassesDeviceService = new GlassesDeviceService();
