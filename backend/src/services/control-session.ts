/**
 * ControlSession: the live view of one session for the terminal WebSocket.
 * One instance per session. It owns the split tree (see pane-layout.ts),
 * follows the session's active tab, sizes each pane, and holds one stream per
 * pane (see PaneStream) that carries raw input, absolute resizes and rendered
 * frames, which trigger viewport recaptures and are scanned for cursor
 * position and alt-screen state. The backend is reached only through its
 * ControlTransport.
 */

import type { CellScreen } from './terminal-mirror/cells';
import { CTRL_ENTER_INPUT, PANE_ID_PATTERN, type PaneCover, type PaneCursor, type PaneDemand, type PaneModes, type PaneViewport, type TmuxLayoutNode } from '../../../shared/types';
import { coverLayout } from '../../../shared/pane-cover';
import { type ClientPaneDemands, reconcilePaneSizes, resolveTargetSizes } from './pane-sizing';
import type { ControlTransport, PaneStream, TransportPane, TransportScreen } from './backend/transport-types';
import { rexTransport } from './backend/rex-transport';

const transport: ControlTransport = rexTransport;
import { readSettled } from './layout-gate';
import { exportedLayoutToNode, PaneLayoutTree, ptySizes } from './pane-layout';
import { SHELL_NAMES } from '../utils/shell';

const GRACE_PERIOD_MS = 30_000;
const RESIZE_DEBOUNCE_MS = 50;
/** How long a size one row off has to last before it is taken for one. */
const ONE_ROW_HOLD_MS = 300;
// Experimental per-pane smallest-wins override (opt-in via
// HRDLE_PER_CLIENT_SIZING=1). Superseded for the common case by active-client
// sizing (the device being used owns the session size), which fixes the
// dual-view flicker without letterboxing the active device. Kept off by
// default; may be removed once active-client sizing is proven in the field.
const PER_CLIENT_SIZING = process.env.HRDLE_PER_CLIENT_SIZING === '1';
// A client's proposeDimensions and the server's ratio split can disagree by a
// cell or two from rounding; only a demand this many cells smaller than the
// tree slot counts as a real cross-client conflict worth shrinking a pane for.
// Matches the ±3 tolerance the desktop resize path already uses.
const SIZING_TOLERANCE = 3;
// How far back a viewport may scroll: no single read asks for more lines.
const READ_CAP = 1000;

const PANE_ID_RE = PANE_ID_PATTERN;

/**
 * Active-client sizing rule: which client drives the shared session size.
 *
 * The shared size is owned by whichever client is being interacted with, so two
 * devices on one session don't fight over it (that flickered). A client owns the
 * size when it explicitly claims (a tap/focus), when nobody is active yet, when
 * it is already the active client, or when it is the only one that has reported
 * a size. Otherwise its resize is recorded but does not move the shared size.
 */
export function clientOwnsSessionSize(
  activeClientId: string | null,
  clientId: string,
  claim: boolean,
  clientCount: number,
): boolean {
  return claim || activeClientId === null || activeClientId === clientId || clientCount <= 1;
}

// Pane ids come from WS/REST clients and end up inside backend calls
// (via toRef), so reject anything outside the tmux-style `%N`
// shape at the boundary. The WS layer validates the same shape
// (PaneIdSchema) before dispatch; this is the in-process backstop.
export function assertPaneId(blockId: string): void {
  if (typeof blockId !== 'string' || !PANE_ID_RE.test(blockId)) {
    throw new Error(`Invalid pane id: ${JSON.stringify(blockId)}`);
  }
}

/**
 * A client's window in cells, and what it draws over the window's bottom
 * right. The cover belongs to the size, not to the panes: it comes and goes
 * with the client that owns the size.
 */
interface ClientSize {
  cols: number;
  rows: number;
  cover?: PaneCover;
}

export function sameCover(a: PaneCover | undefined, b: PaneCover | undefined): boolean {
  const ra = a && a.rows > 0 ? a : undefined;
  const rb = b && b.rows > 0 ? b : undefined;
  if (!ra || !rb) return !ra && !rb;
  return ra.edge === rb.edge && ra.rows === rb.rows && ra.col0 === rb.col0 && ra.col1 === rb.col1;
}

type LayoutListener = (layout: TmuxLayoutNode, zoomedPaneId: string | null) => void;
type ExitListener = (reason: string) => void;

/** Live terminal state tracked from a pane's frame stream. */
export interface PaneRuntimeState {
  altScreen: boolean;
  cursorX: number; // 0-based
  cursorY: number; // 0-based
  cursorVisible: boolean;
  /** altScreen came from the attach-time heuristic (not an observed 1049
   *  transition). Guessed state is revoked if host scrollback grows — alt
   *  screens never add host history, so growth proves the guess wrong. */
  altGuessed?: boolean;
  /** max_offset_from_bottom at guess time, for the growth check. */
  altGuessBaseline?: number;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes by design.
const CUP_RE = /\x1b\[(\d*)(?:;(\d*))?[Hf]/g;

/**
 * Best-effort initial alt-screen guess for a pane that was already running
 * when we attached. herdr 0.7.x tracks `alternate_screen` internally but
 * doesn't expose it over the socket API, and attach frames repaint cells
 * without re-emitting mode toggles. Heuristic: a non-shell foreground
 * process with zero host scrollback is almost certainly a fullscreen TUI
 * (Claude, vim, htop, less) — alt apps accumulate no host history, while a
 * normal-screen program quickly does. Later frames correct the state on any
 * real transition.
 */
async function guessInitialAltScreen(
  paneRef: string,
  state: PaneRuntimeState,
): Promise<void> {
  try {
    const leader = await transport.foregroundProcess(paneRef);
    if (!leader || SHELL_NAMES.has(leader)) return;
    const pane = await transport.getPane(paneRef);
    if (!pane?.scroll) return;
    const offset = pane.scroll.max_offset_from_bottom;
    // Allow up to one screenful of host scrollback: panes created by the
    // resume/create flows carry a few shell lines (the `cd … && claude -r`
    // echo) from before the agent entered the alt screen. A wrong guess is
    // self-corrected in captureViewport when host scrollback GROWS —
    // alt screens never add host history.
    if (offset <= pane.scroll.viewport_rows) {
      state.altScreen = true;
      state.altGuessed = true;
      state.altGuessBaseline = offset;
    }
  } catch {
    // keep the default (normal screen)
  }
}

/**
 * A pane reports no scroll state until it has a terminal runtime, and a
 * restored pane has none until its agent is resumed — herdr defers that resume
 * until a client attaches with a non-zero size. So "no scroll" is a normal
 * transient state on exactly the panes a subscribe is meant to revive, and
 * refusing to subscribe over it deadlocks: no subscribe → no client size → no
 * resume → still no scroll. Callers must treat a missing scroll as "unknown
 * yet" and fall back to the client's own size.
 */
export function paneViewportRows(pane: Pick<TransportPane, 'scroll'>, fallbackRows: number): number {
  return pane.scroll?.viewport_rows || fallbackRows;
}

/**
 * Update tracked state from one rendered frame.
 *
 * herdr frames are re-renders (not raw PTY passthrough) and always end with
 * explicit cursor placement (CUP) plus a show/hide-cursor toggle, so "last
 * occurrence wins" scanning is sufficient — no VT emulation needed.
 */
export function scanFrameForState(state: PaneRuntimeState, bytes: Buffer): void {
  const s = bytes.toString('latin1');

  // Alt-screen enter/leave (1049/1047/47 variants), last occurrence wins.
  let altPos = -1;
  let altVal = state.altScreen;
  for (const [pat, val] of [
    ['\x1b[?1049h', true],
    ['\x1b[?1049l', false],
    ['\x1b[?1047h', true],
    ['\x1b[?1047l', false],
    ['\x1b[?47h', true],
    ['\x1b[?47l', false],
  ] as Array<[string, boolean]>) {
    const p = s.lastIndexOf(pat);
    if (p > altPos) {
      altPos = p;
      altVal = val;
    }
  }
  if (altPos >= 0) {
    // An observed transition supersedes any attach-time guess.
    state.altGuessed = false;
  }
  state.altScreen = altVal;

  // Cursor visibility, last occurrence wins.
  const show = s.lastIndexOf('\x1b[?25h');
  const hide = s.lastIndexOf('\x1b[?25l');
  if (show >= 0 || hide >= 0) {
    state.cursorVisible = show > hide;
  }

  // Cursor position: the final CUP of the frame is where the cursor rests.
  let last: RegExpExecArray | null = null;
  CUP_RE.lastIndex = 0;
  for (let m = CUP_RE.exec(s); m !== null; m = CUP_RE.exec(s)) {
    last = m;
  }
  if (last) {
    const row = last[1] ? Number.parseInt(last[1], 10) : 1;
    const col = last[2] ? Number.parseInt(last[2], 10) : 1;
    state.cursorY = Math.max(0, row - 1);
    state.cursorX = Math.max(0, col - 1);
  }
}

export class ControlSession {
  private sessionId: string;
  private workspaceId: string | null = null;
  // A herdr workspace holds one or more tabs; Hrdle renders a single tab at a
  // time (its split tree is one tab's geometry). This tracks which tab is live,
  // following herdr's `active_tab_id`. null = pre-init or herdr too old to
  // report tabs, in which case every pane is treated as one flat tab.
  private activeWindowId: string | null = null;
  private tree = new PaneLayoutTree();

  // Client size as reported by the browser (drives pane PTY sizes).
  // Until a real client reports a size (clientSizeKnown), controllers attach
  // WITHOUT resizing so REST-only access never reflows a pane someone else
  // is using at a different geometry.
  private clientSize: ClientSize = { cols: 80, rows: 24 };
  private coverDeclined = false;
  private clientSizeKnown = false;
  private resizeTimer: Timer | null = null;
  private lastClientSize: ClientSize | null = null;
  /** What `resizeTimer` is waiting to take, and whether for being a row off. */
  private pendingSize: { clientId: string; cols: number; rows: number; near: boolean } | null = null;
  // Active-client sizing: the shared session size is owned by whichever client
  // is currently being interacted with (input or an explicit tap claim). Other
  // clients' resizes are recorded here but do NOT move the shared size, so two
  // devices on one session don't fight over it (which flickered). `clientSizes`
  // remembers each client's last reported size so ownership can hand off.
  private clientSizes = new Map<string, ClientSize>();
  private activeClientId: string | null = null;
  // Last known per-pane size: written by applyLayout when we resize, and
  // kept fresh from frame metadata (the renderer's actual geometry).
  private paneSizes = new Map<string, { cols: number; rows: number }>();
  // Started-once gate so concurrent getOrCreate callers all await the same
  // initialization instead of observing a half-started instance.
  private startPromise: Promise<void> | null = null;
  // Controllers (per-pane control streams) are lazy: false until a WS client
  // subscribes or input is sent. Read-only REST access never flips this.
  private controllersEnabled = false;

  // persistent stream per backend pane ref (input + resize + frames)
  private controllers = new Map<string, PaneStream>();
  // live cursor / alt-screen state per tmux pane id, fed by frame scanning
  private runtimeStates = new Map<string, PaneRuntimeState>();
  /** Streams that closed before a single frame, and when to try again. */
  private streamFailures = new Map<string, { count: number; retryAt: number }>();
  private unsubscribeEvents: (() => void) | null = null;

  private globalOutputListeners = new Set<(blockId: string, data: Buffer) => void>();
  private layoutListeners = new Set<LayoutListener>();
  private exitListeners = new Set<ExitListener>();

  private clientCount = 0;
  private graceTimer: Timer | null = null;
  private destroyed = false;
  private clientDeviceTypes = new Map<string, 'mobile' | 'tablet' | 'desktop'>();
  // Per-client reported pane render sizes (see PaneDemand). Keyed by clientId
  // (visitorId), each value keyed by tmux-style pane id. Reconciled into one
  // PTY size per pane. Recorded now; consulted for sizing only once per-client
  // sizing is enabled (kept dormant so this is a no-op change on its own).
  private paneDemands = new Map<string, ClientPaneDemands>();

  // Focused pane (tmux-style id). Initialized from herdr's focused flag,
  // updated by selectPane/splitPane and reconciled against herdr state.
  private activePaneId: string | null = null;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  /** Idempotent start: all callers share one initialization. */
  startOnce(): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = this.start();
    }
    return this.startPromise;
  }

  private async start(): Promise<void> {
    const workspaces = await transport.listWorkspaces();
    const ws = workspaces.find(
      (w) => w.label === this.sessionId || w.workspace_id === this.sessionId,
    );
    if (!ws) {
      throw new Error(`workspace not found for session: ${this.sessionId}`);
    }
    this.workspaceId = ws.workspace_id;
    this.activeWindowId = ws.active_tab_id ?? null;

    const allPanes = await readSettled(() => transport.listPanes(ws.workspace_id));
    const panes = this.filterActiveTab(allPanes);
    const tmuxIds = panes
      .map((p) => transport.paneIdOf(p.pane_id))
      .filter((id): id is string => id !== null);
    await this.hydrateLayout(panes, tmuxIds);

    const focused = panes.find((p) => p.focused);
    this.activePaneId = (focused ? transport.paneIdOf(focused.pane_id) : null) ?? tmuxIds[0] ?? null;

    // No controllers yet: reads (REST viewport, previews) are pure RPC and
    // must not take over / resize panes a human may be using elsewhere.
    // Controllers spawn via enableControllers() when a WS client subscribes
    // or input is sent (writing inherently takes control).
    for (const pane of panes) {
      const tmuxId = transport.paneIdOf(pane.pane_id);
      if (tmuxId) {
        this.paneSizes.set(tmuxId, {
          cols: this.clientSize.cols,
          rows: paneViewportRows(pane, this.clientSize.rows),
        });
      }
    }

    // Structural events → reconcile pane set. herdr's lifecycle subscriptions
    // accept no server-side filter (protocol 16), so every session receives
    // every pane event; filter on the event's workspace here so pane churn in
    // other workspaces (previews, throwaway workspaces, other sessions) does
    // not fan out into a pane.list reconcile per session. An event with no
    // recognizable workspace still reconciles — a wasted reconcile is
    // harmless, a missed one would cost correctness. tab.* events drive the
    // active-tab switch (reconcile re-reads active_tab_id authoritatively).
    this.unsubscribeEvents = transport.subscribeStructure(
      (wsId) => {
        if (wsId === null || wsId === this.workspaceId) {
          void this.reconcilePanes();
        }
      },
      () => {
        if (!this.destroyed) this.handleExit('event stream closed');
      },
    );

    console.log(
      `[control-session] Session ready: ${this.sessionId} (workspace=${ws.workspace_id}, tab=${this.activeWindowId ?? 'n/a'}, panes=${tmuxIds.length})`,
    );
  }

  /** Panes belonging to the live tab (all panes when tabs aren't reported). */
  private filterActiveTab(blocks: TransportPane[]): TransportPane[] {
    if (!this.activeWindowId) return blocks;
    return blocks.filter((p) => p.tab_id === this.activeWindowId);
  }

  /**
   * Rebuild the split tree, preferring herdr's exported layout so a session's
   * pane geometry (structure + direction) survives a hrdle restart instead of
   * collapsing to a flat horizontal chain. Falls back to a flat chain when the
   * export is unavailable or its pane set disagrees with the live panes — the
   * worst case is then exactly the old behavior, never a corrupt tree.
   */
  private async hydrateLayout(blocks: TransportPane[], tmuxIds: string[]): Promise<void> {
    const anchor = blocks[0]?.pane_id;
    if (anchor) {
      const exported = await transport.exportLayout(anchor);
      const root = exported ? exportedLayoutToNode(exported.root, (id) => transport.paneIdOf(id)) : null;
      if (root) {
        this.tree.setInitialTree(root);
        const treeIds = this.tree.blockIds();
        const matches =
          treeIds.length === tmuxIds.length && treeIds.every((id) => tmuxIds.includes(id));
        if (matches) {
          if (exported?.zoomed && exported.focused_pane_id) {
            const zoomed = transport.paneIdOf(exported.focused_pane_id);
            if (zoomed && this.tree.has(zoomed)) this.tree.toggleZoom(zoomed);
          }
          return;
        }
      }
    }
    this.tree.setInitialPanes(tmuxIds);
  }

  /** Map a pane id to this session's backend pane ref. */
  toRef(blockId: string): string {
    if (!this.workspaceId) throw new Error('Control session not active');
    return transport.refOf(this.workspaceId, blockId);
  }

  /**
   * Spawn per-pane control streams (raw input + frame push + PTY resize).
   * Taking a pane's control stream kicks any other controller and may
   * resize the PTY, so this only happens when a client actually needs
   * write/live access: WS subscribe, or the first input into the session.
   */
  enableControllers(): void {
    if (this.controllersEnabled || this.destroyed) return;
    this.controllersEnabled = true;
    for (const tmuxId of this.tree.blockIds()) {
      this.startController(
        this.toRef(tmuxId),
        this.clientSizeKnown ? (this.paneSizes.get(tmuxId) ?? null) : null,
      );
    }
  }

  getPaneSize(blockId: string): { cols: number; rows: number } | undefined {
    return this.paneSizes.get(blockId);
  }

  // ==========================================================================
  // Pane controller management (input + resize + frame stream)
  // ==========================================================================

  private startController(paneRef: string, size: { cols: number; rows: number } | null): void {
    // A pane whose stream cannot open (a block that is not a terminal, a
    // refused data connection) would otherwise be reopened on every reconcile.
    const failed = this.streamFailures.get(paneRef);
    if (failed && Date.now() < failed.retryAt) return;
    if (this.destroyed || this.controllers.get(paneRef)?.isAlive) return;
    const tmuxId = transport.paneIdOf(paneRef);
    if (!tmuxId) return;

    const existing = this.runtimeStates.get(tmuxId);
    const state: PaneRuntimeState = existing ?? {
      altScreen: false,
      cursorX: 0,
      cursorY: 0,
      cursorVisible: false,
    };
    this.runtimeStates.set(tmuxId, state);
    if (!existing) {
      // Frames only carry alt-screen TRANSITIONS; a pane already inside an
      // alt-screen app when we attach would stay misclassified forever.
      void guessInitialAltScreen(paneRef, state);
    }

    let controller: PaneStream;
    let framed = false;
    const openedAt = Date.now();
    try {
      controller = transport.openStream(paneRef, size, {
        onFrame: (bytes, meta) => {
          if (!framed) {
            framed = true;
            this.streamFailures.delete(paneRef);
          }
          scanFrameForState(state, bytes);
          // Frame metadata carries the renderer's actual geometry — keep
          // paneSizes truthful even for panes we never explicitly resized.
          if (meta.width > 0 && meta.height > 0) {
            this.paneSizes.set(tmuxId, { cols: meta.width, rows: meta.height });
          }
          for (const listener of this.globalOutputListeners) {
            listener(tmuxId, Buffer.alloc(0));
          }
        },
        onExit: () => {
          console.log(`[control-session] controller exited for ${paneRef} (session=${this.sessionId})`);
          if (this.controllers.get(paneRef) === controller) {
            this.controllers.delete(paneRef);
          }
          if (this.destroyed) return;
          let delay = 500;
          // An idle pane sends no frames, so a stream that stayed up a while
          // counts as having worked.
          if (framed || Date.now() - openedAt > 10_000) {
            this.streamFailures.delete(paneRef);
          } else {
            const count = (this.streamFailures.get(paneRef)?.count ?? 0) + 1;
            delay = Math.min(1000 * 2 ** (count - 1), 60_000);
            this.streamFailures.set(paneRef, { count, retryAt: Date.now() + delay });
          }
          // The stream can close without the pane being gone (a Rex restart,
          // another client taking the block). Reconcile decides whether the
          // pane still exists and starts a fresh controller.
          setTimeout(() => void this.reconcilePanes(), delay);
        },
      });
    } catch (err) {
      console.error(`[control-session] control spawn failed for ${paneRef}:`, err);
      return;
    }
    this.controllers.set(paneRef, controller);
    console.log(
      `[control-session] controller spawned for ${paneRef} (${size ? `${size.cols}x${size.rows}` : 'attach-size'}, session=${this.sessionId})`,
    );

    // Nudge subscribers to recapture shortly after a controller (re)spawn.
    // A capture can race the app's resize repaint (blank/transitional
    // content), and if the app then goes idle no frame would ever trigger a
    // corrective push — the stale viewport would stick until the next real
    // output. Two delayed ticks cover fast and slow repaints.
    for (const delay of [300, 1200]) {
      setTimeout(() => {
        if (this.destroyed || !this.controllers.get(paneRef)?.isAlive) return;
        for (const listener of this.globalOutputListeners) {
          listener(tmuxId, Buffer.alloc(0));
        }
      }, delay);
    }
  }

  private stopController(paneRef: string): void {
    const controller = this.controllers.get(paneRef);
    if (controller) {
      this.controllers.delete(paneRef);
      controller.kill();
    }
  }

  private controllerFor(blockId: string): PaneStream | undefined {
    const controller = this.controllers.get(this.toRef(blockId));
    return controller?.isAlive ? controller : undefined;
  }

  /** Live cursor / alt-screen state for a pane (from its frame stream). */
  getRuntimeState(blockId: string): PaneRuntimeState | undefined {
    return this.runtimeStates.get(blockId);
  }

  private reconciling: Promise<void> = Promise.resolve();

  /** One at a time: a slower, older read finishing last would undo a newer one. */
  private reconcilePanes(): Promise<void> {
    const run = this.reconciling.then(() => this.reconcileOnce());
    this.reconciling = run.catch(() => undefined);
    return run;
  }

  private async reconcileOnce(): Promise<void> {
    const workspaceId = this.workspaceId;
    if (this.destroyed || !workspaceId) return;
    let allPanes: Awaited<ReturnType<typeof transport.listPanes>>;
    let ws: Awaited<ReturnType<typeof transport.getWorkspace>>;
    try {
      [allPanes, ws] = await readSettled(() =>
        Promise.all([transport.listPanes(workspaceId), transport.getWorkspace(workspaceId).catch(() => null)]),
      );
    } catch {
      // Distinguish "workspace is gone" (terminal) from a transient RPC
      // failure. Swallowing the former leaves this session in the registry
      // as a zombie bound to a dead workspace — a later same-name workspace
      // then resolves to it and every read fails (blank terminal until the
      // grace timer finally reaps it).
      try {
        const workspaces = await transport.listWorkspaces();
        if (!workspaces.some((w) => w.workspace_id === this.workspaceId)) {
          this.handleExit('workspace closed');
        }
      } catch {
        // herdr unreachable — keep the session; the event-stream onClose
        // path handles a dead server.
      }
      return;
    }

    // Follow herdr's active tab. workspace.get reports active_tab_id
    // authoritatively (it updates the instant a tab is focused), so a tab.*
    // event that brought us here re-points the session at the new tab's
    // geometry rather than merging tabs into one flat tree.
    const activeTab = ws?.active_tab_id ?? this.activeWindowId;
    if (activeTab && activeTab !== this.activeWindowId && allPanes.some((p) => p.tab_id === activeTab)) {
      await this.switchActiveTab(activeTab, allPanes);
      return;
    }

    const panes = this.filterActiveTab(allPanes);
    const live = new Set<string>();
    let changed = false;

    for (const pane of panes) {
      const tmuxId = transport.paneIdOf(pane.pane_id);
      if (!tmuxId) continue;
      live.add(tmuxId);
      if (!this.tree.has(tmuxId)) {
        this.tree.addUnknown(tmuxId);
        changed = true;
      }
      // herdr's focused flag is authoritative for panes focused outside our
      // own selectPane calls (other herdr clients, focus-follows on split).
      if (pane.focused) {
        this.activePaneId = tmuxId;
      }
      // A live pane without a running controller (fresh pane, or its control
      // client died) gets one — but only once controllers are enabled at all.
      if (this.controllersEnabled && !this.controllers.get(pane.pane_id)?.isAlive) {
        this.startController(
          pane.pane_id,
          this.clientSizeKnown ? (this.paneSizes.get(tmuxId) ?? null) : null,
        );
      }
    }

    for (const tmuxId of this.tree.blockIds()) {
      if (!live.has(tmuxId)) {
        this.tree.remove(tmuxId);
        this.stopController(this.toRef(tmuxId));
        this.paneSizes.delete(tmuxId);
        this.runtimeStates.delete(tmuxId);
        changed = true;
      }
    }

    if (this.activePaneId && !live.has(this.activePaneId)) {
      this.activePaneId = this.tree.blockIds()[0] ?? null;
    }

    if (this.tree.blockIds().length === 0) {
      // The active tab is empty. Only an empty *workspace* means the session is
      // gone; if other tabs still hold panes, the active tab was just closed —
      // switch to a surviving tab instead of tearing the session down.
      if (allPanes.length === 0) {
        this.handleExit('all panes closed');
        return;
      }
      await this.switchActiveTab(allPanes[0].tab_id, allPanes);
      return;
    }
    if (await this.followArrangement(panes[0].pane_id)) changed = true;
    if (changed) {
      await this.applyLayout();
    }
  }

  /**
   * Arrange the panes as Rex has them. Adding and removing leaves above only
   * keeps the set right: a pane swapped or moved within the window is the same
   * set in another arrangement, made here by a move or in Rex by someone there.
   */
  private async followArrangement(anchor: string): Promise<boolean> {
    const exported = await readSettled(() => transport.exportLayout(anchor));
    if (this.destroyed) return false;
    const root = exported ? exportedLayoutToNode(exported.root, (id) => transport.paneIdOf(id)) : null;
    if (!root) return false;
    const next = new PaneLayoutTree();
    next.setInitialTree(root);
    const ids = next.blockIds();
    // Read at another moment than the pane list: the event behind the
    // difference brings a reconcile of its own.
    if (ids.length !== this.tree.blockIds().length || !ids.every((id) => this.tree.has(id))) return false;
    return this.tree.adopt(root);
  }

  /** The share a pane's split gives its first side on this session's screens. */
  splitRatioAround(blockId: string): number | undefined {
    return this.tree.ratioAround(blockId);
  }

  /**
   * Re-point the control session at a different tab of the same workspace:
   * rebuild the split tree from that tab's panes and swap the per-pane control
   * streams over. Used when herdr's active tab changes (tab focus / the active
   * tab being closed). Mirrors start()'s per-tab setup.
   */
  private async switchActiveTab(windowId: string, allPanes: TransportPane[]): Promise<void> {
    if (this.destroyed) return;
    const previousPaneIds = this.tree.blockIds();
    this.activeWindowId = windowId;
    const panes = this.filterActiveTab(allPanes);
    const tmuxIds = panes
      .map((p) => transport.paneIdOf(p.pane_id))
      .filter((id): id is string => id !== null);

    // Tear down the outgoing tab's controllers / runtime state; those panes
    // are just off-screen — the new layout tells the client which panes exist
    // now.
    for (const tmuxId of previousPaneIds) {
      this.stopController(this.toRef(tmuxId));
      this.paneSizes.delete(tmuxId);
      this.runtimeStates.delete(tmuxId);
    }

    await this.hydrateLayout(panes, tmuxIds);

    const focused = panes.find((p) => p.focused);
    this.activePaneId = (focused ? transport.paneIdOf(focused.pane_id) : null) ?? tmuxIds[0] ?? null;

    for (const pane of panes) {
      const tmuxId = transport.paneIdOf(pane.pane_id);
      if (tmuxId) {
        this.paneSizes.set(tmuxId, {
          cols: this.clientSize.cols,
          rows: paneViewportRows(pane, this.clientSize.rows),
        });
      }
    }

    if (this.controllersEnabled) {
      for (const tmuxId of this.tree.blockIds()) {
        this.startController(
          this.toRef(tmuxId),
          this.clientSizeKnown ? (this.paneSizes.get(tmuxId) ?? null) : null,
        );
      }
    }

    console.log(
      `[control-session] Active tab → ${windowId} (session=${this.sessionId}, panes=${tmuxIds.length})`,
    );
    await this.applyLayout();
  }

  // ==========================================================================
  // Layout (Hrdle-owned split tree)
  // ==========================================================================

  /** Resize every pane PTY to its computed rect and notify layout listeners. */
  private async applyLayout(): Promise<void> {
    if (this.destroyed) return;
    if (this.clientSizeKnown) {
      const { cols, rows, cover } = this.layoutSize();
      // Base sizes: today's tree/zoom geometry (unchanged when the flag is off).
      const base = ptySizes(this.tree, cols, rows, cover);
      // Per-client sizing only intervenes for a genuine multi-client conflict
      // (see resolveTargetSizes); a single client keeps the tree/zoom path.
      const targets = PER_CLIENT_SIZING
        ? resolveTargetSizes(base, this.reconciledPaneSizes(), this.paneDemands.size, SIZING_TOLERANCE)
        : base;
      for (const [blockId, size] of targets) {
        const prev = this.paneSizes.get(blockId);
        if (prev && prev.cols === size.cols && prev.rows === size.rows) continue;
        this.paneSizes.set(blockId, size);
        this.controllerFor(blockId)?.resize(size.cols, size.rows);
      }
      if (PER_CLIENT_SIZING && this.paneDemands.size >= 2) this.logSizingParity();
    }
    this.emitLayout();
  }

  /**
   * Diagnostics for per-client sizing: report panes whose reconciled demand is
   * a real conflict with the tree/zoom slot (beyond rounding tolerance) — i.e.
   * a pane that per-client sizing actually shrinks. A single client trips
   * nothing (equivalent). Logs only; changes nothing.
   */
  private logSizingParity(): void {
    const reconciled = this.reconciledPaneSizes();
    if (reconciled.size === 0) return;
    const { cols, rows } = this.clientSize;
    const rects = this.tree.computeRects(cols, rows);
    const diffs: string[] = [];
    for (const [blockId, size] of reconciled) {
      const rect = rects.get(blockId);
      if (!rect) {
        diffs.push(`${blockId}: demand ${size.cols}x${size.rows}, no current rect`);
      } else if (
        rect.width - size.cols >= SIZING_TOLERANCE ||
        rect.height - size.rows >= SIZING_TOLERANCE
      ) {
        diffs.push(`${blockId}: slot ${rect.width}x${rect.height} shrunk to ${size.cols}x${size.rows}`);
      }
    }
    console.log(
      `[per-client-sizing] ${this.sessionId}: ${this.paneDemands.size} client(s), ` +
        `${reconciled.size} pane demand(s), ${diffs.length} conflict(s)` +
        (diffs.length ? `: ${diffs.join('; ')}` : ' (no shrink — equivalent)'),
    );
  }

  private emitLayout(): void {
    const layout = this.getCurrentLayout();
    if (!layout) return;
    const zoomed = this.tree.zoomed;
    for (const listener of this.layoutListeners) {
      listener(layout, zoomed);
    }
  }

  getCurrentLayout(): TmuxLayoutNode | null {
    const { cols, rows, cover } = this.layoutSize();
    return this.tree.toTmuxLayout(cols, rows, cover);
  }

  /**
   * The size the panes are laid out to: the client's, with its keyboard over
   * them, or the panes shrunk whole when it would leave one no usable part
   * (`coverLayout`, told which of the two it was last).
   */
  private layoutSize(): { cols: number; rows: number; cover?: PaneCover } {
    const { cols, rows, cover } = this.clientSize;
    const out = coverLayout(this.tree.computeRects(cols, rows).values(), cols, rows, cover, this.coverDeclined);
    this.coverDeclined = out.declined;
    return out;
  }

  /** Whether the layout sent last put the keyboard beside the panes rather than over them. */
  get keyboardBeside(): boolean {
    return this.coverDeclined;
  }

  /** Which pane is zoomed (tmux-style `%N`), or null. Sent alongside layout. */
  get zoomedPaneId(): string | null {
    return this.tree.zoomed;
  }

  get layout(): TmuxLayoutNode | null {
    return this.getCurrentLayout();
  }

  private handleExit(reason: string): void {
    if (this.destroyed) return;
    // Snapshot the listeners: mux cleanup removes its listener while handling
    // this callback, and every subscribed client still needs the close event.
    for (const listener of [...this.exitListeners]) {
      try {
        listener(reason);
      } catch (error) {
        console.warn(`[control-session] exit listener failed for ${this.sessionId}:`, error);
      }
    }
    this.destroy();
  }

  /** End this control session and notify every live subscriber first. */
  terminate(reason: string): void {
    this.handleExit(reason);
  }

  // ==========================================================================
  // Public API - Commands
  // ==========================================================================

  async sendInput(blockId: string, data: Buffer): Promise<void> {
    assertPaneId(blockId);
    if (data.length === 0) return;
    // See CTRL_ENTER_INPUT. It goes over RPC rather than the control stream,
    // so it is not ordered against bytes written there; a key pressed on its
    // own is far enough behind whatever was typed before it.
    if (data.toString('latin1') === CTRL_ENTER_INPUT) {
      await transport.sendKeys(this.toRef(blockId), ['ctrl+enter']);
      return;
    }
    // Writing requires a control stream; take one lazily for input-only
    // access (REST sends into an unwatched session). stdin pipe buffering
    // delivers the bytes once the client finishes attaching.
    if (!this.controllersEnabled) {
      this.enableControllers();
    } else if (!this.controllerFor(blockId)) {
      this.startController(
        this.toRef(blockId),
        this.clientSizeKnown ? (this.paneSizes.get(blockId) ?? null) : null,
      );
    }
    // Raw byte passthrough over the pane's control stream. Ordering is
    // guaranteed by the single stdin pipe; no serialization needed.
    const controller = this.controllerFor(blockId);
    if (!controller) {
      // Surface the failure instead of silently dropping bytes — callers
      // like `hrdle send` must not get a success response for lost input.
      throw new Error(`pane ${blockId} has no active control stream`);
    }
    await controller.input(data);
  }

  async splitPane(blockId: string, direction: 'h' | 'v'): Promise<void> {
    assertPaneId(blockId);
    const newRef = await transport.splitPane(this.toRef(blockId), direction);
    const newTmuxId = newRef ? transport.paneIdOf(newRef) : null;
    if (newRef && newTmuxId) {
      this.tree.split(blockId, direction, newTmuxId);
      // pane.split was issued with focus: true — the new pane is focused.
      this.activePaneId = newTmuxId;
      if (this.controllersEnabled) {
        const laid = this.layoutSize();
        const size = this.clientSizeKnown ? ptySizes(this.tree, laid.cols, laid.rows, laid.cover).get(newTmuxId) : undefined;
        this.startController(newRef, size ?? null);
      }
      await this.applyLayout();
    } else {
      // Shape mismatch — fall back to reconcile
      await this.reconcilePanes();
    }
  }

  async closePane(blockId: string): Promise<void> {
    assertPaneId(blockId);
    // The tree holds the active tab only, so it cannot say whether this is the
    // workspace's last pane: with two tabs of one pane each it holds one, and
    // every pane looked like the last. Closing a tab's only pane closes the
    // tab, which herdr does itself; only the workspace's last pane is refused.
    if (this.tree.blockIds().length <= 1 || !this.tree.blockIds().includes(blockId)) {
      const all = this.workspaceId ? await transport.listPanes(this.workspaceId) : [];
      const target = all.find((p) => (transport.paneIdOf(p.pane_id) ?? p.pane_id) === blockId);
      if (!target) throw new Error(`Pane ${blockId} not found`);
      if (all.length <= 1) throw new Error('Cannot close the last pane');
      await transport.closePane(target.pane_id);
      await this.reconcilePanes();
      return;
    }
    await transport.closePane(this.toRef(blockId));
    this.tree.remove(blockId);
    this.stopController(this.toRef(blockId));
    this.paneSizes.delete(blockId);
    this.runtimeStates.delete(blockId);
    if (this.activePaneId === blockId) {
      this.activePaneId = this.tree.blockIds()[0] ?? null;
    }
    await this.applyLayout();
  }

  async resizePane(blockId: string, cols: number, rows: number): Promise<void> {
    assertPaneId(blockId);
    // Route the absolute size through the layout tree (ancestor split ratio)
    // so the resize survives later applyLayout passes; writing paneSizes/PTY
    // directly would be silently reverted by the next split/zoom/resize.
    this.tree.setPaneSize(blockId, cols, rows, this.clientSize.cols, this.clientSize.rows);
    await this.applyLayout();
  }

  async adjustPaneSize(blockId: string, direction: 'L' | 'R' | 'U' | 'D', amount: number): Promise<void> {
    assertPaneId(blockId);
    this.tree.adjust(blockId, direction, amount, this.clientSize.cols, this.clientSize.rows);
    await this.applyLayout();
  }

  /**
   * Set the ratios of several splits atomically (one relayout). Each entry
   * targets the split whose divider separates paneA from paneB. Boundary-style
   * divider drags renormalize a set of same-direction splits together, so
   * applying them one-by-one would flash intermediate layouts.
   */
  async setSplitRatios(
    entries: Array<{ paneA: string; paneB: string; dir: 'h' | 'v'; ratio: number }>,
    withCover?: { clientId: string; cover: PaneCover | undefined },
  ): Promise<void> {
    let changed = false;
    for (const e of entries) {
      assertPaneId(e.paneA);
      assertPaneId(e.paneB);
      if (this.tree.setSplitRatio(e.paneA, e.paneB, e.dir, e.ratio)) {
        changed = true;
      }
    }
    const size = withCover && this.clientSizes.get(withCover.clientId);
    if (withCover && size && !sameCover(size.cover, withCover.cover)) {
      const next: ClientSize = { ...size, cover: withCover.cover };
      this.clientSizes.set(withCover.clientId, next);
      if (this.activeClientId === withCover.clientId) {
        if (this.pendingSize?.clientId === withCover.clientId) this.dropPendingResize();
        this.lastClientSize = next;
        this.clientSize = next;
        changed = true;
      }
    }
    if (changed) {
      await this.applyLayout();
    }
  }

  async equalizePanes(direction: 'horizontal' | 'vertical'): Promise<void> {
    this.tree.equalize(direction);
    await this.applyLayout();
  }

  async selectPane(blockId: string): Promise<void> {
    assertPaneId(blockId);
    // Picking a pane is the same intent as answering one: the split tree only
    // holds the live tab's panes, so without this a pane parked in another tab
    // resolves to nothing and the view stays on whatever tab it was already
    // showing — the pane the user pointed at is not the pane they get.
    await this.ensurePaneReachable(blockId);
    this.activePaneId = blockId;
    try {
      await transport.focusPane(this.toRef(blockId));
    } catch {
      // focus is best-effort
    }
  }

  // ==========================================================================
  // Tab operations (herdr workspace > tab > pane)
  // ==========================================================================

  /**
   * Switch the workspace's active tab. reconcilePanes then re-points the split
   * tree at the new tab (also driven independently by the tab.focused event).
   */
  async selectTab(windowId: string): Promise<void> {
    await transport.focusTab(windowId);
    await this.reconcilePanes();
  }

  /**
   * Bring a pane into view before acting on it.
   *
   * The split tree only holds the live tab's panes, so input aimed at a pane
   * parked in another tab found nothing and the caller returned 404 — readable
   * from the history API, unanswerable. Switching first makes the reply land,
   * and leaves the terminal showing the pane that was just answered, which is
   * where the next thing happens anyway.
   *
   * Returns false when the pane is nowhere in the workspace; the caller still
   * owns the 404.
   */
  async ensurePaneReachable(blockId: string): Promise<boolean> {
    if (this.tree.blockIds().includes(blockId)) return true;
    if (!this.workspaceId) return false;
    const all = await transport.listPanes(this.workspaceId);
    const target = all.find((p) => (transport.paneIdOf(p.pane_id) ?? p.pane_id) === blockId);
    if (!target?.tab_id || target.tab_id === this.activeWindowId) return false;
    console.log(
      `[control-session] ${this.sessionId}: pane ${blockId} lives in ${target.tab_id}, switching from ${this.activeWindowId ?? 'n/a'}`,
    );
    await this.selectTab(target.tab_id);
    return this.tree.blockIds().includes(blockId);
  }

  /** Create a new focused tab in this workspace and switch to it. */
  async createTab(): Promise<void> {
    if (!this.workspaceId) throw new Error('Control session not active');
    await transport.createTab(this.workspaceId, true);
    await this.reconcilePanes();
  }

  /**
   * Close a tab (and its panes). If it was the active tab, reconcile switches
   * to a surviving tab; the workspace is torn down only when its last tab goes.
   */
  async closeTab(windowId: string): Promise<void> {
    await transport.closeTab(windowId);
    await this.reconcilePanes();
  }

  /**
   * Zoom (or unzoom) a pane. `zoomed` states the intent explicitly; when
   * omitted the zoom is toggled (legacy behavior for clients that don't send
   * it). Explicit intent lets a client re-assert "this pane is zoomed" on
   * reconnect without accidentally toggling it back off.
   */
  async zoomPane(blockId: string, zoomed?: boolean): Promise<void> {
    assertPaneId(blockId);
    if (zoomed === undefined) {
      this.tree.toggleZoom(blockId);
    } else {
      this.tree.setZoom(zoomed ? blockId : null);
    }
    await this.applyLayout();
  }

  /** Does this client currently own (drive) the shared session size? */
  private clientOwnsSize(clientId: string, claim: boolean): boolean {
    return clientOwnsSessionSize(this.activeClientId, clientId, claim, this.clientSizes.size);
  }

  /**
   * Record a client's reported size. Only the active client (or one explicitly
   * claiming via `claim`, or the sole client) actually moves the shared size —
   * a passive second device's resizes are remembered but ignored, so the two
   * don't thrash the layout.
   */
  setClientSize(
    clientId: string,
    cols: number,
    rows: number,
    claim = false,
    cover?: PaneCover,
  ): void {
    const size: ClientSize = { cols, rows, cover };
    this.clientSizes.set(clientId, size);
    if (!this.clientOwnsSize(clientId, claim)) return;
    const last = this.lastClientSize;
    const near =
      this.activeClientId === clientId &&
      last !== null &&
      last.cols === cols &&
      Math.abs(last.rows - rows) <= 1 &&
      sameCover(last.cover, cover);
    const pending = this.pendingSize;
    // Said again while it is held: the wait goes on rather than starting over.
    if (near && pending?.near && pending.clientId === clientId && pending.cols === cols && pending.rows === rows) return;
    this.dropPendingResize();
    if (near && last.rows === rows) return;
    this.pendingSize = { clientId, cols, rows, near };
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      this.pendingSize = null;
      // Its cover may have changed meanwhile, or the client have gone.
      const now = this.clientSizes.get(clientId);
      if (!now) return;
      this.activeClientId = clientId;
      this.lastClientSize = now;
      this.clientSize = now;
      this.clientSizeKnown = true;
      void this.applyLayout();
      // A phone's browser can go back and forth by a row while its bars and
      // keyboard move, and each size taken redraws the whole screen.
    }, near ? ONE_ROW_HOLD_MS : RESIZE_DEBOUNCE_MS);
  }

  private dropPendingResize(): void {
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = null;
    this.pendingSize = null;
  }

  async setClientSizeImmediate(
    clientId: string,
    cols: number,
    rows: number,
    cover?: PaneCover,
  ): Promise<void> {
    const size: ClientSize = { cols, rows, cover };
    this.clientSizes.set(clientId, size);
    // A newly-connected second client must not steal the size from the device
    // the user is on; only apply immediately when this client owns the size.
    if (!this.clientOwnsSize(clientId, false)) return;
    this.dropPendingResize();
    this.activeClientId = clientId;
    this.lastClientSize = size;
    this.clientSize = size;
    this.clientSizeKnown = true;
    await this.applyLayout();
  }

  /**
   * Make `clientId` the size owner and resize the session to its last reported
   * size. Called on input (typing) and on an explicit tap claim, so the device
   * being used drives the size. No-op if it already owns the size at that size,
   * or hasn't reported one yet.
   */
  markClientActive(clientId: string): void {
    const size = this.clientSizes.get(clientId);
    if (!size) return;
    if (
      this.activeClientId === clientId &&
      this.clientSize.cols === size.cols &&
      this.clientSize.rows === size.rows &&
      sameCover(this.clientSize.cover, size.cover)
    ) {
      return;
    }
    this.dropPendingResize();
    this.activeClientId = clientId;
    this.lastClientSize = size;
    this.clientSize = size;
    this.clientSizeKnown = true;
    void this.applyLayout();
  }

  /** Drop a disconnected client's size and hand ownership to a remaining one. */
  removeClientSize(clientId: string): void {
    this.clientSizes.delete(clientId);
    if (this.pendingSize?.clientId === clientId) this.dropPendingResize();
    if (this.activeClientId !== clientId) return;
    const next = this.clientSizes.keys().next().value ?? null;
    this.activeClientId = next;
    const size = next ? this.clientSizes.get(next) : undefined;
    if (size) {
      this.lastClientSize = size;
      this.clientSize = size;
      void this.applyLayout();
    }
  }

  async capturePane(blockId: string): Promise<string> {
    assertPaneId(blockId);
    return (await transport.read(this.toRef(blockId), 'visible')) ?? '';
  }

  async capturePaneWithScrollback(blockId: string): Promise<string> {
    assertPaneId(blockId);
    return (await transport.read(this.toRef(blockId), 'recent', READ_CAP)) ?? '';
  }

  async listPanes(): Promise<Array<{ blockId: string; width: number; height: number; isActive: boolean }>> {
    const laid = this.layoutSize();
    const sizes = ptySizes(this.tree, laid.cols, laid.rows, laid.cover);
    const ids = this.tree.blockIds();
    const active = this.activePaneId && ids.includes(this.activePaneId) ? this.activePaneId : ids[0];
    return ids.map((blockId) => {
      const size = sizes.get(blockId);
      return {
        blockId,
        width: size?.cols ?? this.clientSize.cols,
        height: size?.rows ?? this.clientSize.rows,
        isActive: blockId === active,
      };
    });
  }

  // ==========================================================================
  // Public API - Listeners
  // ==========================================================================

  onOutput(listener: (blockId: string, data: Buffer) => void): () => void {
    this.globalOutputListeners.add(listener);
    return () => {
      this.globalOutputListeners.delete(listener);
    };
  }

  onLayoutChange(listener: LayoutListener): () => void {
    this.layoutListeners.add(listener);
    return () => {
      this.layoutListeners.delete(listener);
    };
  }

  onExit(listener: ExitListener): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  // ==========================================================================
  // Client management (grace period) — same semantics as tmux backend
  // ==========================================================================

  setClientDeviceType(clientId: string, deviceType: 'mobile' | 'tablet' | 'desktop'): void {
    this.clientDeviceTypes.set(clientId, deviceType);
  }

  /** Record a client's current per-pane render sizes (per-client sizing). */
  setPaneDemands(clientId: string, demands: ClientPaneDemands): void {
    this.paneDemands.set(clientId, demands);
  }

  /** Drop a client's demands (on disconnect) so its sizes stop constraining panes. */
  removeClientDemands(clientId: string): void {
    this.paneDemands.delete(clientId);
  }

  /**
   * One reconciled PTY size per pane across all clients' current demands
   * (smallest-wins). Empty when no client has reported — callers fall back to
   * the existing tree/zoom sizing. Not yet consulted by applyLayout.
   */
  reconciledPaneSizes(): Map<string, PaneDemand> {
    return reconcilePaneSizes(this.paneDemands.values());
  }

  removeClientDeviceType(clientId: string): void {
    this.clientDeviceTypes.delete(clientId);
  }

  getClientDeviceType(clientId: string): 'mobile' | 'tablet' | 'desktop' | undefined {
    return this.clientDeviceTypes.get(clientId);
  }

  hasDesktopOrTabletClients(excludeClientId?: string): boolean {
    for (const [clientId, deviceType] of this.clientDeviceTypes) {
      if (clientId === excludeClientId) continue;
      if (deviceType === 'desktop' || deviceType === 'tablet') return true;
    }
    return false;
  }

  addClient(): void {
    if (this.destroyed) return;
    this.clientCount++;
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
  }

  removeClient(): void {
    if (this.destroyed) return;
    this.clientCount--;
    if (this.clientCount <= 0) {
      this.clientCount = 0;
      // Several subscriptions can be cleaned up in one exit broadcast. Keep
      // exactly one reap timer; otherwise an overwritten timer survives
      // destroy() and fires later against the deleted session instance.
      if (this.graceTimer) clearTimeout(this.graceTimer);
      this.graceTimer = setTimeout(() => {
        if (this.clientCount <= 0) {
          console.log(`[control-session] Grace period expired for session: ${this.sessionId}`);
          this.destroy();
        }
      }, GRACE_PERIOD_MS);
    }
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    this.dropPendingResize();
    if (this.unsubscribeEvents) {
      this.unsubscribeEvents();
      this.unsubscribeEvents = null;
    }
    for (const paneRef of [...this.controllers.keys()]) {
      this.stopController(paneRef);
    }
    this.runtimeStates.clear();

    this.globalOutputListeners.clear();
    this.layoutListeners.clear();
    this.exitListeners.clear();
    this.clientDeviceTypes.clear();
    this.paneDemands.clear();
    this.clientSizes.clear();
    this.paneSizes.clear();

    // A same-name workspace may already have installed a newer control
    // session. An old delayed cleanup must never evict that replacement.
    if (controlSessions.get(this.sessionId) === this) {
      controlSessions.delete(this.sessionId);
    }
    console.log(`[control-session] Session destroyed: ${this.sessionId}`);
  }
}

export const controlSessions = new Map<string, ControlSession>();

export async function getOrCreateControlSession(sessionId: string): Promise<ControlSession> {
  let session = controlSessions.get(sessionId);
  if (session && !session.isDestroyed) {
    // Concurrent callers during initialization share the same start — no one
    // observes a half-started instance (empty tree, null workspaceId).
    await session.startOnce();
    return session;
  }
  session = new ControlSession(sessionId);
  controlSessions.set(sessionId, session);
  try {
    await session.startOnce();
  } catch (error) {
    session.destroy();
    throw error;
  }
  return session;
}

// =============================================================================
// Viewport capture
// =============================================================================

/**
 * Compose a PaneViewport from backend reads.
 *
 *   offset = 0 → pane.read(visible): the actual current surface, correct for
 *                both normal and alt-screen apps. Trailing blank rows are
 *                trimmed by herdr; we pad back to `rows` (top-aligned).
 *   offset > 0 → pane.read(recent) window slice, clamped to herdr's
 *                1000-line read cap.
 *
 * At the live edge the cursor and the screen in use are the terminal's own
 * (transport.readScreen). Scrolled back there is no cursor to show.
 */
/** The block's screen as cells, when a copy of its stream is kept. */
export function cellScreenOf(cs: ControlSession, blockId: string): CellScreen | null {
  assertPaneId(blockId);
  try {
    return transport.cellScreen?.(cs.toRef(blockId)) ?? null;
  } catch {
    return null;
  }
}

export async function captureViewport(
  cs: ControlSession,
  blockId: string,
  offset: number,
): Promise<PaneViewport | null> {
  assertPaneId(blockId);
  const size = cs.getPaneSize(blockId);
  let ref: string;
  try {
    ref = cs.toRef(blockId);
  } catch {
    return null;
  }

  // The scrollback's length comes from the same read as the rows: Rex has no
  // call that counts it, and every other way reads the whole of it again.
  let rows = size?.rows ?? 0;
  const cols = size?.cols ?? 80;
  let history = 0;
  let clampedOffset = 0;
  let lines: string[] = [];
  let screen: TransportScreen | null = null;
  const cap = () => Math.max(0, Math.min(history, READ_CAP - rows));
  if (offset > 0 && rows > 0) {
    const text = await transport.read(ref, 'recent');
    if (text === null) return null;
    const all = text.split('\n');
    history = Math.max(0, all.length - rows);
    clampedOffset = Math.max(0, Math.min(offset, cap()));
    const end = Math.max(0, all.length - clampedOffset);
    lines = all.slice(Math.max(0, end - rows), end);
  }
  if (clampedOffset === 0) {
    screen = await transport.readScreen(ref);
    if (screen === null) return null;
    if (rows <= 0) rows = screen.rows;
    history = screen.historyRows;
    lines = screen.text.split('\n').slice(0, rows);
  }
  if (rows <= 0 || cols <= 0) return null;

  // Revoke a guessed alt-screen state if host scrollback has grown since the
  // guess: alt screens never append host history, so growth proves the pane
  // is on the normal screen (e.g. inline-mode Claude misdetected at attach).
  const runtimeCheck = cs.getRuntimeState(blockId);
  if (runtimeCheck?.altGuessed && history > (runtimeCheck.altGuessBaseline ?? 0)) {
    runtimeCheck.altScreen = false;
    runtimeCheck.altGuessed = false;
  }

  // History the UI is allowed to scroll into, clamped to what a read reaches.
  const historySize = cap();

  while (lines.length < rows) {
    lines.push('');
  }

  const runtime = cs.getRuntimeState(blockId);
  const atTail = clampedOffset === 0;
  // Hide the cursor in scrolled mode so the client doesn't render a stale
  // cursor inside historical content (same rule as the tmux backend).
  const cursor: PaneCursor = screen
    ? { ...screen.cursor }
    : { x: runtime?.cursorX ?? 0, y: runtime?.cursorY ?? 0, visible: false };
  const modes: PaneModes = {
    altScreen: screen?.altScreen ?? runtime?.altScreen ?? false,
    bracketedPaste: screen?.bracketedPaste ?? false,
  };

  return {
    blockId,
    cols,
    rows,
    lines,
    cursor,
    modes,
    historySize,
    offset: clampedOffset,
    atTail,
  };
}
