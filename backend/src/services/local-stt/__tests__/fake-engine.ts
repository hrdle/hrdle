import { deflateRawSync } from 'node:zlib';

/**
 * A stand-in for the engine that speaks its protocol: it answers with how many
 * samples it got and the keywords beside them, and the sample rate tells it to
 * misbehave instead.
 */
export const FAKE_ENGINE = `#!${process.execPath}
if (process.argv[2] === '--version') process.exit(0);
const say = (m) => console.log(JSON.stringify(m));
say({ type: 'ready', protocol: 4 });
const heard = new Map();
let rest = '';
for await (const chunk of process.stdin) {
  rest += chunk;
  const lines = rest.split('\\n');
  rest = lines.pop();
  for (const line of lines) {
    const m = JSON.parse(line);
    if (m.type === 'chunk') heard.set(m.id, Buffer.from(m.pcm, 'base64').length / 2);
    else if (m.sample_rate === 1) process.exit(3);
    else if (m.sample_rate === 2) continue;
    else if (m.sample_rate === 3) say({ type: 'error', id: m.id, error: { message: 'refused' } });
    else if (m.sample_rate === 4) setTimeout(() => say({ type: 'end', id: m.id, text: 'slow' }), 300);
    else say({ type: 'end', id: m.id, text: 'heard ' + heard.get(m.id) + ' ' + (m.keywords ?? '-').replaceAll('\\n', '|') });
  }
}
`;

/** A zip with each file deflated, as the engine's release is. */
export function makeZip(files: Record<string, string | Buffer>, method: 0 | 8 = 8): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(Buffer.byteLength(name), 26);
    // An extra field only here, as real archivers write one of another length.
    local.writeUInt16LE(4, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(Buffer.byteLength(name), 28);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, Buffer.from(name));
    const parts = [local, Buffer.from(name), Buffer.alloc(4), data];
    locals.push(...parts);
    offset += parts.reduce((sum, part) => sum + part.length, 0);
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

/** A mono 16-bit WAV. */
export function makeWav(samples: Int16Array, sampleRate = 16_000): Uint8Array {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.byteLength, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]);
}
