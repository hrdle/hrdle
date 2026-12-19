/**
 * Rewriting one string in a GGUF file's metadata. A new value of another
 * length moves everything after it, so the header is rebuilt and the tensor
 * data, whose offsets are relative to its own aligned start, is copied whole.
 */

const MAGIC = 0x46554747; // "GGUF", little-endian
const DEFAULT_ALIGNMENT = 32;

const enum ValueType {
  U8 = 0,
  I8 = 1,
  U16 = 2,
  I16 = 3,
  U32 = 4,
  I32 = 5,
  F32 = 6,
  Bool = 7,
  String = 8,
  Array = 9,
  U64 = 10,
  I64 = 11,
  F64 = 12,
}

const FIXED_SIZE: Record<number, number> = {
  [ValueType.U8]: 1,
  [ValueType.I8]: 1,
  [ValueType.Bool]: 1,
  [ValueType.U16]: 2,
  [ValueType.I16]: 2,
  [ValueType.U32]: 4,
  [ValueType.I32]: 4,
  [ValueType.F32]: 4,
  [ValueType.U64]: 8,
  [ValueType.I64]: 8,
  [ValueType.F64]: 8,
};

class Reader {
  at = 0;
  private readonly view: DataView;
  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  u32() {
    const v = this.view.getUint32(this.at, true);
    this.at += 4;
    return v;
  }
  u64() {
    const v = this.view.getBigUint64(this.at, true);
    this.at += 8;
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('gguf: count out of range');
    return Number(v);
  }
  string() {
    const len = this.u64();
    const s = new TextDecoder().decode(this.buf.subarray(this.at, this.at + len));
    this.at += len;
    return s;
  }
  skipValue(type: number): void {
    if (type === ValueType.String) {
      // Read first: `this.at += this.u64()` would add to the offset from before the length.
      const len = this.u64();
      this.at += len;
      return;
    }
    if (type === ValueType.Array) {
      const inner = this.u32();
      const n = this.u64();
      if (inner in FIXED_SIZE) this.at += FIXED_SIZE[inner] * n;
      else for (let i = 0; i < n; i++) this.skipValue(inner);
      return;
    }
    const size = FIXED_SIZE[type];
    if (size === undefined) throw new Error(`gguf: unknown value type ${type}`);
    this.at += size;
  }
}

function encodeString(s: string): Uint8Array {
  const bytes = new TextEncoder().encode(s);
  const out = new Uint8Array(8 + bytes.length);
  new DataView(out.buffer).setBigUint64(0, BigInt(bytes.length), true);
  out.set(bytes, 8);
  return out;
}

/**
 * The file with the string-valued key `key` set to `value`. Throws when the
 * file is not GGUF v2/v3 or the key is missing or not a string, rather than
 * hand back something that only looks like a model.
 */
export function setGgufString(file: Uint8Array, key: string, value: string): Uint8Array {
  const r = new Reader(file);
  if (r.u32() !== MAGIC) throw new Error('gguf: not a GGUF file');
  const version = r.u32();
  if (version !== 2 && version !== 3) throw new Error(`gguf: unsupported version ${version}`);
  const tensorCount = r.u64();
  const kvCount = r.u64();

  let alignment = DEFAULT_ALIGNMENT;
  let target: { start: number; end: number } | null = null;
  for (let i = 0; i < kvCount; i++) {
    const name = r.string();
    const type = r.u32();
    const valueStart = r.at;
    if (name === 'general.alignment' && type === ValueType.U32) {
      alignment = new DataView(file.buffer, file.byteOffset).getUint32(valueStart, true);
    }
    r.skipValue(type);
    if (name === key) {
      if (type !== ValueType.String) throw new Error(`gguf: ${key} is not a string`);
      target = { start: valueStart, end: r.at };
    }
  }
  if (!target) throw new Error(`gguf: no ${key}`);

  for (let i = 0; i < tensorCount; i++) {
    r.string();
    const dims = r.u32();
    r.at += 8 * dims + 4 + 8;
  }
  const headerEnd = r.at;
  const dataStart = Math.ceil(headerEnd / alignment) * alignment;
  if (dataStart > file.length) throw new Error('gguf: truncated');

  const encoded = encodeString(value);
  const newHeaderEnd = headerEnd - (target.end - target.start) + encoded.length;
  const newDataStart = Math.ceil(newHeaderEnd / alignment) * alignment;
  const out = new Uint8Array(newDataStart + (file.length - dataStart));
  let w = 0;
  out.set(file.subarray(0, target.start), w);
  w += target.start;
  out.set(encoded, w);
  w += encoded.length;
  out.set(file.subarray(target.end, headerEnd), w);
  out.set(file.subarray(dataStart), newDataStart);
  return out;
}

/** The string value of `key`, or null; for checking what a file says. */
export function readGgufString(file: Uint8Array, key: string): string | null {
  const r = new Reader(file);
  if (r.u32() !== MAGIC) return null;
  r.u32();
  r.u64();
  const kvCount = r.u64();
  for (let i = 0; i < kvCount; i++) {
    const name = r.string();
    const type = r.u32();
    if (name === key && type === ValueType.String) return r.string();
    r.skipValue(type);
  }
  return null;
}
