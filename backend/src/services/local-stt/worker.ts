/**
 * The engine as a child process, spoken to in JSON lines on its stdin and
 * stdout (`speech worker`, protocol 4).
 *
 * The worker rather than the engine's HTTP server for how it ends: it exits
 * when its stdin closes, which happens however hrdle goes away. systemd's
 * `KillMode=process` would otherwise leave 600MB running after a restart. It
 * also opens no port, so nothing else on the machine can reach it.
 *
 * Started on the first utterance, which costs half a second once, and stopped
 * when nobody has spoken for a while. A worker that died is simply started
 * again by the next utterance.
 */

import type { Subprocess } from 'bun';

const PROTOCOL = 4;

export interface WorkerOptions {
  command: () => string[];
  idleMs?: number;
  readyMs?: number;
  requestMs?: number;
}

interface Waiting {
  resolve: (text: string) => void;
  reject: (err: Error) => void;
}

interface Running {
  proc: Subprocess<'pipe', 'pipe', 'ignore'>;
  ready: Promise<void>;
  waiting: Map<string, Waiting>;
}

interface WorkerMessage {
  type: string;
  id?: string;
  protocol?: number;
  text?: string;
  error?: { message?: string };
}

export class SttWorker {
  private running: Running | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private nextId = 0;
  /** Counted before the first await, so an utterance about to be written counts too. */
  private inFlight = 0;
  private retiring = false;

  constructor(private readonly opts: WorkerOptions) {}

  get pid(): number | null {
    return this.running?.proc.pid ?? null;
  }

  async transcribe(samples: Int16Array, sampleRate: number, keywords: string[]): Promise<string> {
    const running = this.running ?? this.start();
    this.inFlight++;
    this.holdOpen();
    const id = String(++this.nextId);
    try {
      return await this.within(
        running,
        (async () => {
          await running.ready;
          return new Promise<string>((resolve, reject) => {
            running.waiting.set(id, { resolve, reject });
            const pcm = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64');
            running.proc.stdin.write(`${JSON.stringify({ type: 'chunk', id, seq: 0, pcm })}\n`);
            running.proc.stdin.write(
              `${JSON.stringify({ type: 'transcribe', id, sample_rate: sampleRate, ...(keywords.length ? { keywords: keywords.join('\n') } : {}) })}\n`,
            );
            void running.proc.stdin.flush();
          });
        })(),
      );
    } finally {
      running.waiting.delete(id);
      this.inFlight--;
      this.stopWhenIdle();
    }
  }

  /**
   * Stop once no utterance is in flight, so the next one starts the program
   * afresh. One under way finishes on the program it began on.
   */
  retire(): void {
    if (!this.running) return;
    this.retiring = true;
    this.stopWhenIdle();
  }

  stop(): void {
    const running = this.running;
    this.running = null;
    this.retiring = false;
    this.holdOpen();
    running?.proc.kill();
  }

  /** A worker that does not answer in time is stuck: it is ended, so the next utterance gets a new one. */
  private async within(running: Running, work: Promise<string>): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('the local engine did not answer in time'));
        if (this.running === running) this.stop();
        else running.proc.kill();
      }, this.opts.requestMs ?? 60_000);
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private start(): Running {
    this.retiring = false;
    const proc = Bun.spawn(this.opts.command(), {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
      // Nothing of hrdle's: its environment holds API keys.
      env: { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8' },
    });
    const waiting = new Map<string, Waiting>();
    let settle: { resolve: () => void; reject: (err: Error) => void };
    const ready = new Promise<void>((resolve, reject) => {
      settle = { resolve, reject };
    });
    // Everyone waiting on it has its own handler; this one is for nobody waiting.
    ready.catch(() => {});
    const readyTimer = setTimeout(() => {
      settle.reject(new Error('the local engine did not start in time'));
      proc.kill();
    }, this.opts.readyMs ?? 30_000);
    const entry: Running = { proc, ready, waiting };
    this.running = entry;

    const onMessage = (message: WorkerMessage) => {
      if (message.type === 'ready') {
        clearTimeout(readyTimer);
        if (message.protocol === PROTOCOL) return settle.resolve();
        settle.reject(new Error(`the local engine speaks protocol ${message.protocol}`));
        proc.kill();
        return;
      }
      if (message.type === 'fatal') {
        settle.reject(new Error(message.error?.message ?? 'the local engine could not start'));
        return;
      }
      const request = message.id ? waiting.get(message.id) : undefined;
      if (!request) return;
      if (message.type === 'end') request.resolve(message.text ?? '');
      else if (message.type === 'error' || message.type === 'cancelled') {
        request.reject(new Error(message.error?.message ?? message.type));
      }
    };

    void (async () => {
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of proc.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          try {
            onMessage(JSON.parse(line) as WorkerMessage);
          } catch {
            // Not a message. Whoever waits on one is answered by the timeout or the exit.
          }
        }
      }
    })().catch(() => {});

    void proc.exited.then((code) => {
      clearTimeout(readyTimer);
      if (this.running === entry) this.running = null;
      const gone = new Error(`the local engine stopped (${code})`);
      settle.reject(gone);
      for (const request of waiting.values()) request.reject(gone);
    });
    return entry;
  }

  private holdOpen(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
  }

  private stopWhenIdle(): void {
    this.holdOpen();
    if (!this.running || this.inFlight > 0) return;
    if (this.retiring) {
      this.stop();
      return;
    }
    this.idle = setTimeout(() => this.stop(), this.opts.idleMs ?? 15 * 60_000);
    this.idle.unref?.();
  }
}
