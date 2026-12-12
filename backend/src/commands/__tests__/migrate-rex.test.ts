import { describe, expect, test } from 'bun:test';
import { conversationsContinuedSince, isOnRex, planMigration } from '../migrate-rex';

describe('planMigration', () => {
  const saved: Parameters<typeof planMigration>[0] = {
    workspaces: [
      {
        id: 'w1',
        custom_name: 'work',
        identity_cwd: '/w',
        active_tab: 1,
        tabs: [
          {
            custom_name: null,
            layout: { Split: { direction: 'Horizontal', ratio: 0.6, first: { Pane: 1 }, second: { Pane: 2 } } },
            panes: {
              '1': { cwd: '/w', managed_agent_kind: 'claude', agent_session: { agent: 'claude', kind: 'id', value: 'abc' } },
              '2': { cwd: '/w/sub' },
            },
          },
          { custom_name: 'notes', layout: { Pane: 3 }, panes: { '3': { cwd: '/n', managed_agent_kind: 'hermes' } } },
        ],
      },
      { id: 'w2', custom_name: null, identity_cwd: '/home/u/repos', tabs: [{ layout: { Pane: 4 }, panes: { '4': {} } }] },
    ],
  };

  test('keeps the order, labels, splits and the tab that was active', () => {
    const plan = planMigration(saved);
    expect(plan.map((w) => w.label)).toEqual(['work', 'repos']);
    expect(plan[0].activeTab).toBe(1);
    expect(plan[0].windows[1].label).toBe('notes');
    const split = plan[0].windows[0].layout as { split: { direction: string; ratio: number } };
    expect(split.split.direction).toBe('horizontal');
    expect(split.split.ratio).toBe(0.6);
  });

  test('resumes an agent on its own conversation, and starts one fresh when the id is unknown', () => {
    const plan = planMigration(saved);
    expect(plan[0].windows[0].panes[0].command).toBe("command claude -r 'abc'");
    expect(plan[0].windows[0].panes[1].command).toBeUndefined();
    expect(plan[0].windows[1].panes[0].command).toBe('command hermes');
  });

  describe('isOnRex', () => {
    const none = { labels: new Set<string>(), conversations: new Set<string>() };

    test('by its label', () => {
      const [work] = planMigration(saved);
      expect(isOnRex(work, { ...none, labels: new Set(['work']) })).toBe(true);
      expect(isOnRex(work, none)).toBe(false);
    });

    // Renamed after it moved: the conversation is what still matches.
    test('by a conversation open in a block, whatever the session is called now', () => {
      const [work, repos] = planMigration(saved);
      expect(isOnRex(work, { ...none, conversations: new Set(['abc']) })).toBe(true);
      expect(isOnRex(repos, { ...none, conversations: new Set(['abc']) })).toBe(false);
    });

    // Moved, then closed on Rex: nothing is open, but the conversation went on after herdr stopped.
    test('by a conversation that went on after herdr stopped', () => {
      const [work, repos] = planMigration(saved);
      expect(isOnRex(work, { ...none, continued: new Set(['abc']) })).toBe(true);
      expect(isOnRex(repos, { ...none, continued: new Set(['abc']) })).toBe(false);
    });
  });

  describe('conversationsContinuedSince', () => {
    const plan = planMigration({
      workspaces: [
        {
          id: 'w1',
          custom_name: 'a',
          tabs: [
            {
              layout: { Split: { direction: 'Horizontal', first: { Pane: 1 }, second: { Pane: 2 } } },
              panes: {
                '1': { agent_session: { agent: 'claude', value: 'c-new' } },
                '2': { agent_session: { agent: 'codex', value: 'x-old' } },
              },
            },
          ],
        },
        {
          id: 'w2',
          custom_name: 'b',
          tabs: [{ layout: { Pane: 3 }, panes: { '3': { agent_session: { agent: 'claude', value: 'c-old' } } } }],
        },
      ],
    });

    test('asks each agent about its own conversations and keeps those written after the save', async () => {
      const asked: { claude?: string[]; threads?: [string, string[]][] } = {};
      const continued = await conversationsContinuedSince(plan, 1000, {
        claude: async (ids) => {
          asked.claude = ids;
          return new Map([['c-new', 2000], ['c-old', 500]]);
        },
        threads: async (byAgent) => {
          asked.threads = [...byAgent];
          return new Map([['x-old', 1000]]);
        },
      });
      expect(asked.claude).toEqual(['c-new', 'c-old']);
      expect(asked.threads).toEqual([['codex', ['x-old']]]);
      expect([...continued]).toEqual(['c-new']);
    });

    test('a conversation no store knows counts as not continued', async () => {
      const continued = await conversationsContinuedSince(plan, 1000, {
        claude: async () => new Map(),
        threads: async () => new Map(),
      });
      expect(continued.size).toBe(0);
    });
  });
});
