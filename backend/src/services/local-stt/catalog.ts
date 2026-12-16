/**
 * The one engine and the one model this server offers to install.
 *
 * Pinned by digest rather than taken from each project's latest: an engine is
 * a program that runs as this user, and a model moves recognition under
 * someone who did not ask for it. Changing either is a change here.
 */

export interface Download {
  url: string;
  bytes: number;
  sha256: string;
}

export interface LocalSttCatalog {
  engine: Download & { version: string; /** The program's name inside the zip. */ program: string };
  model: Download & { name: string; label: string; /** Languages it recognizes. */ languages: string[] };
  /** What stays on disk, for the confirmation. */
  installedBytes: number;
  /** Resident memory while it runs: 560MB was the most measured, after 400 utterances and two minutes of unbroken speech. */
  memoryBytes: number;
}

const ENGINE_VERSION = '0.18.2';
const MODEL_REVISION = '8cd7a68b89e6e602a8dbad980d0e048cdd998169';
const PROGRAM_BYTES = 10_748_184;

/** Q4_K: as accurate as Q8_0 on this product's speech, a third faster and half the size. */
const MODEL: LocalSttCatalog['model'] = {
  name: 'haas-ja-v1.0',
  label: 'Haas',
  languages: ['ja'],
  url: `https://huggingface.co/sakasegawa/Haas-ja-v1.0-GGUF/resolve/${MODEL_REVISION}/Haas-616M-ja-v1.0-Q4_K.gguf`,
  bytes: 351_901_216,
  sha256: 'd24d53f29b75214a933ff482b0de1217e0a800f4118cca39ad6cf03609a89d6f',
};

/** Per `platform-arch`. A platform is listed once the engine has been run on it. */
const ENGINES: Record<string, LocalSttCatalog['engine']> = {
  'linux-x64': {
    version: ENGINE_VERSION,
    program: 'speech',
    url: `https://github.com/nyosegawa/speech.cpp/releases/download/v${ENGINE_VERSION}/speech-${ENGINE_VERSION}-linux-x64-cpu.zip`,
    bytes: 7_142_928,
    sha256: 'b27c6e4806baeffd748b9dcc2a546e10031988c94a4e78578928cd4d83059443',
  },
};

/** What this machine can install, or `null` where the engine does not run. */
export function localSttCatalog(
  platform = `${process.platform}-${process.arch}`,
): LocalSttCatalog | null {
  const engine = ENGINES[platform];
  if (!engine) return null;
  return {
    engine,
    model: MODEL,
    installedBytes: MODEL.bytes + PROGRAM_BYTES,
    memoryBytes: 600_000_000,
  };
}
