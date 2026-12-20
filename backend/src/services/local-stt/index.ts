/** Speech to text on this machine: what is installed, and an utterance through it. */

import { basename } from 'node:path';
import { IDENTITY } from '../../../../shared/identity';
import { loudest, readWav, splitAtQuiet } from './audio';
import { type Installed, LocalSttInstall } from './install';
import { restoreOrdinaryPhrases } from './keywords';
import { SttWorker } from './worker';

/**
 * What Haas-ja-v1.0 writes into a recording with no speech in it (v1.5 writes
 * nothing), kept for an install whose upgrade has not gone through. Dropped
 * only when the audio is quiet as well, because it is also a thing people say.
 */
const WRITTEN_INTO_SILENCE = 'うん。';
const QUIET = 0.01;

export class LocalStt {
  private current: Installed | null = null;
  private readonly worker = new SttWorker({
    command: () => {
      if (!this.current) throw new Error('the local engine is not installed');
      return [this.current.engine, 'worker', this.current.model, '--device', 'cpu'];
    },
  });

  constructor(readonly install = new LocalSttInstall()) {}

  async transcribe(wav: Uint8Array, keywords: string[]): Promise<string> {
    const installed = await this.install.installed();
    // The running worker holds the files it was started with, which an upgrade replaced.
    if (this.current && installed && !sameInstall(this.current, installed)) this.worker.retire();
    this.current = installed;
    const audio = readWav(wav);
    const parts: string[] = [];
    for (const samples of splitAtQuiet(audio)) {
      const text = await this.worker.transcribe(samples, audio.sampleRate, keywords);
      const nothing = text === WRITTEN_INTO_SILENCE && loudest({ ...audio, samples }) < QUIET;
      if (!nothing) parts.push(text);
    }
    return restoreOrdinaryPhrases(parts.join(''), keywords);
  }

  async remove(): Promise<void> {
    this.worker.stop();
    await this.install.remove();
  }
}

function sameInstall(a: Installed, b: Installed): boolean {
  return a.name === b.name && a.engineVersion === b.engineVersion;
}

export const localStt = new LocalStt();

/**
 * Replace an install the catalog no longer pins, in the background. A server
 * run from source shares the installed one's data directory unless given its
 * own, and would swap the engine under it for the one its checkout pins.
 */
export async function upgradeLocalSttAtStart(
  install = localStt.install,
  opts: { execPath?: string; ownDataDir?: boolean } = {},
): Promise<void> {
  // Read first, whoever runs this: reading is what records that the engine
  // was installed, and that record is what keeps speech here if its files go.
  await install.installed();
  const compiled = basename(opts.execPath ?? process.execPath).startsWith(IDENTITY.binaryName);
  if (!compiled && !(opts.ownDataDir ?? !!process.env[IDENTITY.dataDirEnv])) return;
  await install.upgrade().catch((err: unknown) => console.warn('warning: could not upgrade the local engine:', err));
}
