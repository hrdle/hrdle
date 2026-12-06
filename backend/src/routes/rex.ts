import { Hono } from 'hono';
import { getRexReadiness } from '../services/rex-readiness';

export const rex = new Hono();

/** `{}` when the check could not run, read as unknown rather than as missing. */
rex.get('/readiness', async (c) => c.json((await getRexReadiness()) ?? {}));
