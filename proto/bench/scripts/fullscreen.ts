// Repaints every cell of a 120x36 screen 30 times a second for 10s, in the
// alternate screen: the worst case for a renderer fed raw output.
const cols = 120, rows = 36;
const chars = 'abcdefghijklmnopqrstuvwxyz0123456789#@%&*+=-~日本語漢字';
process.stdout.write('\x1b[?1049h\x1b[?25l');
const t0 = Date.now();
let f = 0;
const timer = setInterval(() => {
  let s = '\x1b[H';
  for (let y = 0; y < rows; y++) {
    let line = '';
    let w = 0;
    while (w < cols) {
      const ch = chars[(y * 7 + w * 3 + f) % chars.length];
      const wide = ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
      if (w + wide > cols) { line += ' '; w++; continue; }
      line += `\x1b[38;5;${(y + w + f) % 216 + 16}m${ch}`;
      w += wide;
    }
    s += line + (y < rows - 1 ? '\r\n' : '');
  }
  process.stdout.write(s + '\x1b[0m');
  f++;
  if (Date.now() - t0 > 10_000) {
    clearInterval(timer);
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  }
}, 33);
