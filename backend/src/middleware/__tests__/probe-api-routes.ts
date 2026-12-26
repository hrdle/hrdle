/**
 * Run by `api-auth.test.ts` in a process of its own: loads the real `index.ts`,
 * asks every `/api` route it registered for an answer without a token, and
 * prints what came back as one line of JSON.
 *
 * `index.ts` starts the server as it loads, so it is stopped at the first
 * program it runs, which is after the last route.
 */

import { Hono } from 'hono';
import { apiAuthMiddleware } from '../api-auth';

export interface ProbedRoute {
  method: string;
  path: string;
  /** Whether a request with no token got past the password check. */
  open: boolean;
}

export interface Probe {
  /** False when the load stopped before the static files, the last thing registered. */
  complete: boolean;
  /** Registered before the password check, so not covered by it, as `METHOD /path`. */
  uncovered: string[];
  /** Everything under `/api` registered after it, middleware included. */
  routes: ProbedRoute[];
  /** Status of the real handler, for the routes named on the command line as `METHOD /path`. */
  answers: Record<string, number>;
  unknown: { withoutToken: number };
}

const REACHED = 299;

// The class `index.ts` constructs inherits `route` from Hono's base class.
const base = Object.getPrototypeOf(Hono.prototype) as { route: (path: string, sub: Hono) => Hono };
const mount = base.route;
let app: Hono | null = null;
base.route = function (this: Hono, path: string, sub: Hono) {
  if (path === '/api/auth') app = this;
  return mount.call(this, path, sub);
};

const asked = process.argv.splice(2);
Bun.spawnSync = (() => {
  throw new Error('stop here');
}) as unknown as typeof Bun.spawnSync;
console.log = () => {};
const stopped = await import('../../index').catch((err: unknown) => err);
// index.ts logs an uncaught error and stays up; here one has to end the process.
process.removeAllListeners('uncaughtException');
process.removeAllListeners('unhandledRejection');
if ((stopped as Error)?.message !== 'stop here') throw stopped;
if (!app) throw new Error('index.ts mounted nothing at /api/auth');
const real: Hono = app;

const concrete = (path: string) => path.replace(/:\w+(\{[^}]*\})?\??/g, 'x').replace(/\*/g, 'x');
const request = (target: Hono, method: string, path: string) =>
  target.fetch(new Request(`http://localhost${concrete(path)}`, { method }));

const guard = real.routes.findIndex((r) => r.handler === apiAuthMiddleware);
if (guard < 0) throw new Error('index.ts does not register apiAuthMiddleware');
const covered = real.routes.slice(guard + 1).filter((r) => /^\/api(\/|$)/.test(r.path));

// The same registrations in the same order, with every handler after the
// password check replaced: a route found open must not run.
const reached = () => new Response(null, { status: REACHED });
const inert = new Hono();
inert.on(real.routes[guard].method, real.routes[guard].path, apiAuthMiddleware);
for (const { method, path } of covered) inert.on(method, path, reached);

const routes = new Map<string, ProbedRoute>();
for (const { method, path } of covered) {
  const alone = new Hono().on(method, path, reached);
  for (const verb of method === 'ALL' ? ['GET', 'POST'] : [method]) {
    // A 401 for a URL the route does not match would say nothing about it.
    if ((await request(alone, verb, path)).status !== REACHED) {
      throw new Error(`${concrete(path)} does not match ${path}: teach concrete() a value for it`);
    }
    const { status } = await request(inert, verb, path);
    if (status !== REACHED && status !== 401) throw new Error(`${verb} ${path} answered ${status}`);
    routes.set(`${verb} ${path}`, { method: verb, path, open: status === REACHED });
  }
}

const answers: Probe['answers'] = {};
for (const name of asked) {
  const [method, path] = name.split(' ');
  answers[name] = (await request(real, method, path)).status;
}

const probe: Probe = {
  complete: real.routes.some((r) => r.method === 'GET' && r.path === '/*'),
  uncovered: real.routes.slice(0, guard).map((r) => `${r.method} ${r.path}`),
  routes: [...routes.values()],
  answers,
  unknown: { withoutToken: (await request(inert, 'POST', '/api/no-such-route')).status },
};
process.stdout.write(`${JSON.stringify(probe)}\n`);
process.exit(0);
