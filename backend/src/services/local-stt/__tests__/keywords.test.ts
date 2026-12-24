import { describe, expect, it } from 'bun:test';
import { parseVocabularyEntry } from '../../../../../shared/stt-vocabulary';
import { localSttKeywords, restoreOrdinaryPhrases, termsWithoutReading } from '../keywords';

const keywords = (...terms: string[]) => localSttKeywords(terms.map(parseVocabularyEntry));

describe('localSttKeywords', () => {
  it('gives each term with its readings', () => {
    const list = keywords('Hrdle=ハードル', 'Tailscale=テイルスケール/テールスケール', '議事録');
    expect(list.slice(0, 3)).toEqual([
      'Hrdle=ハードル',
      'Tailscale=テイルスケール,テールスケール',
      '議事録',
    ]);
  });

  it('adds the names the correction table knows, with how they are heard', () => {
    expect(keywords()).toContain('Claude Code=クロードコード');
    expect(keywords()).toContain('issue=イッシュー,イシュー');
  });

  it('keeps one entry for a name written both ways, the one with a reading', () => {
    expect(keywords('Codex').filter((k) => k.startsWith('Codex'))).toEqual(['Codex=コーデックス']);
    expect(keywords('codex=コデックス').filter((k) => /^codex/i.test(k))).toEqual(['codex=コデックス']);
  });

  it('leaves out the glossary copied into a workspace', () => {
    expect(keywords('リリース', 'コミット', 'Hrdle=ハードル')).not.toContain('リリース');
  });
});

it('names the Latin terms nobody has said how to say', () => {
  expect(termsWithoutReading(['Hrdle', 'Rex=レックス', 'Codex', '議事録'])).toEqual(['Hrdle']);
});

describe('restoreOrdinaryPhrases', () => {
  const list = ['Hrdle=ハードル', 'Rex=レックス', '音声認識'];

  it('takes a name back out of an ordinary phrase', () => {
    expect(restoreOrdinaryPhrases('その目標はちょっとHrdleが高いと思います。', list)).toBe(
      'その目標はちょっとハードルが高いと思います。',
    );
    expect(restoreOrdinaryPhrases('110mHrdleとティラノサウルスRex', list)).toBe(
      '110mハードルとティラノサウルスレックス',
    );
  });

  it('leaves the name itself alone', () => {
    const text = 'Hrdleのリリースの後でRexを再起動して。';
    expect(restoreOrdinaryPhrases(text, list)).toBe(text);
  });

  it('touches nothing in a workspace without that name', () => {
    expect(restoreOrdinaryPhrases('Hrdleが高い', ['Rex=レックス'])).toBe('Hrdleが高い');
  });
});
