import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import * as herdrPaths from '../../commands/herdr-paths';
import { backend } from '../../services/backend';
import type { SessionInfo } from '../../services/backend';
import * as mainSettings from '../../services/main-settings';
import { ensureMain, mainWorkspaceIdIn, resumeWait } from '../../services/main-workspace';
import { rexClient } from '../../services/rex/rex-client';
import * as sessionInput from '../../services/session-input';
import { claudeCodeService } from '../../services/session-list';
import * as projectPath from '../../utils/claude-project-path';
import { conversationRoutes } from '../conversations';
import { sessions as sessionRoutes } from '../sessions';

// Never created: nothing here writes the main's folder.
const FOLDER = join(homedir(), `main-resume-race-${process.pid}`, 'main');
const ELSEWHERE = '/srv/other';

interface FakeSession {
  id: string;
  name: string;
  path: string;
  /** Undefined until Claude Code has come up and reported it. */
  reported?: string;
}

/** The Rex server and the `claude` processes on it. */
class World {
  sessions: FakeSession[] = [];
  /** Every conversation a `claude` was started on, with the session it is in. */
  opened: Array<{ conversation: string; session: string }> = [];
  bootMs = 60;
  createMs = 20;
  latest = '';
  failNextWrite = false;
  hangNextCreate = false;
  /** Ends what `hangNextCreate` holds, as a failure. */
  endHang = () => {};
  /** How long the shell takes to run the `cd`. */
  cdMs = 0;
  created = 0;
  failNextSend = false;
  neverReport = false;
  private count = 0;

  list(): SessionInfo[] {
    return this.sessions.map((s) => ({
      id: s.id,
      instanceId: s.id,
      name: s.name,
      createdAt: new Date(0).toISOString(),
      currentPath: s.path,
      agent: s.reported ? 'claude' : undefined,
      agentSessionId: s.reported,
      blocks: [
        {
          blockId: `block:${s.id}`,
          command: s.reported ? 'claude' : 'zsh',
          path: s.path,
          agent: s.reported ? 'claude' : undefined,
          agentSessionId: s.reported,
          isActive: true,
        },
      ],
    }));
  }

  async create(name: string, cwd?: string) {
    if (this.hangNextCreate) {
      this.hangNextCreate = false;
      await new Promise((_, reject) => {
        this.endHang = () => reject(new Error('gone'));
      });
    }
    await Bun.sleep(this.createMs);
    this.created++;
    const id = `session:${++this.count}`;
    this.sessions.push({ id, name, path: cwd ?? homedir() });
    return { sessionId: id, rootPaneId: `block:${id}` };
  }

  type(sessionId: string, command: string) {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (!s) throw new Error('no such session');
    const cd = /^cd '?([^' ]+)'? && /.exec(command);
    if (cd) setTimeout(() => {
      s.path = cd[1];
    }, this.cdMs);
    const conversation = / (?:-r|--resume) '?([\w-]+)/.exec(command)?.[1] ?? (command.includes('--continue') ? this.latest : 'new');
    this.opened.push({ conversation, session: sessionId });
    if (this.neverReport) return;
    setTimeout(() => {
      s.reported = conversation;
    }, this.bootMs);
  }

  sessionsOn(conversation: string) {
    return this.opened.filter((o) => o.conversation === conversation).map((o) => o.session);
  }
}

let world: World;
let transcripts: string;
let clock = Date.now();
const spies: Array<{ mockRestore(): void }> = [];

function post(path: string, body: unknown) {
  const routes = path.startsWith('/conversations') ? conversationRoutes : sessionRoutes;
  return routes.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function resume(conversation: string, projectPath = FOLDER) {
  const res = await post(`/conversations/${conversation}/resume`, { projectPath, agent: 'claude' });
  return { status: res.status, body: (await res.json()) as { sessionId?: string; alreadyOpen?: boolean } };
}

const repair = () => ensureMain({ startIfIdle: false, prepareFolder: false });

beforeAll(async () => {
  transcripts = await mkdtemp(join(tmpdir(), 'main-resume-race-'));
  let settings: mainSettings.MainSettings = { enabled: true, folder: FOLDER };
  spies.push(
    spyOn(mainSettings, 'mainAvailable').mockReturnValue(true),
    spyOn(mainSettings, 'loadMainSettings').mockImplementation(async () => settings),
    spyOn(mainSettings, 'updateMainSettings').mockImplementation(async (update) => {
      settings = update(settings);
      return settings;
    }),
    spyOn(herdrPaths, 'herdrIsRunning').mockResolvedValue(false),
    spyOn(projectPath, 'claudeProjectDirName').mockImplementation(() =>
      relative(join(homedir(), '.claude', 'projects'), transcripts),
    ),
    spyOn(claudeCodeService, 'resolveSessionCwd').mockResolvedValue(null),
    spyOn(backend, 'listSessions').mockImplementation(async () => world.list()),
    spyOn(backend, 'invalidate').mockImplementation(() => {}),
    spyOn(backend, 'createSession').mockImplementation((name, cwd) => world.create(name, cwd)),
    spyOn(backend, 'closeSession').mockImplementation(async (id) => {
      world.sessions = world.sessions.filter((s) => s.id !== id);
    }),
    spyOn(backend, 'moveSession').mockResolvedValue(true),
    spyOn(rexClient, 'blockCall').mockImplementation((async (sessionId: string, _block: string, _method: string, args?: { data?: string }) => {
      if (world.failNextWrite) {
        world.failNextWrite = false;
        throw new Error('write refused');
      }
      world.type(sessionId, (args?.data ?? '').trim());
    }) as typeof rexClient.blockCall),
    spyOn(sessionInput, 'sendTextToSession').mockImplementation(async (sessionId, text) => {
      await Bun.sleep(10);
      if (world.failNextSend) {
        world.failNextSend = false;
        throw new Error('send refused');
      }
      world.type(sessionId, text);
      return `block:${sessionId}`;
    }),
  );
});

afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await rm(transcripts, { recursive: true, force: true });
});

let now: { mockRestore(): void };

const shippedWait = resumeWait.ms;

beforeEach(async () => {
  resumeWait.ms = 700;
  world = new World();
  world.latest = crypto.randomUUID();
  await writeFile(join(transcripts, `${world.latest}.jsonl`), '{}\n');
  // Each test starts well after the last one's repairs and starts have lapsed.
  clock += 3_600_000;
  const offset = clock - performance.now();
  now = spyOn(Date, 'now').mockImplementation(() => Math.round(performance.now() + offset));
});

afterEach(async () => {
  world.endHang();
  now.mockRestore();
  resumeWait.ms = shippedWait;
  await rm(join(transcripts, `${world.latest}.jsonl`));
});

describe('resuming the main while it is being made again', () => {
  test('a running main is answered with, and nothing is started', async () => {
    world.sessions = [{ id: 'session:main', name: 'main', path: FOLDER, reported: world.latest }];
    const { body } = await resume(world.latest);
    expect(body).toMatchObject({ sessionId: 'session:main', alreadyOpen: true });
    expect(world.opened).toEqual([]);
  });

  test('a resume before the repair becomes the main', async () => {
    const { body } = await resume(world.latest);
    await repair();
    expect(world.sessionsOn(world.latest)).toEqual([body.sessionId as string]);
    expect(world.sessions.map((s) => s.id)).toEqual([body.sessionId as string]);
  });

  for (const delay of [0, 10, 25, 40, 70, 150]) {
    test(`a resume ${delay}ms into the repair gets the main it makes`, async () => {
      const repaired = repair();
      await Bun.sleep(delay);
      const { status, body } = await resume(world.latest);
      const main = await repaired;
      expect(status).toBe(200);
      expect(world.sessionsOn(world.latest)).toEqual([main?.workspaceId as string]);
      expect(body).toMatchObject({ sessionId: main?.workspaceId, alreadyOpen: true });
    });

    test(`a repair ${delay}ms into a resume takes the session resumed`, async () => {
      const resumed = resume(world.latest);
      await Bun.sleep(delay);
      const main = await ensureMain({ startIfIdle: true, prepareFolder: false });
      const { body } = await resumed;
      expect(world.sessionsOn(world.latest)).toEqual([body.sessionId as string]);
      expect(main?.workspaceId).toBe(body.sessionId as string);
      expect(world.sessions.length).toBe(1);
    });
  }

  test('the repair a list build starts is seen too', async () => {
    expect(await mainWorkspaceIdIn([])).toBeUndefined();
    const { body } = await resume(world.latest);
    expect(world.sessionsOn(world.latest)).toEqual([body.sessionId as string]);
  });

  test('an earlier conversation of the main opens beside the main', async () => {
    const earlier = crypto.randomUUID();
    const repaired = repair();
    await Bun.sleep(10);
    const { body } = await resume(earlier);
    const main = await repaired;
    expect(world.sessionsOn(world.latest)).toEqual([main?.workspaceId as string]);
    expect(world.sessionsOn(earlier)).toEqual([body.sessionId as string]);
    expect(body.sessionId).not.toBe(main?.workspaceId as string);
  });

  test('the resume answers before the browser gives up at 10 seconds', () => {
    expect(shippedWait).toBeLessThanOrEqual(8_000);
  });

  test('a main that has not reported by the end of the wait is still the answer', async () => {
    world.neverReport = true;
    const main = await repair();
    const { body } = await resume(world.latest);
    expect(body).toMatchObject({ sessionId: main?.workspaceId, alreadyOpen: true });
    expect(world.sessionsOn(world.latest).length).toBe(1);
  });

  test('a conversation elsewhere is resumed at once, whatever the repair does', async () => {
    world.createMs = 300;
    const other = crypto.randomUUID();
    const repaired = repair();
    await Bun.sleep(10);
    world.createMs = 0;
    const started = performance.now();
    const { body } = await resume(other, ELSEWHERE);
    expect(performance.now() - started).toBeLessThan(60);
    expect(world.sessionsOn(other)).toEqual([body.sessionId as string]);
    expect((await repaired)?.workspaceId).not.toBe(body.sessionId);
  });

  test('a resume typed into an idle session of the folder does not open what the main is opening', async () => {
    world.sessions = [{ id: 'session:idle', name: 'main', path: FOLDER }];
    const started = ensureMain({ startIfIdle: true, prepareFolder: false });
    await Bun.sleep(5);
    world.sessions.push({ id: 'session:beside', name: 'beside', path: FOLDER });
    const res = await post('/session:beside/resume', { sessionId: world.latest, agent: 'claude' });
    const main = await started;
    expect(await res.json()).toMatchObject({ sessionId: main?.workspaceId, alreadyOpen: true });
    expect(world.sessionsOn(world.latest)).toEqual([main?.workspaceId as string]);
  });

  test('a server start during a resume into an idle session types nothing more', async () => {
    world.sessions = [{ id: 'session:idle', name: 'main', path: FOLDER }];
    const res = await post('/session:idle/resume', { sessionId: world.latest, agent: 'claude' });
    expect(res.status).toBe(200);
    await ensureMain({ startIfIdle: true, prepareFolder: false });
    expect(world.sessionsOn(world.latest)).toEqual(['session:idle']);
  });

  test('a main that was quit right after it came up is not answered with', async () => {
    const main = await repair();
    await Bun.sleep(world.bootMs + 20);
    await mainWorkspaceIdIn(world.list());
    for (const s of world.sessions) s.reported = undefined;
    const { body } = await resume(world.latest);
    expect(body.sessionId).not.toBe(main?.workspaceId as string);
    expect(body.alreadyOpen).toBeUndefined();
  });

  test('a repair overtaken while it was stuck starts nothing when it wakes', async () => {
    world.createMs = 1_000;
    const repaired = repair();
    await Bun.sleep(10);
    world.createMs = 0;
    const { body } = await resume(world.latest);
    expect(await repaired).toBeNull();
    expect(world.created).toBe(2);
    expect(world.sessionsOn(world.latest)).toEqual([body.sessionId as string]);
    expect(world.sessions.map((s) => s.id)).toEqual([body.sessionId as string]);
  });

  test('a main answered with is not answered with again once it has quit', async () => {
    const repaired = repair();
    await Bun.sleep(10);
    const first = await resume(world.latest);
    await repaired;
    for (const s of world.sessions) s.reported = undefined;
    const second = await resume(world.latest);
    expect(second.body.sessionId).not.toBe(first.body.sessionId as string);
    expect(world.sessionsOn(world.latest).length).toBe(2);
  });

  test('a resume whose text did not go through can be tried again', async () => {
    world.sessions = [{ id: 'session:idle', name: 'main', path: FOLDER }];
    world.failNextSend = true;
    const body = { sessionId: world.latest, agent: 'claude' };
    expect((await post('/session:idle/resume', body)).status).toBe(500);
    expect((await post('/session:idle/resume', body)).status).toBe(200);
    expect(world.sessionsOn(world.latest)).toEqual(['session:idle']);
  });

  test('a resumed session whose shell has not reached the folder yet is taken as the main', async () => {
    world.cdMs = 400;
    world.bootMs = 600;
    const { body } = await resume(world.latest);
    expect((await repair())?.workspaceId).toBe(body.sessionId as string);
    expect(world.sessionsOn(world.latest)).toEqual([body.sessionId as string]);
  });

  test('a conversation resumed beside the main it waited for gets a name of its own', async () => {
    const repaired = repair();
    await Bun.sleep(10);
    await resume(crypto.randomUUID());
    await repaired;
    expect(world.sessions.map((s) => s.name)).toEqual(['main', 'main-1']);
  });

  test('two conversations resumed during the repair both open', async () => {
    world.neverReport = true;
    await repair();
    const others = [crypto.randomUUID(), crypto.randomUUID()];
    const answers = await Promise.all(others.map((o) => resume(o)));
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(others.map((o) => world.sessionsOn(o).length)).toEqual([1, 1]);
  });

  test('a repair that fails leaves the resume to open the conversation', async () => {
    world.failNextWrite = true;
    const repaired = repair().catch(() => null);
    await Bun.sleep(10);
    const { status, body } = await resume(world.latest);
    await repaired;
    expect(status).toBe(200);
    expect(world.sessionsOn(world.latest)).toEqual([body.sessionId as string]);
  });

  test('a repair that never ends does not hold the resume', async () => {
    world.hangNextCreate = true;
    void repair().catch(() => {});
    await Bun.sleep(10);
    const began = performance.now();
    const { status, body } = await resume(world.latest);
    expect(status).toBe(200);
    expect(performance.now() - began).toBeLessThan(resumeWait.ms + 400);
    expect(world.sessionsOn(world.latest)).toEqual([body.sessionId as string]);
  });
});
