/** A GGUF v3 with the given string keys, one u32 array, one tensor and its data. */
export function makeGguf(strings: Record<string, string>, data: Uint8Array, alignment = 32): Uint8Array {
  const parts: number[] = [];
  const u32 = (v: number) => parts.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const u64 = (v: number) => {
    u32(v);
    u32(0);
  };
  const str = (s: string) => {
    const b = new TextEncoder().encode(s);
    u64(b.length);
    parts.push(...b);
  };
  u32(0x46554747);
  u32(3);
  u64(1);
  u64(Object.keys(strings).length + 1);
  for (const [k, v] of Object.entries(strings)) {
    str(k);
    u32(8);
    str(v);
  }
  str('tokens.ids');
  u32(9);
  u32(4);
  u64(3);
  u32(7);
  u32(8);
  u32(9);
  str('w');
  u32(1);
  u64(data.length);
  u32(0);
  u64(0);
  const header = Uint8Array.from(parts);
  const start = Math.ceil(header.length / alignment) * alignment;
  const out = new Uint8Array(start + data.length);
  out.set(header);
  out.set(data, start);
  return out;
}
