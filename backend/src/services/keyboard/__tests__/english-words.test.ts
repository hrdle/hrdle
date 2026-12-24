import { afterEach, describe, expect, it } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EnglishWordHistory, WordCounter, openingOf, wordsOf } from '../english-words';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function count(...prompts: string[]): string[] {
  const counter = new WordCounter();
  for (const [i, p] of prompts.entries()) counter.add(p, i);
  return counter.words();
}

describe('wordsOf', () => {
  it('takes words out of Japanese with their capitals and marks', () => {
    expect(wordsOf('GitHubのNOTES.mdとab12-osを見て。')).toEqual(['GitHub', 'NOTES.md', 'ab12-os']);
  });

  it('leaves out URLs, paths and addresses, whatever touches them', () => {
    expect(wordsOf('https://example.com/a/b?c=dを見て、src/app/main.tsと~/notesとme@example.comはpushしない')).toEqual(['push']);
  });

  it('leaves out a Latin passage but not a short line', () => {
    expect(wordsOf('ここを直して\nerror: the module could not be found in this folder\nretry later')).toEqual(['retry', 'later']);
  });

  it('leaves out keys, hashes and single letters', () => {
    expect(wordsOf('sk4f9a2b8c1dとdeadbeef123とaとIPv6')).toEqual(['IPv6']);
  });
});

describe('openingOf', () => {
  it('is three words, or fewer up to a colon', () => {
    expect(openingOf('The user said: 直して')).toBe('The user said');
    expect(openingOf('Status changed: 完了')).toBe('Status changed:');
    expect(openingOf('git push して')).toBe('');
    expect(openingOf('https://example.com を見て')).toBe('');
    expect(openingOf('直して the user said')).toBe('');
  });
});

describe('WordCounter', () => {
  it('orders by use, then by the last use, in the commonest spelling', () => {
    expect(count('github を見て', 'GitHub に出す', 'GitHub の設定', 'push して', 'merge して', 'merge する', 'push する')).toEqual([
      'GitHub',
      'push',
      'merge',
    ]);
  });

  it('counts a word once per prompt, and not one in a single prompt', () => {
    expect(count('build build build して')).toEqual([]);
  });

  it('ignores messages between agents, commands and the same wording again', () => {
    expect(
      count('[main] review して', '[main] review する', '<note>review', '/review main', '/review dev', 'issue 12 を見て', 'issue 13 を見て'),
    ).toEqual([]);
  });

  it('leaves out an opening a program puts before the words, and keeps the words', () => {
    const said = Array.from({ length: 12 }, (_, i) => `The user said: ${'あ'.repeat(i + 1)}をdeployして`);
    expect(count('user の画面', 'user の一覧', ...said)).toEqual(['deploy', 'user']);
    expect(count(...said.slice(0, 5))).toContain('said');
  });

  it('ignores what a paste stood for', () => {
    expect(count('[Pasted text #1 +20 lines] deploy して', 'これ [Image #2] deploy する')).toEqual(['deploy']);
  });
});

describe('EnglishWordHistory', () => {
  const line = (display: string, timestamp = 1) => `${JSON.stringify({ display, timestamp })}\n`;
  function history(text?: string) {
    const dir = mkdtempSync(join(tmpdir(), 'kbd-words-'));
    dirs.push(dir);
    const path = join(dir, 'history.jsonl');
    if (text !== undefined) writeFileSync(path, text);
    return { path, words: new EnglishWordHistory(path) };
  }

  it('is empty without a history', async () => {
    expect(await history().words.words()).toEqual([]);
  });

  it('adds what was sent since, once a line is whole', async () => {
    const { path, words } = history(line('push して') + line('push する'));
    expect(await words.words()).toEqual(['push']);
    const added = line('merge して', 2) + line('merge する', 2);
    appendFileSync(path, added.slice(0, -5));
    expect(await words.words()).toEqual(['push']);
    appendFileSync(path, added.slice(-5));
    expect(await words.words()).toEqual(['merge', 'push']);
  });

  it('starts over when the file is a shorter one', async () => {
    const { path, words } = history(line('push して') + line('push する') + line('長い文をここに足しておく'));
    await words.words();
    writeFileSync(path, line('tag して') + line('tag する'));
    expect(await words.words()).toEqual(['tag']);
  });

  it('gets past a line longer than it reads at once', async () => {
    const { words } = history(line('x'.repeat(2_500_000)) + 'not json\n' + line('push して') + line('push する'));
    expect(await words.words()).toEqual(['push']);
  });
});
