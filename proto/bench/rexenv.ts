// A Rex server of the bench's own, on its own socket and state directory, so
// nothing here touches the user's sessions. Started with a clean environment
// so no agent's variables reach the programs it runs.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Subprocess, spawn } from 'bun';

export interface RexEnv {
  socket: string;
  pid: number;
  stop(): Promise<void>;
}

export async function startRex(dir: string): Promise<RexEnv> {
  mkdirSync(path.join(dir, 'state'), { recursive: true });
  const config = path.join(dir, 'init.lua');
  writeFileSync(config, '-- bench\n');
  const socket = path.join(dir, 'rex.sock');
  const env = {
    HOME: process.env.HOME ?? '',
    PATH: `${process.env.HOME}/.bun/bin:${process.env.HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin`,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    SHELL: '/bin/bash',
    XDG_RUNTIME_DIR: dir,
  };
  const proc: Subprocess = spawn(
    ['rex', '--autostart=false', 'server', 'run', '--listen', `unix://${socket}`, '--state-dir', path.join(dir, 'state'), '--config', config],
    { env, stdout: 'ignore', stderr: Bun.file(path.join(dir, 'rex.log')) },
  );
  for (let i = 0; i < 100; i++) {
    if (await Bun.file(socket).exists()) break;
    await Bun.sleep(100);
  }
  return {
    socket,
    pid: proc.pid,
    async stop() {
      spawn(['rex', '--autostart=false', '-S', `unix://${socket}`, 'server', 'stop'], { env }).exited.catch(() => {});
      await Promise.race([proc.exited, Bun.sleep(3000)]);
      if (!proc.killed && proc.exitCode === null) proc.kill();
    },
  };
}

/** utime + stime of a process, in milliseconds. */
export function cpuMs(pid: number): number {
  try {
    const stat = require('node:fs').readFileSync(`/proc/${pid}/stat`, 'utf8') as string;
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return ((Number(f[11]) + Number(f[12])) * 1000) / 100;
  } catch {
    return 0;
  }
}

/** Resident memory of a process, in bytes. */
export function rssBytes(pid: number): number {
  try {
    const status = require('node:fs').readFileSync(`/proc/${pid}/status`, 'utf8') as string;
    const m = /VmRSS:\s+(\d+) kB/.exec(status);
    return m ? Number(m[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}
