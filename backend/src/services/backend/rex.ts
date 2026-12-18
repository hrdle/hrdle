import { AGENT_PROVIDERS, agentResumeCommand, type AgentProvider, type BlockArea, type WindowInfo } from '../../../../shared/types';
import { markdownPreview, oneLine } from '../../../../shared/markdown-text';
import { formatTail } from '../rex/format-tail';
import { RexCallError, rexClient, type RexClient } from '../rex/rex-client';
import {
  agentOfApp,
  agentOfProgram,
  claudeSessionIdOfPid,
  finishedAtOf,
  paneRefOf,
  sessionIdInCommand,
  splitPaneRef,
  stateOfStatus,
  uuidV7Time,
} from '../rex/rex-ids';
import { programStatusOf, type ProgramStatus } from '../rex/program-status';
import { keyBytes } from '../rex/rex-keys';
import { readSakanaTrust } from '../pane-readers/sakana';
import { readSettled } from '../layout-gate';
import { sakanaProjectOf } from '../sakana';
import { promptWithImages } from '../sakana-images';
import { asksForRating } from '../antigravity-screen';
import {
  BackendError,
  type AgentPane,
  type AgentStatus,
  type SessionInfo,
  type SessionPane,
  type TerminalBackend,
} from './types';

/**
 * The terminal backend on a Rex server: a session is a Rex session, a tab is
 * a window, a pane is a terminal block. What herdr worked out for itself -
 * which agent runs in a pane, its state, its conversation id - comes here
 * from the agents' own reports (program status, OSC 7501, and resume records,
 * OSC 7577), and from the file Claude Code keeps per process.
 */

const LIST_TTL_MS = 2000;
const KEY_GAP_MS = 40;
// Claude Code takes input arriving in one burst as a paste: a submit written
// right behind the text is read as a newline in it.
const SUBMIT_GAP_MS = 150;
const IMAGE_PASTE_SETTLE_MS = 400;
const RATING_SETTLE_MS = 500;

interface ViewBlock {
  block_id: string;
  label?: string;
  creator_name?: string;
}

export interface ViewLayout {
  block_id?: string;
  split?: { split_id?: string; direction?: 'horizontal' | 'vertical'; ratio?: number; before?: ViewLayout; after?: ViewLayout };
}

export interface ViewWindow {
  window_id: string;
  label?: string;
  focused_block_id?: string;
  layers?: Array<{ kind?: string; layout?: ViewLayout; blocks?: ViewBlock[] }>;
}

export interface SessionView {
  session_id: string;
  label: string;
  active_window_id?: string;
  windows?: ViewWindow[];
}

interface StatusRecord {
  id?: string;
  state?: string;
  kind?: string;
  app?: string;
  effective_app?: string;
  msg?: string;
  title?: string;
  updated_at?: string;
  owner?: { pid?: number; name?: string };
}

interface ResumeRecord {
  program?: string;
  command?: string[];
  cwd?: string;
  chosen?: boolean;
  owner?: { pid?: number };
}

export interface ProcessInfo {
  foreground?: { name?: string; cwd?: string; pid?: number };
  child?: { name?: string; cwd?: string; pid?: number };
  /** What the foreground process was started from, up to the block's own. */
  ancestors?: Array<{ pid?: number }>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The blocks of a window in layout order (left to right, top to bottom). */
export function windowBlocks(w: ViewWindow): string[] {
  const out: string[] = [];
  const walk = (n?: ViewLayout) => {
    if (!n) return;
    if (n.block_id) out.push(n.block_id);
    walk(n.split?.before);
    walk(n.split?.after);
  };
  for (const layer of w.layers ?? []) {
    const before = out.length;
    walk(layer.layout);
    // A floating layer has blocks but may have no tiled layout.
    if (out.length === before) for (const b of layer.blocks ?? []) out.push(b.block_id);
  }
  return out;
}

/** Where each block of a split window sits; empty when the window is not split. */
export function windowAreas(w: ViewWindow): Map<string, BlockArea> {
  const out = new Map<string, BlockArea>();
  const walk = (n: ViewLayout | undefined, area: BlockArea) => {
    if (!n) return;
    if (n.block_id) out.set(n.block_id, area);
    const s = n.split;
    if (!s) return;
    if (!s.before || !s.after) {
      walk(s.before ?? s.after, area);
      return;
    }
    const ratio = Math.min(1, Math.max(0, s.ratio ?? 0.5));
    if (s.direction === 'vertical') {
      const h = area.h * ratio;
      walk(s.before, { ...area, h });
      walk(s.after, { ...area, y: area.y + h, h: area.h - h });
    } else {
      const width = area.w * ratio;
      walk(s.before, { ...area, w: width });
      walk(s.after, { ...area, x: area.x + width, w: area.w - width });
    }
  };
  for (const layer of w.layers ?? []) {
    // A floating block covers the split rather than taking a place in it, and
    // Rex asks for a kind a client does not know to be drawn as floating.
    if (layer.kind && layer.kind !== 'tiled') continue;
    walk(layer.layout, { x: 0, y: 0, w: 1, h: 1 });
  }
  if (out.size < 2) return new Map();
  const round = (v: number) => Math.round(v * 1000) / 1000;
  for (const [id, a] of out) out.set(id, { x: round(a.x), y: round(a.y), w: round(a.w), h: round(a.h) });
  return out;
}

/** The record that describes the pane now: the most recently updated one. */
export function currentStatus(records: StatusRecord[]): StatusRecord | undefined {
  return records
    .slice()
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))[0];
}

/**
 * What a blocked agent says it waits for, when its report carries a line.
 * Claude Code opens its own with what the person is to do (`answer: Which?`,
 * `approve Bash: ls`), which a waiting state shown beside it already says.
 * What it wants approved is a command, so it is not read as Markdown: that
 * would drop the `||` and the `*` the person is deciding about.
 */
export function askingOf(agent: AgentProvider | undefined, record: StatusRecord | undefined): string | undefined {
  if (!agent || agentStatusOf(record) !== 'blocked') return undefined;
  const msg = record?.msg ?? '';
  if (agent === 'claude' && msg.startsWith('approve ')) return oneLine(msg.slice('approve '.length)) || undefined;
  return markdownPreview(agent === 'claude' ? msg.replace(/^answer: /, '') : msg) || undefined;
}

export function agentStatusOf(record: StatusRecord | undefined): AgentStatus | undefined {
  const s = stateOfStatus(record);
  if (s === 'idle' || s === 'working' || s === 'blocked' || s === 'done') return s;
  return s ? 'unknown' : undefined;
}

/** The agent's own conversation id, from whichever report carries one. */
export function agentSessionIdOf(
  agent: AgentProvider | undefined,
  status: StatusRecord | undefined,
  resume: ResumeRecord[],
  claudeIdOfPid: (pid: number) => string | null = claudeSessionIdOfPid,
): string | undefined {
  if (!agent) return undefined;
  if (agent === 'claude' && status?.owner?.pid) {
    const id = claudeIdOfPid(status.owner.pid);
    if (id) return id;
  }
  if (agent === 'opencode' && status?.id?.startsWith('ses_')) return status.id;
  const chosen = resume.find((r) => r.chosen) ?? resume[resume.length - 1];
  if (chosen?.command && agentOfProgram(chosen.program ?? chosen.command[0]) === agent) {
    return sessionIdInCommand(chosen.command) ?? undefined;
  }
  return undefined;
}

/**
 * The directory a pane works in, or '' when nothing says. Codex makes its
 * process unreadable to everyone else, so Rex has no cwd for it and neither
 * does /proc; the resume record of that same process names the directory. The
 * shell the agent was typed into is asked after it, because an agent can be
 * started for another directory than the shell's.
 */
export function panePath(proc: ProcessInfo | null, resume: ResumeRecord[]): string {
  const fg = proc?.foreground ?? proc?.child;
  if (fg?.cwd) return fg.cwd;
  const own = fg?.pid ? resume.filter((r) => r.owner?.pid === fg.pid && r.cwd) : [];
  return (own.find((r) => r.chosen) ?? own[own.length - 1])?.cwd || proc?.child?.cwd || '';
}

const PROGRAM_STATUS_ORDER: Array<ProgramStatus['status']> = ['blocked', 'working', 'done', 'idle'];

/** The program status a session with no agent is known by. */
function leadProgramStatus(panes: SessionPane[]): ProgramStatus | undefined {
  const statuses = panes.flatMap((p) => (p.programStatus ? [p.programStatus] : []));
  return statuses.sort((a, b) => PROGRAM_STATUS_ORDER.indexOf(a.status) - PROGRAM_STATUS_ORDER.indexOf(b.status))[0];
}

export class RexBackend implements TerminalBackend {
  readonly kind = 'rex' as const;
  private cache: { at: number; data: SessionInfo[] } | null = null;
  private inflight: Promise<SessionInfo[]> | null = null;
  private generation = 0;

  constructor(private readonly rex: RexClient = rexClient) {}

  async ping() {
    try {
      const v = await this.rex.call<{ rex_version?: string; api_revision?: number }>('server.version');
      return { version: v.rex_version, protocol: v.api_revision };
    } catch {
      return null;
    }
  }

  private async resolve(sessionId: string): Promise<string | null> {
    const sessions = await this.listSessions();
    if (sessions.some((s) => s.id === sessionId)) return sessionId;
    const named = sessions.filter((s) => s.name === sessionId);
    return named.length === 1 ? (named[0].instanceId ?? null) : null;
  }

  async paneRef(sessionId: string, blockId: string) {
    const sid = await this.resolve(sessionId);
    return sid && blockId.startsWith('block:') ? paneRefOf(sid, blockId) : null;
  }

  paneRefIn(backendSessionId: string, blockId: string) {
    return paneRefOf(backendSessionId, blockId);
  }

  async read(ref: string, source: 'visible' | 'recent' | 'recent_unwrapped', options: { lines?: number; ansi?: boolean } = {}) {
    const p = splitPaneRef(ref);
    if (!p) return null;
    try {
      const [res, size] = await Promise.all([
        formatTail(this.rex, p.sessionId, p.blockId, {
          format: options.ansi ? 'vt' : 'text',
          trim: !options.ansi,
          unwrap: source === 'recent_unwrapped',
        }),
        source === 'visible' ? this.rex.blockCall<{ rows?: number }>(p.sessionId, p.blockId, 'size') : null,
      ]);
      // The content is the whole scrollback then the screen; the screen is its last rows.
      // vt keeps every row and ends without a break, so a trailing break is an
      // empty last row; text drops trailing empty rows and may end with one.
      const normalized = res.replace(/\r\n/g, '\n');
      const lines = (options.ansi ? normalized : normalized.replace(/\n$/, '')).split('\n');
      const keep = source === 'visible' ? (size?.rows ?? lines.length) : (options.lines ?? lines.length);
      let text = lines.slice(-keep).join('\n');
      if (source === 'visible' && options.lines) text = text.split('\n').slice(-options.lines).join('\n');
      return text;
    } catch {
      return null;
    }
  }

  async sendKeys(ref: string, keys: string[]) {
    const p = splitPaneRef(ref);
    if (!p) throw new BackendError(`bad pane ref ${ref}`, 'not_found');
    for (const [i, key] of keys.entries()) {
      const bytes = keyBytes(key);
      if (bytes === null) throw new BackendError(`unknown key ${key}`, 'bad_request');
      if (i > 0) await sleep(KEY_GAP_MS);
      await this.rex.blockCall(p.sessionId, p.blockId, 'write', { data: bytes });
    }
  }

  async paneDetails(ref: string) {
    const p = splitPaneRef(ref);
    if (!p) return null;
    try {
      const info = await this.rex.blockCall<ProcessInfo>(p.sessionId, p.blockId, 'process');
      const cwd = (info.foreground ?? info.child)?.cwd;
      if (cwd) return { cwd };
      const session = (await this.listSessions()).find((s) => s.id === p.sessionId);
      return { cwd: session?.blocks?.find((b) => b.blockId === p.blockId)?.path || undefined };
    } catch {
      return null;
    }
  }

  async agentPanes(): Promise<AgentPane[]> {
    const sessions = await this.listSessions();
    const out: AgentPane[] = [];
    for (const s of sessions) {
      for (const p of s.blocks ?? []) {
        if (p.agent && s.instanceId) out.push({ ref: this.paneRefIn(s.instanceId, p.blockId), agent: p.agent, status: p.agentStatus });
      }
    }
    return out;
  }

  listSessions(): Promise<SessionInfo[]> {
    if (this.cache && Date.now() - this.cache.at < LIST_TTL_MS) return Promise.resolve(this.cache.data);
    if (this.inflight) return this.inflight;
    // A build begun before a change describes the world before it: it still
    // answers its own callers, but neither caches nor serves anyone after.
    const generation = this.generation;
    const build: Promise<SessionInfo[]> = readSettled(() => this.buildList())
      .then((data) => {
        if (generation === this.generation) this.cache = { at: Date.now(), data };
        return data;
      })
      .finally(() => {
        if (this.inflight === build) this.inflight = null;
      });
    this.inflight = build;
    return build;
  }

  invalidate() {
    this.cache = null;
    this.inflight = null;
    this.generation++;
  }

  private async describePane(rexSessionId: string, blockId: string, focused: boolean, windowId: string): Promise<SessionPane> {
    const call = <T>(method: string) => this.rex.blockCall<T>(rexSessionId, blockId, method).catch(() => null);
    const [proc, status, resume] = await Promise.all([
      call<ProcessInfo>('process'),
      call<{ records?: StatusRecord[] }>('program_status'),
      call<{ records?: ResumeRecord[] }>('program_resume_records'),
    ]);
    const record = currentStatus(status?.records ?? []);
    const fg = proc?.foreground ?? proc?.child;
    const base = { blockId, path: panePath(proc, resume?.records ?? []), isActive: focused, windowId, pid: fg?.pid };
    // Sakana Code asks whether to trust a directory before it reports anything,
    // so the pane would pass for a shell, or for the Sakana that ran there last.
    if (fg?.name === 'sakana' && fg.pid !== record?.owner?.pid) {
      const screen = await this.read(paneRefOf(rexSessionId, blockId), 'recent_unwrapped', { lines: 20 });
      if (screen && readSakanaTrust(screen.split('\n'))) {
        return { ...base, command: 'sakana', agent: 'sakana', agentStatus: 'blocked' };
      }
    }
    const agent = agentOfApp(record?.effective_app ?? record?.app);
    if (agent === 'antigravity') {
      // Antigravity leaves its last report behind when it exits, and so does its
      // resume record: both count only while the process that made them runs.
      const pid = record?.owner?.pid;
      const running = [proc?.foreground, proc?.child, ...(proc?.ancestors ?? [])].some((p) => p?.pid === pid);
      if (!running) return { ...base, command: fg?.name ?? '' };
      const own = (resume?.records ?? []).filter((r) => r.owner?.pid === pid);
      return {
        ...base,
        command: agent,
        agent,
        agentSessionId: agentSessionIdOf(agent, record, own),
        agentStatus: agentStatusOf(record),
        finishedAt: finishedAtOf(agentStatusOf(record), record),
        asking: askingOf(agent, record),
      };
    }
    const program = agent ? undefined : programStatusOf(status?.records ?? [], proc);
    return {
      ...base,
      command: agent ?? fg?.name ?? '',
      agent,
      agentSessionId: agentSessionIdOf(agent, record, resume?.records ?? []),
      agentStatus: agent ? agentStatusOf(record) : undefined,
      finishedAt: agent ? finishedAtOf(agentStatusOf(record), record) : program?.finishedAt,
      asking: askingOf(agent, record),
      ...(agent ? {} : { programStatus: program }),
    };
  }

  private async buildList(): Promise<SessionInfo[]> {
    const { sessions = [] } = await this.rex.call<{ sessions?: Array<{ session_id: string; label: string }> }>('session.list');
    const listed = await Promise.all(
      sessions.map(async (s): Promise<SessionInfo | null> => {
        // A session closed between the list and its view must not fail the
        // whole list; it is left out, as it will be from the next one.
        const view = await this.rex.call<SessionView>('session.view', { session_id: s.session_id }).catch(() => null);
        if (!view) return null;
        const windows = view.windows ?? [];
        const activeWindow = windows.find((w) => w.window_id === view.active_window_id) ?? windows[0];
        const blocks = (
          await Promise.all(
            windows.map((w) => {
              const areas = windowAreas(w);
              return Promise.all(
                windowBlocks(w).map(async (b) => ({
                  ...(await this.describePane(s.session_id, b, w === activeWindow && w.focused_block_id === b, w.window_id)),
                  area: areas.get(b),
                })),
              );
            }),
          )
        ).flat();
        const shown = activeWindow ? blocks.filter((p) => p.windowId === activeWindow.window_id) : blocks;
        const agentPane = shown.find((p) => p.isActive && p.agent) ?? shown.find((p) => p.agent);
        // A Codex that has no conversation yet has no resume record either; the
        // session's other panes are the best evidence of where it is.
        const currentPath = agentPane?.path || [...shown, ...blocks].find((p) => p.path)?.path;
        for (const p of blocks) p.path ||= currentPath ?? '';
        const windowList: WindowInfo[] = windows.map((w, i) => ({
          id: w.window_id,
          label: w.label && !/^Window [0-9a-f]{8}$/.test(w.label) ? w.label : String(i + 1),
          blockCount: windowBlocks(w).length,
          active: w === activeWindow,
        }));
        return {
          id: s.session_id,
          name: s.label,
          instanceId: s.session_id,
          createdAt: (uuidV7Time(s.session_id) ?? new Date(0)).toISOString(),
          currentCommand: agentPane?.agent ?? shown[0]?.command,
          agent: agentPane?.agent,
          currentPath,
          blocks,
          agentSessionId: agentPane?.agentSessionId,
          agentStatus: shown.some((p) => p.agentStatus === 'blocked') ? 'blocked' : agentPane?.agentStatus,
          programStatus: agentPane ? undefined : leadProgramStatus(shown),
          windows: windowList.length > 1 ? windowList : undefined,
          activeWindowId: activeWindow ? activeWindow.window_id : undefined,
        };
      }),
    );
    return listed.filter((s): s is SessionInfo => s !== null);
  }

  async sessionExists(sessionId: string) {
    return (await this.resolve(sessionId)) !== null;
  }

  async addressStatus(sessionId: string): Promise<'ok' | 'ambiguous' | 'missing'> {
    try {
      if (await this.resolve(sessionId)) return 'ok';
      const named = (await this.listSessions()).filter((s) => s.name === sessionId);
      return named.length > 1 ? 'ambiguous' : 'missing';
    } catch {
      return 'missing';
    }
  }

  agentCommand(agent: AgentProvider, sessionId?: string): string {
    let cmd = sessionId ? agentResumeCommand(agent, sessionId) : AGENT_PROVIDERS[agent].command;
    // Codex keeps `--no-daemon` in the resume command it reports, and Rex's
    // rule keeps it on a restart (REX_TRUST_LUA): one Codex per pane, never a
    // daemon shared between panes.
    if (agent === 'codex') cmd = cmd.replace(/^codex\b/, 'codex --no-daemon');
    // `command` skips the shell's aliases: `pi` is pnpm's in oh-my-zsh.
    return `command ${cmd}`;
  }

  async createSession(name: string, cwd?: string, agentCommand?: string) {
    const block: Record<string, unknown> = { flavor: 'com.superlogical.terminal.shell' };
    const options: Record<string, unknown> = {};
    if (cwd) options.cwd = cwd;
    // Typed into the shell rather than run as the block's program, so that
    // quitting the agent leaves the shell, as it does in any terminal.
    if (agentCommand) options.initial_input = `${agentCommand}\r`;
    if (Object.keys(options).length) block.options = options;
    const res = await this.rex.call<{ session_id: string; initial_windows?: Array<{ block_ids?: string[] }> }>('session.create', {
      label: name,
      initial_windows: [{ layout: { block } }],
    });
    this.invalidate();
    const root = res.initial_windows?.[0]?.block_ids?.[0];
    return { sessionId: res.session_id, rootPaneId: root };
  }

  async renameSession(sessionId: string, name: string) {
    const sid = await this.resolve(sessionId);
    if (!sid) throw new BackendError(`no session ${sessionId}`, 'not_found');
    await this.rex.call('session.set_label', { session_id: sid, label: name });
    this.invalidate();
    return sid;
  }

  async moveSession(sessionId: string, index: number) {
    const sid = await this.resolve(sessionId);
    if (!sid) return false;
    const others = (await this.listSessions()).filter((s) => s.instanceId !== sid);
    const before = others[Math.max(0, index)]?.instanceId;
    await this.rex.call('session.move', before ? { session_id: sid, before_session_id: before } : { session_id: sid });
    this.invalidate();
    return true;
  }

  async closeSession(sessionId: string) {
    const sid = await this.resolve(sessionId);
    if (!sid) return;
    await this.rex.call('session.destroy', { session_id: sid });
    this.invalidate();
  }

  async prompt(sessionId: string, blockId: string, text: string, images: string[] = []): Promise<'ok' | 'missing' | 'no-agent'> {
    const ref = await this.paneRef(sessionId, blockId);
    const p = ref ? splitPaneRef(ref) : null;
    if (!p) return 'missing';
    const session = (await this.listSessions()).find((s) => s.instanceId === p.sessionId);
    const pane = session?.blocks?.find((x) => x.blockId === blockId);
    if (!pane) return 'missing';
    if (!pane.agent) return 'no-agent';
    if (pane.agentStatus === 'blocked') throw new BackendError('the agent is waiting on a question', 'agent_blocked');
    const write = (data: string) => this.rex.blockCall(p.sessionId, p.blockId, 'write', { data });
    if (pane.agent === 'sakana' && images.length > 0) {
      const project = (pane.agentSessionId && (await sakanaProjectOf(pane.agentSessionId))) || pane.path;
      text = promptWithImages(project, text, images);
      images = [];
    }
    if (pane.agent === 'antigravity' && asksForRating((await this.read(paneRefOf(p.sessionId, p.blockId), 'visible')) ?? '')) {
      await write('0');
      await sleep(RATING_SETTLE_MS);
    }
    for (const image of images) {
      await write(`\x1b[200~${image}\x1b[201~`);
      await sleep(IMAGE_PASTE_SETTLE_MS);
    }
    await write(`\x1b[200~${images.length ? ` ${text}` : text}\x1b[201~`);
    await sleep(SUBMIT_GAP_MS);
    await write('\r');
    return 'ok';
  }

  /**
   * Wait until the agent in a pane first reports a state: its own report is
   * what says its input is drawn. `blocked` means it opened on a question
   * (a folder trust prompt), so a prompt must not be typed over it.
   */
  async waitForAgent(sessionId: string, blockId: string, timeoutMs = 60_000): Promise<{ ready: boolean; blocked: boolean }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      this.invalidate();
      const pane = (await this.listSessions()).find((s) => s.id === sessionId)?.blocks?.find((p) => p.blockId === blockId);
      if (pane?.agentStatus === 'blocked') return { ready: true, blocked: true };
      if (pane?.agent && pane.agentStatus && pane.agentStatus !== 'unknown') return { ready: true, blocked: false };
      await sleep(500);
    }
    return { ready: false, blocked: false };
  }

  async pressKeys(sessionId: string, blockId: string, keys: string[]): Promise<'ok' | 'missing'> {
    const ref = await this.paneRef(sessionId, blockId);
    if (!ref) return 'missing';
    await this.sendKeys(ref, keys);
    return 'ok';
  }

  onPanesChanged(listener: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fire = () => {
      this.invalidate();
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        listener();
      }, 150);
    };
    const relevant = new Set([
      'session_created',
      'session_destroyed',
      'session_moved',
      'session_label_changed',
      'session_view_changed',
      'block_created',
      'block_closed',
      'connection_lost',
      'connection_restored',
    ]);
    const blockEvents = new Set(['program_status_changed', 'program_status_removed', 'program_resume_changed', 'process_changed', 'child_exited']);
    const off = this.rex.onEvent((ev) => {
      if (relevant.has(ev.type) || (ev.type === 'block_event' && ev.name && blockEvents.has(ev.name))) fire();
    });
    // Opening the connection is what starts the events.
    this.rex.call('server.version').catch((err: unknown) => {
      if (!(err instanceof RexCallError)) console.warn('[rex] could not reach the server:', err);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }
}

export const rexBackend = new RexBackend();
