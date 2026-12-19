import { describe, expect, it } from 'bun:test';
import {
  MAX_READING,
  type Complete,
  type CompletionRequest,
  buildPrompt,
  convertReading,
  moreCandidates,
  passesSelfTest,
} from '../../../../../shared/kana-kanji';

describe('buildPrompt', () => {
  it('gives the reading in katakana, after the last 40 characters as context', () => {
    expect(buildPrompt('きょう', '')).toBe('\uee00キョウ\uee01');
    const long = 'あ'.repeat(50);
    expect(buildPrompt('は', long)).toBe(`\uee02${'あ'.repeat(40)}\uee00ハ\uee01`);
  });
});

describe('convertReading', () => {
  it('cuts the answer at the next input marker', async () => {
    const complete: Complete = async () => ({ text: '今日\uee00余計' });
    expect(await convertReading(complete, 'きょう', '')).toEqual(['今日']);
  });

  it('answers nothing for an empty completion', async () => {
    const complete: Complete = async () => ({ text: '  ' });
    expect(await convertReading(complete, 'きょう', '')).toEqual([]);
  });
});

describe('a reading too long to convert', () => {
  it('asks the model nothing and leaves the kana first', async () => {
    let calls = 0;
    const complete = async () => {
      calls++;
      return { text: '' };
    };
    const reading = 'あ'.repeat(MAX_READING + 1);
    expect(await convertReading(complete, reading, '')).toEqual([]);
    expect(await moreCandidates(complete, reading, '')).toEqual([]);
    expect(calls).toBe(0);
  });
});

describe('moreCandidates', () => {
  it('continues from each close alternative, closest first', async () => {
    const asked: CompletionRequest[] = [];
    const complete: Complete = async (req) => {
      asked.push(req);
      if (req.logprobs) {
        return {
          text: '今日は',
          steps: [
            {
              token: '今',
              logprob: -0.4,
              top_logprobs: [
                { token: '今', logprob: -0.4 },
                { token: '京', logprob: -3.1 },
                { token: 'き', logprob: -2.3 },
                { token: '遠', logprob: -9 },
              ],
            },
            { token: '日', logprob: 0, top_logprobs: [{ token: '日', logprob: 0 }] },
            { token: 'は', logprob: 0 },
          ],
        };
      }
      return { text: req.prompt.endsWith('き') ? 'ょうは' : 'は' };
    };
    expect(await moreCandidates(complete, 'きょうは', '')).toEqual(['今日は', 'きょうは', '京は']);
    expect(asked).toHaveLength(3);
  });
});

describe('passesSelfTest', () => {
  it('passes only on the expected text', async () => {
    expect(await passesSelfTest(async () => ({ text: '今日はいい天気ですね' }))).toBe(true);
    expect(await passesSelfTest(async () => ({ text: '京はいい天気ですね' }))).toBe(false);
  });
});
