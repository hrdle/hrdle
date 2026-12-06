/**
 * herdr's key names as the bytes a terminal sends for them. Rex has no
 * named-key method for a client that does not own the block, so keys are
 * written as input like any other.
 */
const NAMED: Record<string, string> = {
  esc: '\x1b',
  escape: '\x1b',
  enter: '\r',
  return: '\r',
  tab: '\t',
  'shift+tab': '\x1b[Z',
  backspace: '\x7f',
  space: ' ',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  home: '\x1b[H',
  end: '\x1b[F',
  pageup: '\x1b[5~',
  pagedown: '\x1b[6~',
  delete: '\x1b[3~',
  // Kitty keyboard protocol form: Claude Code reads it as a newline in its
  // input rather than a submit.
  'ctrl+enter': '\x1b[13;5u',
};

/** The bytes for one key name, or null when it is not one this knows. */
export function keyBytes(key: string): string | null {
  const k = key.toLowerCase();
  if (k in NAMED) return NAMED[k];
  const ctrl = /^ctrl\+([a-z])$/.exec(k);
  if (ctrl) return String.fromCharCode(ctrl[1].charCodeAt(0) - 96);
  // A single printable character is itself.
  if ([...key].length === 1) return key;
  return null;
}
