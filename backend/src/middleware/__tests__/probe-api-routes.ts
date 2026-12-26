/**
 * Run by `api-auth.test.ts` in a process of its own: loads the real `index.ts`,
 * asks every `/api` route it registered for an answer without a token, and
 * prints what came back as one line of JSON.
 *
 * `index.ts` starts the server as it loads, so it is stopped at the first
 * program it runs, which is after the last route.
 */

import { Hono } from 'hono';

export interface ProbedRoute {
  method: string;
  path: string;
  /** Whether a request with no token got past the middleware `index.ts` puts on the app. */
  open: boolean;
}

export interface Probe {
  /** False when the load stopped before the static files, the last thing registered. */
  complete: boolean;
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
await import('../../index').catch((err: unknown) => {
  if ((err as Error)?.message !== 'stop here') throw err;
});
if (!app) throw new Error('index.ts mounted nothing at /api/auth');
const real: Hono = app;

const concrete = (path: string) => path.replace(/:\w+(\{[^}]*\})?\??/g, 'x').replace(/\*/g, 'x');
const request = (target: Hono, method: string, path: string) =>
  target.fetch(new Request(`http://localhost${concrete(path)}`, { method }));

// The same registrations in the same order, with every handler of a mounted
// app and every route replaced: a route found open must not run.
const inert = new Hono();
const listed: { method: string; path: string }[] = [];
for (const route of real.routes) {
  const middleware = route.basePath === '/' && route.method === 'ALL';
  inert.on(route.method, route.path, middleware ? route.handler : () => new Response(null, { status: REACHED }));
  if (!middleware && /^\/api(\/|$)/.test(route.path)) listed.push(route);
}

const routes = new Map<string, ProbedRoute>();
for (const { method, path } of listed) {
  for (const verb of method === 'ALL' ? ['GET', 'POST'] : [method]) {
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
  routes: [...routes.values()],
  answers,
  unknown: { withoutToken: (await request(inert, 'POST', '/api/no-such-route')).status },
};
process.stdout.write(`${JSON.stringify(probe)}\n`);
process.exit(0);
