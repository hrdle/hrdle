import { afterEach, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SttWorker, type WorkerOptions } from '../worker';
import { FAKE_ENGINE } from './fake-engine';

const dir = mkdtempSync(join(tmpdir(), 'stt-worker-'));
const engine = join(dir, 'speech');
writeFileSync(engine, FAKE_ENGINE);
chmodSync(engine, 0o755);

const CRASH = 1;
const HANG = 2;
const REFUSE = 3;
const SLOW = 4;
const samples = new Int16Array(160);

let worker: SttWorker;
const make = (opts: Partial<WorkerOptions> = {}) => {
  worker = new SttWorker({ command: () => [engine, 'worker'], ...opts });
  return worker;
};
afterEach(() => worker.stop());
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(20);
  return !alive(pid);
}

it('starts on the first utterance and serves the next with the same process', async () => {
  make();
  expect(worker.pid).toBeNull();
  expect(await worker.transcribe(samples, 16_000, ['Hrdle=ハードル', '音声認識'])).toBe(
    'heard 160 Hrdle=ハードル|音声認識',
  );
  const pid = worker.pid;
  expect(await worker.transcribe(samples, 16_000, [])).toBe('heard 160 -');
  expect(worker.pid).toBe(pid);
});

it('keeps two utterances at once apart', async () => {
  make();
  const both = await Promise.all([
    worker.transcribe(samples, 16_000, ['a']),
    worker.transcribe(new Int16Array(320), 16_000, ['b']),
  ]);
  expect(both).toEqual(['heard 160 a', 'heard 320 b']);
});

it('fails the utterance when the engine dies, and starts another for the next', async () => {
  make();
  await expect(worker.transcribe(samples, CRASH, [])).rejects.toThrow('stopped (3)');
  expect(await worker.transcribe(samples, 16_000, [])).toBe('heard 160 -');
});

it('ends an engine that does not answer', async () => {
  make({ requestMs: 1500 });
  await worker.transcribe(samples, 16_000, []);
  const pid = worker.pid as number;
  await expect(worker.transcribe(samples, HANG, [])).rejects.toThrow('in time');
  expect(await gone(pid)).toBe(true);
  expect(await worker.transcribe(samples, 16_000, [])).toBe('heard 160 -');
});

it('passes on a refusal and keeps the engine', async () => {
  make();
  await expect(worker.transcribe(samples, REFUSE, [])).rejects.toThrow('refused');
  expect(worker.pid).not.toBeNull();
});

it('gives the memory back when nobody speaks', async () => {
  make({ idleMs: 50 });
  await worker.transcribe(samples, 16_000, []);
  expect(await gone(worker.pid as number)).toBe(true);
  expect(worker.pid).toBeNull();
});

it('fails when the engine cannot be started', async () => {
  make({ command: () => [join(dir, 'missing')] });
  await expect(worker.transcribe(samples, 16_000, [])).rejects.toThrow();
});

it('retires the process only once the utterances on it are done', async () => {
  make();
  await worker.transcribe(samples, 16000, []);
  const first = worker.pid as number;
  const slow = worker.transcribe(samples, SLOW, []);
  worker.retire();
  const alongside = worker.transcribe(samples, 16000, []);
  expect(await slow).toBe('slow');
  expect(await alongside).toBe('heard 160 -');
  expect(await gone(first)).toBe(true);
  await worker.transcribe(samples, 16000, []);
  expect(worker.pid).not.toBe(first);
});
