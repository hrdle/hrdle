import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDENTITY } from '../../../../shared/identity';
import { backend } from '../../services/backend';
import { rexBackend } from '../../services/backend/rex';
import { sessions } from '../sessions';

describe('POST /sessions', () => {
  let dir: string;
  const savedDataDir = process.env[IDENTITY.dataDirEnv];
  const create = spyOn(backend, 'createSession');
  const list = spyOn(backend, 'listSessions');
  const prompt = spyOn(backend, 'prompt');
  const waitForAgent = spyOn(rexBackend, 'waitForAgent');
  const spies = [create, list, prompt, waitForAgent];

  const post = (body: unknown) =>
    sessions.request('/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'create-session-'));
    process.env[IDENTITY.dataDirEnv] = join(dir, 'data');
    create.mockImplementation(async () => ({ sessionId: 'session:new', rootPaneId: 'block:root' }));
    list.mockImplementation(async () => []);
    prompt.mockImplementation(async () => 'ok' as const);
    waitForAgent.mockImplementation(async () => ({ ready: true, blocked: false }));
  });

  afterEach(() => {
    for (const s of spies) s.mockClear();
    if (savedDataDir === undefined) delete process.env[IDENTITY.dataDirEnv];
    else process.env[IDENTITY.dataDirEnv] = savedDataDir;
    rmSync(dir, { recursive: true, force: true });
  });

  afterAll(() => {
    for (const s of spies) s.mockRestore();
  });

  test('no agent named starts the default one', async () => {
    const res = await post({ name: 'a', workingDir: dir });
    expect(res.status).toBe(201);
    expect(create).toHaveBeenCalledWith('a', dir, 'command claude');
    expect((await res.json()).agent).toBe('claude');
  });

  test('a plain shell opens in the directory with nothing typed into it', async () => {
    const res = await post({ name: 'a', workingDir: dir, agent: 'shell' });
    expect(res.status).toBe(201);
    expect(create).toHaveBeenCalledWith('a', dir, undefined);
    expect((await res.json()).agent).toBeUndefined();
  });

  test('wait on a plain shell is answered without waiting for an agent', async () => {
    const res = await post({ workingDir: dir, agent: 'shell', wait: true });
    expect(res.status).toBe(201);
    expect(waitForAgent).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.agentReady).toBeUndefined();
    expect(body.agentError).toBeUndefined();
  });

  test('a plain shell with an initial prompt is refused before anything is created', async () => {
    const res = await post({ workingDir: dir, agent: 'shell', initialPrompt: 'rm the old files' });
    expect(res.status).toBe(400);
    expect((await res.json()).details[0].path).toEqual(['initialPrompt']);
    expect(create).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
  });

  test('an agent this server does not know is refused, never opened as a shell', async () => {
    const res = await post({ workingDir: dir, agent: 'nope' });
    expect(res.status).toBe(400);
    expect((await res.json()).details[0].path).toEqual(['agent']);
    expect(create).not.toHaveBeenCalled();
  });

  test('an agent still gets its initial prompt once it is ready', async () => {
    const res = await post({ workingDir: dir, agent: 'codex', initialPrompt: 'hello', wait: true });
    expect((await res.json()).promptSent).toBe(true);
    expect(prompt).toHaveBeenCalledWith('session:new', 'block:root', 'hello');
  });
});
