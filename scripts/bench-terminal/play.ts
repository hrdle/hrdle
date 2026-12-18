// Runs inside a bench block: prints READY, waits for one key, then plays a
// scenario and stays alive so its last screen can still be read.
//
//   bun play.ts <claude|htop|bulk|fullscreen|cjk|ticker>
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const name = process.argv[2] ?? '';

function write(b: Uint8Array | string): Promise<void> {
  return new Promise((resolve) => {
    if (process.stdout.write(b)) resolve();
    else process.stdout.once('drain', () => resolve());
  });
}

async function replay(file: string) {
  const data = readFileSync(file);
  const t0 = performance.now();
  for (let i = 0; i < data.length; ) {
    const t = data.readDoubleLE(i);
    const len = data.readUInt32LE(i + 8);
    const wait = t - (performance.now() - t0);
    if (wait > 1) await Bun.sleep(wait);
    await write(data.subarray(i + 12, i + 12 + len));
    i += 12 + len;
  }
}

/** About 1.5 MB of coloured lines as fast as the terminal takes them: more than Rex's 1 MiB reply. */
async function bulk() {
  for (let i = 0; i < 20_000; i++) {
    await write(`\x1b[3${i % 7 + 1}m${String(i).padStart(6, '0')}\x1b[0m bulk output line with some ordinary text in it, ${i * 7919}\r\n`);
  }
}

/** Every cell of a 120x36 screen repainted 30 times a second for 10s, in the alternate screen. */
async function fullscreen() {
  const cols = 120, rows = 36;
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789#@%&*+=-~日本語漢字';
  await write('\x1b[?1049h\x1b[?25l');
  const t0 = Date.now();
  for (let f = 0; Date.now() - t0 < 10_000; f++) {
    let s = '\x1b[H';
    for (let y = 0; y < rows; y++) {
      let w = 0;
      while (w < cols) {
        const ch = chars[(y * 7 + w * 3 + f) % chars.length];
        const wide = ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
        if (w + wide > cols) { s += ' '; w++; continue; }
        s += `\x1b[38;5;${(y + w + f) % 216 + 16}m${ch}`;
        w += wide;
      }
      if (y < rows - 1) s += '\r\n';
    }
    await write(`${s}\x1b[0m`);
    await Bun.sleep(33);
  }
  await write('\x1b[?25h\x1b[?1049l');
}

/** Mixed-width text: CJK, emoji with ZWJ, flags and skin tones, colours, for about 12s. */
async function cjk() {
  const words = ['日本語の表示テスト', '絵文字🎉🚀✨', '家族👨‍👩‍👧‍👦', '国旗🇯🇵🇺🇸', '肌色👍🏽', '全角ＡＢＣ１２３', '半角ｶﾀｶﾅ', '罫線┌─┐│└┘', '中文测试', '한국어', 'Ünïcödé', 'ascii text'];
  for (let i = 1; i <= 240; i++) {
    let line = `\x1b[${31 + (i % 7)}m${String(i).padStart(4, '0')}\x1b[0m `;
    for (let j = 0; j < 4; j++) line += `${words[(i + j * 5) % words.length]} `;
    await write(`${line}\x1b[1m太字\x1b[0m \x1b[4m下線\x1b[0m\r\n`);
    await Bun.sleep(50);
  }
}

/** A line stamped with the wall clock every 100ms: the bench reads how late each reaches the page. */
async function ticker() {
  for (;;) {
    await write(`TICK ${Date.now()}\r\n`);
    await Bun.sleep(100);
  }
}

const scenarios: Record<string, () => Promise<void>> = { bulk, fullscreen, cjk, ticker };
const rec = path.join(import.meta.dir, 'rec', `${name}.rec`);
const run = scenarios[name] ?? (existsSync(rec) ? () => replay(rec) : null);
if (!run) {
  console.error(`unknown scenario: ${name}`);
  process.exit(2);
}

await write('\x1b[H\x1b[2J\x1b[3JREPLAY-READY\r\n');
process.stdin.setRawMode?.(true);
process.stdin.once('data', async () => {
  process.stdin.pause();
  await write('\x1b[0m\x1b[H\x1b[2J\x1b[3J');
  await run();
  setInterval(() => {}, 1 << 30);
});
