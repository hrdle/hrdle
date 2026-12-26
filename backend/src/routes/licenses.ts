import { Hono } from 'hono';
import mozc from '../services/keyboard/mozc/NOTICE.md' with { type: 'text' };
import mozcWords from '../services/keyboard/mozc-words.NOTICE.md' with { type: 'text' };
import ghosttyVt from '../services/terminal-mirror/NOTICE.md' with { type: 'text' };

/**
 * The licenses of what others made and this server embeds, as its own page: they
 * ask to go with the binary, and a link to a repository does not. Public texts,
 * so outside the login.
 */
export const licenses = new Hono();

licenses.get('/', (c) =>
  // Named, because Hono leaves the type off a bare text answer and the browser would guess the charset.
  c.text([mozcWords, mozc, ghosttyVt].join('\n\n'), 200, { 'Content-Type': 'text/plain; charset=utf-8' }),
);
