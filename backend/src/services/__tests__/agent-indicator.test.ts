import { describe, expect, it } from 'bun:test';
import { agentStatusToIndicator, isUnseen, paneIndicatorState, programIndicatorOf, sessionStateOf } from '../session-list';

/**
 * herdr's own agent detection drives the indicator, so the
 * status-transition hooks (PreToolUse / UserPromptSubmit) are gone. These lock
 * in the mapping and the "don't ask for hooks we no longer need" contract.
 */
describe('agentStatusToIndicator', () => {
  it('maps herdr agent states to indicator states', () => {
    // Verified against Claude 2.x on herdr 0.7.3 (probe: idle -> working ->
    // blocked at an AskUserQuestion prompt -> done).
    expect(agentStatusToIndicator('working')).toBe('processing');
    expect(agentStatusToIndicator('blocked')).toBe('waiting_input');
    expect(agentStatusToIndicator('idle')).toBe('completed');
    expect(agentStatusToIndicator('done')).toBe('completed');
  });

  it('falls through on states it cannot interpret', () => {
    // `unknown` = no agent on the pane. A future herdr may add states; guessing
    // would show a confidently wrong indicator, so the caller must fall back.
    expect(agentStatusToIndicator('unknown')).toBeNull();
    expect(agentStatusToIndicator(undefined)).toBeNull();
    expect(agentStatusToIndicator('thinking_very_hard')).toBeNull();
  });
});

describe('sessionStateOf', () => {
  it('reports working only while the agent is processing', () => {
    expect(sessionStateOf('processing')).toBe('working');
  });

  it('reports a question waiting on the user as waiting_input', () => {
    expect(sessionStateOf('waiting_input')).toBe('waiting_input');
  });

  it('reports a finished turn as idle, whoever has the workspace focused', () => {
    expect(sessionStateOf('completed')).toBe('idle');
    expect(sessionStateOf('idle')).toBe('idle');
  });

  it('reports a workspace with no agent as idle', () => {
    expect(sessionStateOf(undefined)).toBe('idle');
  });
});

describe('isUnseen', () => {
  const pane = (agentStatus?: string) => ({ blockId: 'block:a', agentStatus, finishedAt: 1 });
  const nobody = { isSeen: () => false };
  const somebody = { isSeen: () => true };

  it('is a finish nobody has looked at', () => {
    expect(isUnseen(pane('done'), nobody)).toBe(true);
    expect(isUnseen(pane('done'), somebody)).toBeUndefined();
  });

  it('says nothing about a pane that has not finished', () => {
    for (const status of ['idle', 'working', 'blocked', 'unknown', undefined]) {
      expect(isUnseen(pane(status), nobody)).toBeUndefined();
    }
  });
});

describe('paneIndicatorState', () => {
  it('never lets a stale hook override outrank a live herdr status', () => {
    // Repro of the false permission-pending badge: PostToolUse/AskUserQuestion set a
    // waiting_input override (24h TTL), the user answered, and Claude kept
    // working — nothing fires to clear the override until Stop, but herdr
    // already reports `working`.
    expect(
      paneIndicatorState({
        paneAgent: 'claude',
        paneAgentStatus: 'working',
        sessionIndicator: 'processing',
        hookState: 'waiting_input',
      }),
    ).toBe('processing');
  });

  it('shows waiting_input when herdr itself reports blocked', () => {
    expect(
      paneIndicatorState({
        paneAgent: 'claude',
        paneAgentStatus: 'blocked',
        sessionIndicator: 'waiting_input',
        hookState: null,
      }),
    ).toBe('waiting_input');
  });

  it('does not remap a completed Claude pane to waiting_input', () => {
    // The tmux-era pane list showed idle-at-prompt as waiting_input; today
    // that state pulses yellow and derives the card's permission-pending badge, so a
    // finished turn must stay `completed` even while a stale override lives.
    expect(
      paneIndicatorState({
        paneAgent: 'claude',
        paneAgentStatus: 'done',
        sessionIndicator: 'completed',
        hookState: 'waiting_input',
      }),
    ).toBe('completed');
  });

  it('falls back to the session indicator when herdr has no status for a Claude pane', () => {
    expect(
      paneIndicatorState({
        paneAgent: 'claude',
        paneAgentStatus: undefined,
        sessionIndicator: 'processing',
        hookState: null,
      }),
    ).toBe('processing');
  });

  it('lets a working thread agent outrank the hook that said it finished', () => {
    // A pane whose hooks register only `Stop` hears "finished" and nothing
    // else, so that hook must not outrank the pane's own `working`.
    expect(
      paneIndicatorState({
        paneAgent: 'pi',
        paneAgentStatus: 'working',
        sessionIndicator: 'completed',
        hookState: 'completed',
      }),
    ).toBe('processing');
    expect(
      paneIndicatorState({
        paneAgent: 'codex',
        paneAgentStatus: 'working',
        sessionIndicator: 'processing',
        hookState: 'completed',
      }),
    ).toBe('processing');
  });

  it('falls back to the hook for an agent herdr has no status for', () => {
    // Grok has no herdr integration, so the hook is all there is.
    expect(
      paneIndicatorState({
        paneAgent: 'grok',
        paneAgentStatus: undefined,
        sessionIndicator: 'completed',
        hookState: 'processing',
      }),
    ).toBe('processing');
    expect(
      paneIndicatorState({
        paneAgent: 'pi',
        paneAgentStatus: 'idle',
        sessionIndicator: 'completed',
        hookState: null,
      }),
    ).toBe('completed');
    expect(
      paneIndicatorState({
        paneAgent: 'codex',
        paneAgentStatus: undefined,
        sessionIndicator: 'completed',
        hookState: null,
      }),
    ).toBe('idle');
  });

  it('reports idle for panes with no agent', () => {
    expect(
      paneIndicatorState({
        paneAgent: undefined,
        paneAgentStatus: 'working',
        sessionIndicator: 'processing',
        hookState: 'processing',
      }),
    ).toBe('idle');
  });
});

describe('programIndicatorOf', () => {
  const programStatus = (status: 'idle' | 'working' | 'blocked' | 'done') => ({ app: 'kimi-code', status });

  it('reads what the program reports', () => {
    expect(programIndicatorOf({ programStatus: programStatus('working') })).toBe('processing');
    expect(programIndicatorOf({ programStatus: programStatus('blocked') })).toBe('waiting_input');
    expect(programIndicatorOf({ programStatus: programStatus('done') })).toBe('completed');
  });

  it('is nothing for a plain shell, and never speaks for an agent', () => {
    expect(programIndicatorOf({})).toBeUndefined();
    expect(programIndicatorOf({ agent: 'claude', programStatus: programStatus('blocked') })).toBeUndefined();
  });
});
