import WebSocket from 'ws';
import type {
  ControlTransport,
  TransportScreen,
  ExportedLayout,
  ExportedLayoutNode,
  FrameMeta,
  PaneStream,
  PaneStreamHandlers,
  TransportPane,
  TransportWorkspace,
} from './transport-types';
import { formatTail } from '../rex/format-tail';
import { rexClient, rexWebSocket } from '../rex/rex-client';
import { paneRefOf, splitPaneRef } from '../rex/rex-ids';
import { currentStatus, rexBackend, type ProcessInfo, type SessionView, type ViewLayout, windowBlocks } from './rex';
import { TerminalMirror } from '../terminal-mirror/mirror';
import { loadVt } from '../terminal-mirror/vt';

/**
 * The control session's transport on Rex: a Rex session is a
 * `TransportWorkspace`, a window a tab, and a block a `TransportPane` whose
 * `pane_id` is the backend's pane ref.
 */

const SHELL = { flavor: 'com.superlogical.terminal.shell' };

async function sessions(): Promise<Array<{ session_id: string; label: string }>> {
  const res = await rexClient.call<{ sessions?: Array<{ session_id: string; label: string }> }>('session.list');
  return res.sessions ?? [];
}

const view = (sessionId: string) => rexClient.call<SessionView>('session.view', { session_id: sessionId });

async function sessionOfWindow(windowId: string): Promise<string | null> {
  for (const s of await sessions()) {
    const v = await view(s.session_id).catch(() => null);
    if (v?.windows?.some((w) => w.window_id === windowId)) return s.session_id;
  }
  return null;
}

async function panesOf(sessionId: string): Promise<TransportPane[]> {
  const v = await view(sessionId);
  const active = v.windows?.find((w) => w.window_id === v.active_window_id) ?? v.windows?.[0];
  const out: TransportPane[] = [];
  for (const w of v.windows ?? []) {
    for (const blockId of windowBlocks(w)) {
      const [proc, status] = await Promise.all([
        rexClient.blockCall<ProcessInfo>(sessionId, blockId, 'process').catch(() => null),
        rexClient.blockCall<{ records?: Array<{ state?: string; updated_at?: string }> }>(sessionId, blockId, 'program_status').catch(() => null),
      ]);
      const state = currentStatus(status?.records ?? [])?.state;
      out.push({
        pane_id: paneRefOf(sessionId, blockId),
        workspace_id: sessionId,
        tab_id: w.window_id,
        terminal_id: blockId,
        cwd: proc?.child?.cwd ?? '',
        foreground_cwd: proc?.foreground?.cwd,
        focused: w === active && w.focused_block_id === blockId,
        agent_status: (state ?? 'unknown') as TransportPane['agent_status'],
        revision: 0,
      });
    }
  }
  return out;
}

function toExportedLayout(sessionId: string, n: ViewLayout | undefined): ExportedLayoutNode | null {
  if (!n) return null;
  if (n.block_id) return { type: 'pane', pane_id: paneRefOf(sessionId, n.block_id) };
  const s = n.split;
  const first = toExportedLayout(sessionId, s?.before);
  const second = toExportedLayout(sessionId, s?.after);
  if (!first || !second) return first ?? second;
  return {
    type: 'split',
    split_id: s?.split_id,
    direction: s?.direction === 'vertical' ? 'down' : 'right',
    ratio: s?.ratio ?? 0.5,
    first,
    second,
  };
}

/**
 * The copy of each streamed block's terminal, by pane ref. A screen read is
 * answered from it while it is ready, and from Rex otherwise: before the
 * snapshot has arrived, for a block nobody streams, and for a snapshot this
 * build cannot read.
 */
const mirrors = new Map<string, TerminalMirror>();

function readyMirror(ref: string): TerminalMirror | null {
  const m = mirrors.get(ref);
  return m?.ready ? m : null;
}

/**
 * One block's output, live: a data connection (`rex.data.terminal.v1`) for
 * the bytes, and the control connection for input and size. The connection
 * opens with a snapshot of the terminal, which with the output after it keeps
 * the block's `TerminalMirror`.
 */
class RexPaneStream implements PaneStream {
  private ws: WebSocket | null = null;
  private exited = false;
  private mirror: TerminalMirror | null = null;

  constructor(
    readonly ref: string,
    size: { cols: number; rows: number } | null,
    private readonly handlers: PaneStreamHandlers,
  ) {
    void this.open(size);
  }

  private get ids() {
    const p = splitPaneRef(this.ref);
    if (!p) throw new Error(`bad pane ref ${this.ref}`);
    return p;
  }

  private async open(size: { cols: number; rows: number } | null): Promise<void> {
    try {
      const { sessionId, blockId } = this.ids;
      await rexClient.attach(sessionId);
      // The owner's size is the one the program gets; another client's is
      // only remembered.
      await rexClient.call('session.own_block', { session_id: sessionId, block_ids: [blockId] }).catch(() => undefined);
      if (size) this.resize(size.cols, size.rows);
      const tk = await rexClient.call<{ ticket: string }>('data.connect', {
        session_id: sessionId,
        block_id: blockId,
        data_ref_id: 'terminal',
        subprotocol: 'rex.data.terminal.v1',
      });
      const vt = await loadVt().catch((err) => {
        console.warn('[rex] terminal mirror unavailable:', err);
        return null;
      });
      if (this.exited) return;
      const mirror = vt ? new TerminalMirror(vt) : null;
      if (mirror) {
        this.mirror = mirror;
        mirrors.set(this.ref, mirror);
      }
      const ws = rexWebSocket('/api/data', ['rex.data.terminal.v1']);
      this.ws = ws;
      let seq = 0;
      ws.on('open', () => ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(tk.ticket, 'base64url')])));
      ws.on('message', (data: Buffer) => {
        let b: Buffer | null = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (mirror) b = mirror.push(b);
        else if ((b[0] === 0x81 && seq === 0) || b.subarray(0, 8).toString('latin1') === 'GHOSTSNP') b = null;
        if (!b || b.length === 0) return;
        const meta: FrameMeta = { full: false, width: 0, height: 0, seq: ++seq };
        this.handlers.onFrame(b, meta);
      });
      ws.on('close', () => this.finish());
      ws.on('error', () => this.finish());
    } catch (err) {
      console.warn('[rex] could not open a pane stream:', err);
      this.finish();
    }
  }

  private finish() {
    if (this.exited) return;
    this.exited = true;
    this.dropMirror();
    this.handlers.onExit();
  }

  private dropMirror() {
    if (!this.mirror) return;
    if (mirrors.get(this.ref) === this.mirror) mirrors.delete(this.ref);
    this.mirror.dispose();
    this.mirror = null;
  }

  async input(data: Buffer): Promise<void> {
    if (this.exited) throw new Error(`pane ${this.ref} stream has closed`);
    const { sessionId, blockId } = this.ids;
    await rexClient.blockCall(sessionId, blockId, 'write', { data: data.toString('utf8') });
  }

  resize(cols: number, rows: number): void {
    if (this.exited) return;
    const { sessionId, blockId } = this.ids;
    rexClient.blockCall(sessionId, blockId, 'resize', { columns: cols, rows }).catch(() => undefined);
  }

  get isAlive(): boolean {
    return !this.exited;
  }

  kill(): void {
    this.exited = true;
    this.dropMirror();
    this.ws?.close();
  }
}

/**
 * `format` with `extra_cursor` is the whole scrollback then the screen, ending
 * with one cursor placement relative to the screen.
 */
export function parseScreen(
  content: string,
  rows: number,
  modes: { screen?: string; modes?: Array<{ number: number; set: boolean; ansi?: boolean }> | null } | null,
): TransportScreen {
  let body = content;
  let x = 0;
  let y = 0;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC is the sequence's introducer
  const cup = /\x1b\[(\d*)(?:;(\d*))?H$/.exec(body);
  if (cup) {
    body = body.slice(0, cup.index);
    y = Math.max(0, Number.parseInt(cup[1] || '1', 10) - 1);
    x = Math.max(0, Number.parseInt(cup[2] || '1', 10) - 1);
  }
  // Rows are joined, not terminated: a trailing break is an empty last row.
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const text = (rows > 0 ? lines.slice(-rows) : lines).join('\n');
  // A terminal whose modes cannot be read is drawn with its cursor: a missing
  // cursor is the failure people notice, an extra one at the prompt is not.
  const dectcem = modes?.modes?.find((m) => m.number === 25 && !m.ansi);
  const paste = modes?.modes?.find((m) => m.number === 2004 && !m.ansi);
  return {
    text,
    cursor: { x, y, visible: dectcem ? dectcem.set : true },
    altScreen: modes?.screen === 'alternate',
    bracketedPaste: paste?.set ?? false,
    rows,
    historyRows: rows > 0 ? Math.max(0, lines.length - rows) : 0,
  };
}

export const rexTransport: ControlTransport = {
  async listWorkspaces(): Promise<TransportWorkspace[]> {
    const list = await sessions();
    return Promise.all(
      list.map(async (s, i) => {
        const v = await view(s.session_id).catch(() => null);
        return {
          workspace_id: s.session_id,
          label: s.label,
          number: i + 1,
          focused: false,
          active_tab_id: v?.active_window_id,
          tab_count: v?.windows?.length ?? 1,
          pane_count: (v?.windows ?? []).reduce((n, w) => n + windowBlocks(w).length, 0),
        };
      }),
    );
  },
  async getWorkspace(workspaceId: string): Promise<TransportWorkspace | null> {
    return (await rexTransport.listWorkspaces()).find((w) => w.workspace_id === workspaceId) ?? null;
  },
  async listPanes(workspaceId?: string): Promise<TransportPane[]> {
    // A failed read must reach the caller: an empty list reads as every pane
    // closed, and the session would be torn down over one slow answer.
    if (workspaceId) return panesOf(workspaceId);
    return (await Promise.all((await sessions()).map((s) => panesOf(s.session_id).catch(() => [])))).flat();
  },
  async getPane(ref: string): Promise<TransportPane | null> {
    const p = splitPaneRef(ref);
    if (!p) return null;
    const pane = (await panesOf(p.sessionId).catch(() => [])).find((x) => x.pane_id === ref);
    if (!pane) return null;
    const mirror = readyMirror(ref)?.screen();
    if (mirror) return { ...pane, scroll: { viewport_rows: mirror.rows, max_offset_from_bottom: mirror.historyRows } as TransportPane['scroll'] };
    const [size, content] = await Promise.all([
      rexClient.blockCall<{ rows?: number }>(p.sessionId, p.blockId, 'size').catch(() => null),
      // text drops the empty rows at the foot of the screen, which would count
      // the history short by that many and leave its top out of reach.
      formatTail(rexClient, p.sessionId, p.blockId, { format: 'vt' }).catch(() => null),
    ]);
    const rows = size?.rows ?? 0;
    // Past a megabyte of scrollback this counts the rows read, not all of
    // them: still far more than a screen, which is all the reader compares.
    const total = (content ?? '').split('\n').length;
    return { ...pane, scroll: { viewport_rows: rows, max_offset_from_bottom: Math.max(0, total - rows) } as TransportPane['scroll'] };
  },
  async exportLayout(ref: string): Promise<ExportedLayout | null> {
    const p = splitPaneRef(ref);
    if (!p) return null;
    const v = await view(p.sessionId).catch(() => null);
    const w = v?.windows?.find((x) => windowBlocks(x).includes(p.blockId));
    const tiled = w?.layers?.find((l) => l.kind === 'tiled') ?? w?.layers?.[0];
    const root = toExportedLayout(p.sessionId, tiled?.layout);
    if (!w || !root) return null;
    return {
      workspace_id: p.sessionId,
      tab_id: w.window_id,
      zoomed: false,
      focused_pane_id: w.focused_block_id ? paneRefOf(p.sessionId, w.focused_block_id) : null,
      root,
    };
  },
  async focusTab(windowId: string): Promise<void> {
    const sessionId = await sessionOfWindow(windowId);
    if (sessionId) await rexClient.call('session.focus_window', { session_id: sessionId, window_id: windowId });
  },
  async createTab(workspaceId: string, focus = true): Promise<string | null> {
    const res = await rexClient.call<{ window_id?: string }>('session.new_window', { session_id: workspaceId, layout: { block: SHELL }, focus });
    return res.window_id ?? null;
  },
  async closeTab(windowId: string): Promise<void> {
    const sessionId = await sessionOfWindow(windowId);
    if (sessionId) await rexClient.call('session.close_window', { session_id: sessionId, window_id: windowId });
  },
  cellScreen(ref) {
    return readyMirror(ref)?.cells() ?? null;
  },
  async read(ref, source, lines) {
    const mirror = source === 'recent_unwrapped' ? null : readyMirror(ref);
    if (!mirror) return rexBackend.read(ref, source, { ansi: true, lines });
    const all = (source === 'visible' ? mirror.screen()?.text : mirror.recent()) ?? '';
    return lines ? all.split('\n').slice(-lines).join('\n') : all;
  },
  async readScreen(ref: string): Promise<TransportScreen | null> {
    const screen = readyMirror(ref)?.screen();
    if (screen) {
      const { text, cursor, altScreen, bracketedPaste, rows, historyRows } = screen;
      return { text, cursor, altScreen, bracketedPaste, rows, historyRows };
    }
    const p = splitPaneRef(ref);
    if (!p) return null;
    const [res, size, modes] = await Promise.all([
      formatTail(rexClient, p.sessionId, p.blockId, { format: 'vt', extra_cursor: true }).catch(() => null),
      rexClient.blockCall<{ rows?: number }>(p.sessionId, p.blockId, 'size').catch(() => null),
      rexClient
        .blockCall<{ screen?: string; modes?: Array<{ number: number; set: boolean; ansi?: boolean }> | null }>(p.sessionId, p.blockId, 'modes')
        .catch(() => null),
    ]);
    if (res === null) return null;
    return parseScreen(res, size?.rows ?? 0, modes);
  },
  sendKeys: (ref, keys) => rexBackend.sendKeys(ref, keys),
  subscribeStructure(onEvent: (workspaceId: string | null) => void, onClose: () => void): () => void {
    const structural = new Set(['block_created', 'block_closed', 'window_created', 'window_closed', 'active_window_changed', 'session_view_changed']);
    const off = rexClient.onEvent((ev) => {
      if (ev.type === 'connection_lost') onClose();
      else if (structural.has(ev.type)) onEvent(ev.sessionId ?? null);
      else if (ev.type === 'block_event' && ev.name === 'child_exited') onEvent(ev.sessionId ?? null);
    });
    rexClient.call('server.version').catch(() => onClose());
    return off;
  },
  refOf: (workspaceId: string, blockId: string) => paneRefOf(workspaceId, blockId),
  paneIdOf: (ref: string) => splitPaneRef(ref)?.blockId ?? null,
  openStream: (ref, size, handlers) => new RexPaneStream(ref, size, handlers),
  async foregroundProcess(ref: string): Promise<string> {
    const p = splitPaneRef(ref);
    if (!p) return '';
    const info = await rexClient.blockCall<ProcessInfo>(p.sessionId, p.blockId, 'process').catch(() => null);
    return info?.foreground?.name ?? '';
  },
  async splitPane(ref: string, direction: 'h' | 'v'): Promise<string | undefined> {
    const p = splitPaneRef(ref);
    if (!p) return undefined;
    const res = await rexClient.call<{ block_ids?: string[] }>('session.new_split', {
      session_id: p.sessionId,
      anchor_id: p.blockId,
      direction: direction === 'h' ? 'horizontal' : 'vertical',
      side: 'after',
      layout: { block: SHELL },
      focus: true,
    });
    const b = res.block_ids?.[0];
    return b ? paneRefOf(p.sessionId, b) : undefined;
  },
  async closePane(ref: string): Promise<void> {
    const p = splitPaneRef(ref);
    if (p) await rexClient.call('block.close', { session_id: p.sessionId, block_id: p.blockId });
  },
  async focusPane(ref: string): Promise<void> {
    const p = splitPaneRef(ref);
    if (p) await rexClient.call('session.focus_block', { session_id: p.sessionId, block_id: p.blockId });
  },
};
