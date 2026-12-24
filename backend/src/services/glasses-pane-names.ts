import { AGENT_PROVIDERS, type BlockInfo, type ExtendedSessionResponse } from '../../../shared/types';

function whatRuns(pane: BlockInfo): string {
  return (pane.agent ? AGENT_PROVIDERS[pane.agent]?.displayName : pane.program) || pane.currentCommand || 'Pane';
}

/**
 * Names the panes the glasses app would otherwise call by their id.
 *
 * With no label on a pane the app falls back to its tab's name, and to the
 * pane's id when that is a bare number or shared by several panes. A Rex id is
 * 42 characters, most of the header. Naming them here reaches the apps already
 * installed. Only the glasses' list gets these: a browser would take them for
 * names a person gave.
 */
export function withPaneNames(sessions: ExtendedSessionResponse[]): ExtendedSessionResponse[] {
  return sessions.map((session) => {
    const panes = session.blocks;
    if (!panes?.length) return session;
    const taken = new Set(panes.map((pane) => pane.label?.trim()).filter(Boolean));
    const blocks = panes.map((pane) => {
      if (pane.label?.trim()) return pane;
      const tab = session.windows?.find((w) => w.id === pane.windowId)?.label?.trim();
      const tabName = tab && !/^\d+$/.test(tab) ? tab : '';
      if (tabName && panes.filter((other) => other.windowId === pane.windowId).length === 1) return pane;
      const name = tabName ? `${tabName} ${whatRuns(pane)}` : whatRuns(pane);
      let label = name;
      for (let n = 2; taken.has(label); n++) label = `${name} ${n}`;
      taken.add(label);
      return { ...pane, label };
    });
    return { ...session, blocks };
  });
}
