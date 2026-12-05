import { describe, expect, test } from 'bun:test';
import type { ExtendedSessionResponse } from '../../../../shared/types';
import type { UsageLimits } from '../anthropic-usage';
import { composeGlassesWidget, displayName, fit } from '../glasses-widget';

const label = (key: string, params?: Record<string, string | number>) =>
  params ? `${key}(${Object.values(params).join(',')})` : key;

function ws(id: string, name: string, extra: Partial<ExtendedSessionResponse> = {}): ExtendedSessionResponse {
  return { id, name, state: 'idle', createdAt: '', lastAccessedAt: '', ...extra } as ExtendedSessionResponse;
}

const usage = {
  fiveHour: { utilization: 41.6 },
  sevenDay: { utilization: 18.2 },
} as UsageLimits;

describe('composeGlassesWidget', () => {
  test('leads with what is waiting, naming each and what kind of answer it needs', () => {
    const data = composeGlassesWidget(
      [
        ws('w1', 'フレーム設計 — 作業中', { indicatorState: 'waiting_input', waitingToolName: 'AskUserQuestion' }),
        ws('w2', 'PayPay送金', { indicatorState: 'waiting_input', waitingToolName: 'Bash' }),
        ws('w3', 'build', { indicatorState: 'processing' }),
      ],
      usage,
      label,
    );
    expect(data.needs.split('\n')).toEqual([
      'widget.needsYou(2)',
      '・フレーム設計 widget.question',
      '・PayPay送金 widget.permission',
    ]);
    expect(data.status).toBe('widget.status(1,0)');
    expect(data.usage).toBe('widget.usage(42,18)');
  });

  test('a long name is cut before the kind of answer is', () => {
    const lines = composeGlassesWidget(
      [ws('w', 'とても長いワークスペースの名前がここにある', { indicatorState: 'waiting_input', waitingToolName: 'AskUserQuestion' })],
      null,
      (key) => (key === 'widget.question' ? '質問' : key),
    ).needs.split('\n');
    expect(lines[1].endsWith('… 質問')).toBe(true);
  });

  test('past three waiting workspaces the rest is a count', () => {
    const waiting = ['a', 'b', 'c', 'd', 'e'].map((n) => ws(n, n, { indicatorState: 'waiting_input' }));
    const lines = composeGlassesWidget(waiting, null, label).needs.split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe('widget.more(2)');
  });

  test('the main is reported apart and never counted as waiting', () => {
    const data = composeGlassesWidget(
      [
        ws('m', 'main', { main: true, indicatorState: 'waiting_input', mainReply: { text: 'Merged #748.\nMac waits.' } }),
        ws('lost', 'gone', { state: 'lost', indicatorState: 'waiting_input' }),
      ],
      null,
      label,
    );
    expect(data.needs).toBe('widget.needsNone');
    expect(data.main).toBe('widget.main\nMerged #748. Mac waits.');
    expect(data.mainWide).toBe('widget.main Merged #748. Mac waits.');
    expect(data.usage).toBe('');
  });

  test('the expanded view lists only groups that have anyone in them', () => {
    const data = composeGlassesWidget(
      [ws('w1', 'a', { indicatorState: 'processing' }), ws('w2', 'b', { indicatorState: 'completed', unseen: true })],
      null,
      label,
    );
    expect(data.groups).toBe('widget.groupUnseen b\nwidget.groupWorking a');
  });
});

describe('displayName', () => {
  test('drops the status suffix the naming convention appends', () => {
    expect(displayName(ws('w', '通知の重複対処 — 中断（実機確認待ち）'))).toBe('通知の重複対処');
    expect(displayName(ws('w', 'plain'))).toBe('plain');
  });
});

describe('fit', () => {
  test('counts full-width characters as two and marks the cut', () => {
    expect(fit('あいうえお', 6)).toBe('あい…');
    expect(fit('abc', 6)).toBe('abc');
    expect(fit('あいう', 6)).toBe('あいう');
  });
});
