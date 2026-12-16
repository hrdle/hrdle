import { describe, expect, test } from 'bun:test';
import { markdownPreview } from '../../../../shared/markdown-text';

describe('markdownPreview', () => {
  test('reads markdown as a sentence', () => {
    expect(markdownPreview('## Done\n\n- **[水分記録](/spaces/water/)** を直しました。\n- `bun test` は通っています')).toBe(
      'Done 水分記録 を直しました。 bun test は通っています',
    );
  });

  test('inline backticks around a fence marker are code, not a fence', () => {
    expect(markdownPreview('チャットに ```` ```card ```` のブロックを書けば出せます。\n\n```card\n<style>.x{}</style>\n```')).toBe(
      'チャットに ```card のブロックを書けば出せます。',
    );
  });

  test('drops a card and code listings whole', () => {
    expect(markdownPreview('8 件待っています。\n\n```card\n<div>x</div>\n```\n\n以上です。')).toBe('8 件待っています。 以上です。');
  });

  test('a link keeps its words, and one cut off by the length limit too', () => {
    expect(markdownPreview('**[本番サイトを開く](https://a.example/)** - [低画質で確認](https://b.example/pa...')).toBe(
      '本番サイトを開く - 低画質で確認…',
    );
    expect(markdownPreview('直しました。**重要な変...')).toBe('直しました。重要な変...');
  });

  test('marks inside a word or a code span are characters', () => {
    expect(markdownPreview('session_list_item と `__init__` と 2*3*4 を *見直し* ました')).toBe(
      'session_list_item と __init__ と 2*3*4 を 見直し ました',
    );
  });

  test('a table and a rule leave no dashes', () => {
    expect(markdownPreview('結果\n\n---\n\n| 名前 | 数 |\n|---|:---:|\n| りんご | 3 |')).toBe('結果 名前 数 りんご 3');
  });

  test('is shortened to the length asked for', () => {
    expect(markdownPreview('あ'.repeat(20), 10)).toBe(`${'あ'.repeat(9)}…`);
  });

  test('a run of hyphens before words is judged at once', () => {
    const started = performance.now();
    expect(markdownPreview(`${'-'.repeat(3000)} Test output`, 4000)).toEndWith('Test output');
    expect(performance.now() - started).toBeLessThan(200);
  });
});
