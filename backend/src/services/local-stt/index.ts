/** Speech to text on this machine: what is installed, and an utterance through it. */

import { loudest, readWav, splitAtQuiet } from './audio';
import { type Installed, LocalSttInstall } from './install';
import { restoreOrdinaryPhrases } from './keywords';
import { SttWorker } from './worker';

/**
 * What the model writes into a recording with no speech in it. Dropped only
 * when the audio is quiet as well, because it is also a thing people say.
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
    this.current = await this.install.installed();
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

export const localStt = new LocalStt();
