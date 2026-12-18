import type { CellScreen } from '../terminal-mirror/cells';
import type { AgentStatus } from './types';

/**
 * The records the control session works from: a workspace, its panes and their
 * split tree, and a live stream per pane. The control session (sizing, the
 * split tree, frame scanning, clients) only ever sees these, so how the
 * backend produces them stays in its transport.
 *
 * Field names are snake_case because the shapes began as herdr's wire records;
 * renaming them would touch every reader for no change in meaning.
 */

export interface TransportPaneScroll {
  offset_from_bottom: number;
  max_offset_from_bottom: number;
  viewport_rows: number;
}

export interface TransportPane {
  /** The backend's pane ref (`paneRefOf`), which every transport call takes. */
  pane_id: string;
  workspace_id: string;
  tab_id: string;
  terminal_id: string;
  cwd: string;
  foreground_cwd?: string;
  focused: boolean;
  agent_status: AgentStatus;
  revision: number;
  scroll?: TransportPaneScroll;
  /** A name the user gave the pane. Absent until they do, which is why nothing
   *  may show it as a fallback for the pane id. */
  label?: string;
}

export interface TransportWorkspace {
  workspace_id: string;
  label: string;
  number: number;
  focused: boolean;
  active_tab_id?: string;
  agent_status?: string;
  pane_count?: number;
  tab_count?: number;
}

/**
 * A node of a tab's split tree. `direction` says where `second` sits relative
 * to `first`: `right` = side by side, `down` = stacked. `ratio` is the first
 * child's share.
 */
export type ExportedLayoutNode =
  | { type: 'pane'; pane_id: string }
  | {
      type: 'split';
      /** The backend's own id for the split: it outlives a swap, and a split made anew has another. */
      split_id?: string;
      direction: 'right' | 'down';
      ratio: number;
      first: ExportedLayoutNode;
      second: ExportedLayoutNode;
    };

export interface ExportedLayout {
  workspace_id: string;
  tab_id: string;
  zoomed: boolean;
  focused_pane_id: string | null;
  root: ExportedLayoutNode;
}

export interface FrameMeta {
  /** true = full repaint, false = incremental */
  full: boolean;
  width: number;
  height: number;
  seq: number;
}

export interface PaneStreamHandlers {
  /** Called for every frame with the decoded VT bytes. */
  onFrame: (bytes: Buffer, meta: FrameMeta) => void;
  /** Called once when the stream ends. */
  onExit: () => void;
}

export interface TransportScreen {
  /** The visible rows, top first, ANSI-encoded. */
  text: string;
  /** 0-based, within the visible rows. */
  cursor: { x: number; y: number; visible: boolean };
  altScreen: boolean;
  bracketedPaste: boolean;
  /** The terminal's own row count, and the rows of history above them. */
  rows: number;
  historyRows: number;
}

/** One pane's live stream: output to its handlers, input and size back. */
export interface PaneStream {
  readonly ref: string;
  /** Settles once the bytes are written; rejects when they were not. */
  input(data: Buffer): Promise<void>;
  resize(cols: number, rows: number): void;
  readonly isAlive: boolean;
  kill(): void;
}

/** What a control session needs from the backend to show one session live. */
export interface ControlTransport {
  listWorkspaces(): Promise<TransportWorkspace[]>;
  getWorkspace(workspaceId: string): Promise<TransportWorkspace | null>;
  listPanes(workspaceId?: string): Promise<TransportPane[]>;
  getPane(ref: string): Promise<TransportPane | null>;
  exportLayout(ref: string): Promise<ExportedLayout | null>;
  focusTab(windowId: string): Promise<void>;
  createTab(workspaceId: string, focus?: boolean): Promise<string | null>;
  closeTab(windowId: string): Promise<void>;
  read(ref: string, source: 'visible' | 'recent' | 'recent_unwrapped', lines?: number): Promise<string | null>;
  /** The visible screen with the cursor and the screen in use, as the
   *  terminal holds them. The output stream is the program's own bytes, which
   *  move the cursor relatively and rarely say it is shown, so neither can be
   *  read off it. */
  readScreen(ref: string): Promise<TransportScreen | null>;
  /** The screen as cells, from the copy kept of a streamed block; null when
   *  none is kept for it (no stream open, or the copy is off for it). */
  cellScreen?(ref: string): CellScreen | null;
  sendKeys(ref: string, keys: string[]): Promise<void>;
  /** Pane and tab lifecycle events; `onClose` when the stream ends. */
  subscribeStructure(onEvent: (workspaceId: string | null) => void, onClose: () => void): () => void;
  /** A pane id within a workspace to the backend's pane ref. */
  refOf(workspaceId: string, blockId: string): string;
  /** The backend's pane ref back to the pane id, or null when it is not one. */
  paneIdOf(ref: string): string | null;
  openStream(ref: string, size: { cols: number; rows: number } | null, handlers: PaneStreamHandlers): PaneStream;
  /** The name of the pane's foreground process leader, or '' when unknown. */
  foregroundProcess(ref: string): Promise<string>;
  /** Split and focus the new pane; returns its ref, or undefined. */
  splitPane(ref: string, direction: 'h' | 'v'): Promise<string | undefined>;
  closePane(ref: string): Promise<void>;
  focusPane(ref: string): Promise<void>;
}
