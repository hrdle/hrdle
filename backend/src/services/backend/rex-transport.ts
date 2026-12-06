import WebSocket from 'ws';
import type { FrameMeta, HerdrLayoutExport, HerdrLayoutNode, HerdrPane, HerdrWorkspace, PaneControllerHandlers } from '../herdr-client';
import { rexClient, rexSocketPath } from '../rex/rex-client';
import { paneRefOf, splitPaneRef } from '../rex/rex-ids';
import type { ControlTransport, PaneStream } from './herdr-transport';
import { currentStatus, rexBackend, type ProcessInfo, type SessionView, type ViewLayout, windowBlocks } from './rex';

/**
 * The control session's transport on Rex. The control session still speaks
 * herdr's record shapes, so a Rex session becomes a `HerdrWorkspace`, a window
 * a tab and a block a `HerdrPane` whose `pane_id` is the backend's pane ref.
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

async function panesOf(sessionId: string): Promise<HerdrPane[]> {
  const v = await view(sessionId);
  const active = v.windows?.find((w) => w.window_id === v.active_window_id) ?? v.windows?.[0];
  const out: HerdrPane[] = [];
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
        agent_status: (state ?? 'unknown') as HerdrPane['agent_status'],
        revision: 0,
      });
    }
  }
  return out;
}

function toHerdrLayout(sessionId: string, n: ViewLayout | undefined): HerdrLayoutNode | null {
  if (!n) return null;
  if (n.block_id) return { type: 'pane', pane_id: paneRefOf(sessionId, n.block_id) };
  const s = n.split;
  const first = toHerdrLayout(sessionId, s?.before);
  const second = toHerdrLayout(sessionId, s?.after);
  if (!first || !second) return first ?? second;
  return { type: 'split', direction: s?.direction === 'vertical' ? 'down' : 'right', ratio: s?.ratio ?? 0.5, first, second };
}

/**
 * One block's output, live: a data connection (`rex.data.terminal.v1`) for
 * the bytes, and the control connection for input and size. The first message
 * after the handshake is a Ghostty screen snapshot, which nothing here reads -
 * the screen itself comes from `format` reads - so it is dropped.
 */
class RexPaneStream implements PaneStream {
  private ws: WebSocket | null = null;
  private exited = false;

  constructor(
    readonly herdrPaneId: string,
    size: { cols: number; rows: number } | null,
    private readonly handlers: PaneControllerHandlers,
  ) {
    void this.open(size);
  }

  private get ids() {
    const p = splitPaneRef(this.herdrPaneId);
    if (!p) throw new Error(`bad pane ref ${this.herdrPaneId}`);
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
      if (this.exited) return;
      const ws = new WebSocket(`ws+unix://${rexSocketPath()}:/api/data`, ['rex.data.terminal.v1']);
      this.ws = ws;
      let seq = 0;
      ws.on('open', () => ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(tk.ticket, 'base64url')])));
      ws.on('message', (data: Buffer) => {
        const b = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (b[0] === 0x81 && seq === 0) return; // WELCOME
        if (b.subarray(0, 8).toString('latin1') === 'GHOSTSNP') return;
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
    this.handlers.onExit();
  }

  input(data: Buffer): void {
    if (this.exited) return;
    const { sessionId, blockId } = this.ids;
    rexClient.blockCall(sessionId, blockId, 'write', { data: data.toString('utf8') }).catch(() => undefined);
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
    this.ws?.close();
  }
}

export const rexTransport: ControlTransport = {
  async listWorkspaces(): Promise<HerdrWorkspace[]> {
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
  async getWorkspace(workspaceId: string): Promise<HerdrWorkspace | null> {
    return (await rexTransport.listWorkspaces()).find((w) => w.workspace_id === workspaceId) ?? null;
  },
  async listPanes(workspaceId?: string): Promise<HerdrPane[]> {
    if (workspaceId) return panesOf(workspaceId).catch(() => []);
    return (await Promise.all((await sessions()).map((s) => panesOf(s.session_id).catch(() => [])))).flat();
  },
  async getPane(ref: string): Promise<HerdrPane | null> {
    const p = splitPaneRef(ref);
    if (!p) return null;
    const pane = (await panesOf(p.sessionId).catch(() => [])).find((x) => x.pane_id === ref);
    if (!pane) return null;
    const [size, content] = await Promise.all([
      rexClient.blockCall<{ rows?: number }>(p.sessionId, p.blockId, 'size').catch(() => null),
      rexClient.blockCall<{ content?: string }>(p.sessionId, p.blockId, 'format', { format: 'text' }).catch(() => null),
    ]);
    const rows = size?.rows ?? 0;
    const total = (content?.content ?? '').replace(/\n$/, '').split('\n').length;
    return { ...pane, scroll: { viewport_rows: rows, max_offset_from_bottom: Math.max(0, total - rows) } as HerdrPane['scroll'] };
  },
  async exportLayout(ref: string): Promise<HerdrLayoutExport | null> {
    const p = splitPaneRef(ref);
    if (!p) return null;
    const v = await view(p.sessionId).catch(() => null);
    const w = v?.windows?.find((x) => windowBlocks(x).includes(p.blockId));
    const tiled = w?.layers?.find((l) => l.kind === 'tiled') ?? w?.layers?.[0];
    const root = toHerdrLayout(p.sessionId, tiled?.layout);
    if (!w || !root) return null;
    return {
      workspace_id: p.sessionId,
      tab_id: w.window_id,
      zoomed: false,
      focused_pane_id: w.focused_block_id ? paneRefOf(p.sessionId, w.focused_block_id) : null,
      root,
    };
  },
  async focusTab(tabId: string): Promise<void> {
    const sessionId = await sessionOfWindow(tabId);
    if (sessionId) await rexClient.call('session.focus_window', { session_id: sessionId, window_id: tabId });
  },
  async createTab(workspaceId: string, focus = true): Promise<string | null> {
    const res = await rexClient.call<{ window_id?: string }>('session.new_window', { session_id: workspaceId, layout: { block: SHELL }, focus });
    return res.window_id ?? null;
  },
  async closeTab(tabId: string): Promise<void> {
    const sessionId = await sessionOfWindow(tabId);
    if (sessionId) await rexClient.call('session.close_window', { session_id: sessionId, window_id: tabId });
  },
  read: (ref, source, lines) => rexBackend.read(ref, source, { ansi: true, lines }),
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
  refOf: (workspaceId: string, paneId: string) => paneRefOf(workspaceId, paneId),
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
