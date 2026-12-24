import { cpus, freemem, totalmem, loadavg } from 'node:os';
import { readFileSync } from 'node:fs';
import type { SystemMetrics, SystemMetricsSnapshot } from '../../../shared/types';

/** `sysctl -n vm.swapusage` on macOS: `total = 5120.00M  used = 3457.44M  free = ...`. */
export function parseDarwinSwapUsage(out: string): { usedMB: number; totalMB: number } | null {
  const toMB = (v: string, unit: string) => {
    const n = Number(v);
    return unit === 'G' ? n * 1024 : unit === 'K' ? n / 1024 : n;
  };
  const total = /total\s*=\s*([\d.]+)([KMG])/.exec(out);
  const used = /used\s*=\s*([\d.]+)([KMG])/.exec(out);
  if (!total || !used) return null;
  return { usedMB: Math.round(toMB(used[1], used[2])), totalMB: Math.round(toMB(total[1], total[2])) };
}

function getSwapInfo(): { usedMB: number; totalMB: number } {
  if (process.platform === 'darwin') {
    try {
      // By full path: launchd's PATH for the service leaves out /usr/sbin.
      const result = Bun.spawnSync(['/usr/sbin/sysctl', '-n', 'vm.swapusage'], { stdout: 'pipe', stderr: 'ignore' });
      const swap = parseDarwinSwapUsage(result.stdout.toString());
      if (swap) return swap;
    } catch { /* sysctl unavailable */ }
    return { usedMB: 0, totalMB: 0 };
  }
  try {
    const meminfo = readFileSync('/proc/meminfo', 'utf-8');
    const swapTotal = meminfo.match(/SwapTotal:\s+(\d+)/)?.[1];
    const swapFree = meminfo.match(/SwapFree:\s+(\d+)/)?.[1];
    if (swapTotal && swapFree) {
      const totalMB = Math.round(Number(swapTotal) / 1024);
      const usedMB = totalMB - Math.round(Number(swapFree) / 1024);
      return { usedMB, totalMB };
    }
  } catch { /* /proc/meminfo not available */ }
  return { usedMB: 0, totalMB: 0 };
}

export interface DiskUsage {
  total: number;
  used: number;
  available: number;
  mountpoint: string;
}

/** GNU `df -B1 --output=size,used,avail,target`: bytes already. */
export function parseGnuDf(out: string): DiskUsage | null {
  const lines = out.trim().split('\n');
  if (lines.length < 2) return null;
  const parts = lines[1].trim().split(/\s+/);
  if (parts.length < 4) return null;
  return {
    total: parseInt(parts[0], 10),
    used: parseInt(parts[1], 10),
    available: parseInt(parts[2], 10),
    mountpoint: parts.slice(3).join(' '),
  };
}

/**
 * BSD `df -k <path>` (macOS): Filesystem 1024-blocks Used Available Capacity
 * iused ifree %iused Mounted-on. The GNU flags are not accepted there.
 */
export function parseBsdDf(out: string): DiskUsage | null {
  const lines = out.trim().split('\n');
  if (lines.length < 2) return null;
  const parts = lines[1].trim().split(/\s+/);
  if (parts.length < 9) return null;
  const kb = (v: string) => parseInt(v, 10) * 1024;
  return {
    total: kb(parts[1]),
    used: kb(parts[2]),
    available: kb(parts[3]),
    mountpoint: parts.slice(8).join(' '),
  };
}

/**
 * On macOS `/` is the sealed, read-only system volume (a few GB); what fills
 * up is the Data volume beside it in the same APFS container.
 */
const DARWIN_DATA_VOLUME = '/System/Volumes/Data';

export function getDiskUsage(): DiskUsage | null {
  try {
    if (process.platform === 'darwin') {
      const result = Bun.spawnSync(['df', '-k', DARWIN_DATA_VOLUME], { stdout: 'pipe', stderr: 'ignore' });
      return parseBsdDf(result.stdout.toString());
    }
    const result = Bun.spawnSync(['df', '-B1', '--output=size,used,avail,target', '/'], { stdout: 'pipe', stderr: 'ignore' });
    return parseGnuDf(result.stdout.toString());
  } catch {
    return null;
  }
}

const MAX_HISTORY = 60;
const MIN_INTERVAL_MS = 3000; // Minimum 3s between snapshots

export class SystemMetricsService {
  private history: SystemMetricsSnapshot[] = [];
  private lastCpuInfo: ReturnType<typeof cpus> | null = null;
  private lastSnapshotTime = 0;

  getMetrics(): SystemMetrics {
    const now = Date.now();
    // Only take a new snapshot if enough time has passed
    if (now - this.lastSnapshotTime >= MIN_INTERVAL_MS) {
      const snapshot = this.takeSnapshot();
      this.history.push(snapshot);
      if (this.history.length > MAX_HISTORY) {
        this.history.shift();
      }
      this.lastSnapshotTime = now;
    }

    const current = this.history.length > 0
      ? this.history[this.history.length - 1]
      : this.takeSnapshot();

    const la = loadavg();

    return {
      current,
      history: [...this.history],
      loadAvg: [la[0], la[1], la[2]],
      cpuCount: cpus().length,
    };
  }

  private takeSnapshot(): SystemMetricsSnapshot {
    const currentCpuInfo = cpus();
    let cpuPercent = 0;

    if (this.lastCpuInfo && this.lastCpuInfo.length === currentCpuInfo.length) {
      let totalIdle = 0;
      let totalTick = 0;
      for (let i = 0; i < currentCpuInfo.length; i++) {
        const prev = this.lastCpuInfo[i].times;
        const curr = currentCpuInfo[i].times;
        const idle = curr.idle - prev.idle;
        const total =
          (curr.user - prev.user) +
          (curr.nice - prev.nice) +
          (curr.sys - prev.sys) +
          (curr.irq - prev.irq) +
          idle;
        totalIdle += idle;
        totalTick += total;
      }
      cpuPercent = totalTick > 0
        ? Math.round(((totalTick - totalIdle) / totalTick) * 1000) / 10
        : 0;
    }

    this.lastCpuInfo = currentCpuInfo;

    const total = totalmem();
    const free = freemem();
    const usedMB = Math.round((total - free) / 1024 / 1024);
    const totalMB = Math.round(total / 1024 / 1024);
    const usedPercent = Math.round(((total - free) / total) * 1000) / 10;
    const swap = getSwapInfo();

    return {
      timestamp: Date.now(),
      cpuPercent,
      memUsedPercent: usedPercent,
      memUsedMB: usedMB,
      memTotalMB: totalMB,
      swapUsedMB: swap.usedMB,
      swapTotalMB: swap.totalMB,
    };
  }
}
