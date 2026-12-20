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
  /** Resident memory while it runs: 598MB was the most measured, after a 30s request (the longest `audio.ts` sends) and twenty more. */
  memoryBytes: number;
}

const ENGINE_VERSION = '0.20.0';
const MODEL_REVISION = 'ddee7137f2df76c246607664c136d2a29aba30a2';
const PROGRAM_BYTES = 11_057_176;

/** Q4_K: within 0.03 points of Q8_0's CER on asr-ja-bench (speech.cpp's docs/models/haas.md) at 55% of the size. */
const MODEL: LocalSttCatalog['model'] = {
  name: 'haas-ja-v1.5',
  label: 'Haas',
  languages: ['ja'],
  url: `https://huggingface.co/sakasegawa/Haas-ja-v1.5-GGUF/resolve/${MODEL_REVISION}/Haas-629M-ja-v1.5-Q4_K.gguf`,
  bytes: 379_360_544,
  sha256: '7b3070e07c37450d1d66a9bf90d7edb7d753e653aa2f40038f57bb9fed594daf',
};

/** Per `platform-arch`. A platform is listed once the engine has been run on it. */
const ENGINES: Record<string, LocalSttCatalog['engine']> = {
  'linux-x64': {
    version: ENGINE_VERSION,
    program: 'speech',
    url: `https://github.com/nyosegawa/speech.cpp/releases/download/v${ENGINE_VERSION}/speech-${ENGINE_VERSION}-linux-x64-cpu.zip`,
    bytes: 7_381_692,
    sha256: '656efca32843612ef119de566b90fbe0599b9d451b647144cdb102903b2ac7e9',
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
    memoryBytes: 650_000_000,
  };
}
