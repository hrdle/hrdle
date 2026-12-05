import { describe, expect, test } from 'bun:test';
import { imageMediaType, splitNativeImageNotes } from '../hermes-image-hints';

describe('splitNativeImageNotes', () => {
  test('takes the trailing image hints and screenshots off the words', () => {
    const content =
      'ここで固まりました\n\n[Image attached at: /home/m0a/.hermes/cache/documents/native-inputs/ab/upload_x.png]\n[screenshot]';
    expect(splitNativeImageNotes(content)).toEqual({
      text: 'ここで固まりました',
      paths: ['/home/m0a/.hermes/cache/documents/native-inputs/ab/upload_x.png'],
      names: [],
    });
  });

  test('keeps one path per attached-at line, in order', () => {
    const content = 'two images\n\n[Image attached at: /a.png]\n[Image attached at: /b.jpg]\n[screenshot]\n[screenshot]';
    expect(splitNativeImageNotes(content).paths).toEqual(['/a.png', '/b.jpg']);
  });

  test('reads a client-sent image name off its own leading line', () => {
    const content = '[User attached image: 1796403350890-8ee9.jpg]\n\nlook at this';
    expect(splitNativeImageNotes(content)).toEqual({
      text: 'look at this',
      paths: [],
      names: ['1796403350890-8ee9.jpg'],
    });
  });

  test('a turn that was only images comes back with empty words', () => {
    const content = '[Image attached at: /a.png]\n[screenshot]';
    expect(splitNativeImageNotes(content)).toEqual({ text: '', paths: ['/a.png'], names: [] });
  });

  test('leaves a prompt with no image notes exactly as it was', () => {
    expect(splitNativeImageNotes('just words')).toEqual({ text: 'just words', paths: [], names: [] });
  });

  test('does not claim a [screenshot] the person typed with no path hint', () => {
    const content = 'I literally typed\n[screenshot]';
    expect(splitNativeImageNotes(content)).toEqual({ text: content, paths: [], names: [] });
  });
});

describe('imageMediaType', () => {
  test('maps the extensions Hermes writes, ignoring case', () => {
    expect(imageMediaType('/a/b.PNG')).toBe('image/png');
    expect(imageMediaType('/a/b.jpeg')).toBe('image/jpeg');
    expect(imageMediaType('/a/b.jpg')).toBe('image/jpeg');
    expect(imageMediaType('/a/b.webp')).toBe('image/webp');
    expect(imageMediaType('/a/b.gif')).toBe('image/gif');
  });

  test('is undefined for anything that is not an image it serves', () => {
    expect(imageMediaType('/etc/passwd')).toBeUndefined();
    expect(imageMediaType('/a/b.svg')).toBeUndefined();
    expect(imageMediaType('/a/noextension')).toBeUndefined();
  });
});
