import { describe, expect, test } from 'bun:test';
import { describeTurn } from '../notify';

describe('describeTurn', () => {
  test('names the kind of work from the tools, then quotes the answer', () => {
    expect(describeTurn(['write_file'], 'Wrote it.')).toBe('Edited files: Wrote it.');
    expect(describeTurn(['terminal'], 'The directory has one file.')).toBe('Ran a command: The directory has one file.');
    expect(describeTurn([], 'ok')).toBe('Done');
  });
});
