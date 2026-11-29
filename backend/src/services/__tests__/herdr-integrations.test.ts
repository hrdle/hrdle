import { describe, expect, test } from 'bun:test';
import { integrationIssues, parseIntegrationStatus } from '../herdr-integrations';

const STATUS = `pi: not installed (/home/u/.pi/agent/extensions/herdr-agent-state.ts)
claude: outdated (v9 < v11) (/home/u/.claude/hooks/herdr-agent-state.sh)
codex: outdated (v8 < v10) (/home/u/.codex/herdr-agent-state.sh)
copilot: not installed (/home/u/.copilot/hooks/herdr-agent-state.sh)
opencode: current (v13) (/home/u/.config/opencode/plugins/herdr-agent-state.js)
letta (experimental): not installed (/home/u/.letta/hooks/herdr-agent-session.sh)
`;

describe('parseIntegrationStatus', () => {
  test('reads outdated and not-installed lines, and passes over the rest', () => {
    const states = parseIntegrationStatus(STATUS);
    expect(states.get('claude')).toEqual({ state: 'outdated', installed: 9, latest: 11 });
    expect(states.get('pi')).toEqual({ state: 'missing' });
    expect(states.has('opencode')).toBe(false);
    expect(states.has('letta')).toBe(false);
  });
});

describe('integrationIssues', () => {
  test('reports outdated ones, and missing ones only for agents this machine has', () => {
    const states = parseIntegrationStatus(STATUS);
    const onMachine = new Set(['claude', 'codex', 'opencode']);
    expect(integrationIssues(states, (a) => onMachine.has(a))).toEqual([
      { agent: 'claude', target: 'claude', state: 'outdated', installed: 9, latest: 11 },
      { agent: 'codex', target: 'codex', state: 'outdated', installed: 8, latest: 10 },
    ]);
    onMachine.add('pi');
    expect(integrationIssues(states, (a) => onMachine.has(a)).map((i) => i.target)).toContain('pi');
  });

  test('says nothing about agents Hrdle does not run', () => {
    const states = parseIntegrationStatus(STATUS);
    expect(integrationIssues(states, () => true).some((i) => i.target === 'copilot')).toBe(false);
  });
});
