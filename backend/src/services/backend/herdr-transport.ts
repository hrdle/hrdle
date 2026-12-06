import {
  closeTab,
  createTab,
  eventWorkspaceId,
  exportLayout,
  focusTab,
  getPane,
  getWorkspace,
  herdrRpc,
  herdrSubscribe,
  listPanes,
  listWorkspaces,
  PaneController,
  type PaneControllerHandlers,
  readPane,
  sendPaneKeys,
  toHerdrPaneId,
  toTmuxPaneId,
} from '../herdr-client';

/**
 * What a control session needs from the backend to show one session live:
 * its panes and tabs, their stored layout, structural events, and a stream
 * per pane. The control session itself (sizing, the split tree, frame
 * scanning, clients) is backend-neutral and takes one of these.
 *
 * The shapes are still herdr's (`HerdrPane`, `HerdrLayoutExport`): another
 * backend implements this by producing records of that shape, until the
 * control session is moved onto neutral ones.
 */
export const herdrTransport = {
  listWorkspaces,
  getWorkspace,
  listPanes,
  getPane,
  exportLayout,
  focusTab,
  createTab,
  closeTab,
  read: readPane,
  sendKeys: sendPaneKeys,
  /** Pane and tab lifecycle events; `onClose` when the stream ends. */
  subscribeStructure(onEvent: (workspaceId: string | null) => void, onClose: () => void): () => void {
    return herdrSubscribe(
      [
        { type: 'pane.created' },
        { type: 'pane.closed' },
        { type: 'pane.exited' },
        { type: 'tab.focused' },
        { type: 'tab.created' },
        { type: 'tab.closed' },
        { type: 'tab.moved' },
      ],
      (ev) => onEvent(eventWorkspaceId(ev)),
      onClose,
    );
  },
  /** `%3` in workspace `w1` to the backend's own pane ref. */
  refOf: toHerdrPaneId,
  /** The backend's pane ref back to `%N`, or null when it is not one. */
  paneIdOf: toTmuxPaneId,
  openStream(
    ref: string,
    size: { cols: number; rows: number } | null,
    handlers: PaneControllerHandlers,
  ): PaneStream {
    return new PaneController(ref, size, handlers);
  },
  /** The name of the pane's foreground process leader, or '' when unknown. */
  async foregroundProcess(ref: string): Promise<string> {
    const res = await herdrRpc<{
      process_info?: { foreground_processes?: Array<{ name?: string }> };
    }>('pane.process_info', { pane_id: ref });
    return res.process_info?.foreground_processes?.[0]?.name ?? '';
  },
  /** Split and focus the new pane; returns its ref, or undefined. */
  async splitPane(ref: string, direction: 'h' | 'v'): Promise<string | undefined> {
    const res = await herdrRpc<{ pane?: { pane_id?: string } }>('pane.split', {
      target_pane_id: ref,
      direction: direction === 'h' ? 'right' : 'down',
      focus: true,
    });
    return res.pane?.pane_id;
  },
  async closePane(ref: string): Promise<void> {
    await herdrRpc('pane.close', { pane_id: ref });
  },
  async focusPane(ref: string): Promise<void> {
    await herdrRpc('pane.focus', { pane_id: ref });
  },
};

/** One pane's live stream: output to `handlers`, input and size back. */
export interface PaneStream {
  readonly herdrPaneId: string;
  input(data: Buffer): void;
  resize(cols: number, rows: number): void;
  readonly isAlive: boolean;
  kill(): void;
}

export type ControlTransport = typeof herdrTransport;
