import { describe, expect, test } from 'bun:test';
import type { ExtendedSessionResponse } from '../../../../shared/types';
import type { UsageLimits } from '../anthropic-usage';
import { splitLines } from '../../../../glasses/src/metrics';
import { tIn } from '../../i18n';
import { composeGlassesWidget, displayName, fit } from '../glasses-widget';

/** The card as the panel lays it out: a 320px container, ten 28px rows. */
const cardRows = (card: string) => splitLines(card, 320);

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

  test('a program that is not an agent waits for input, of no kind it names', () => {
    const blocks = [{ blockId: 'b', isActive: true, program: 'kimi-code', indicatorState: 'waiting_input' as const }];
    const data = composeGlassesWidget([ws('w', 'build', { indicatorState: 'waiting_input', blocks })], null, label);
    expect(data.needs.split('\n')).toEqual(['widget.needsYou(1)', '・build widget.input']);
  });

  test('a long name is cut before the kind of answer is', () => {
    const lines = composeGlassesWidget(
      [ws('w', 'とても長いワークスペースの名前がここにある', { indicatorState: 'waiting_input', waitingToolName: 'AskUserQuestion' })],
      null,
      (key) => (key === 'widget.question' ? '質問' : key),
    ).needs.split('\n');
    expect(lines[1].endsWith('… 質問')).toBe(true);
  });

  test('with nothing waiting, a state name is never broken across rows', () => {
    for (const lang of ['ja', 'en']) {
      const card = composeGlassesWidget(
        [ws('w', 'build', { indicatorState: 'processing' })],
        null,
        (key, params) => tIn(lang, key, params),
      ).card;
      const [first, second] = cardRows(card);
      expect(first).toBe(tIn(lang, 'widget.needsNone'));
      expect(second).toBe('Working 1 / Done · unseen 0');
    }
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

describe('the card', () => {
  test('gives the main the room when nothing waits', () => {
    const reply = 'あ'.repeat(200);
    const idle = composeGlassesWidget([ws('m', 'main', { main: true, mainReply: { text: reply } })], null, label).card;
    const busy = composeGlassesWidget(
      [
        ws('m', 'main', { main: true, mainReply: { text: reply } }),
        ws('w1', 'a', { indicatorState: 'waiting_input' }),
        ws('w2', 'b', { indicatorState: 'waiting_input' }),
      ],
      null,
      label,
    ).card;
    // The stub's labels are too wide to share a row, so they take one each.
    expect(idle.split('\n').slice(0, 2)).toEqual(['widget.needsNone', 'widget.status(0,0)']);
    expect(busy.split('\n').slice(0, 4)).toEqual([
      'widget.needsYou(2)',
      '・a widget.permission',
      '・b widget.permission',
      'widget.status(0,0)',
    ]);
    expect(busy.split('\n')[4]).toBe('');
    const replyOf = (card: string) => card.split('\n').at(-1) ?? '';
    expect(replyOf(idle).length).toBeGreaterThan(replyOf(busy).length);
    // Measured, not estimated: the head takes the rows it draws in, so the
    // reply fills every row below the empty one and ends in the ellipsis.
    expect(idle.split('\n')[2]).toBe('');
    expect(replyOf(idle).startsWith('widget.main あ')).toBe(true);
    expect(replyOf(idle).endsWith('…')).toBe(true);
    expect(cardRows(idle)).toHaveLength(10);
    expect(cardRows(busy)).toHaveLength(10);
  });

  test('ends with the usage windows on the last row, taking that row from the reply', () => {
    const main = ws('m', 'main', { main: true, mainReply: { text: 'あ'.repeat(200) } });
    const without = cardRows(composeGlassesWidget([main], null, label).card);
    const rows = cardRows(composeGlassesWidget([main], usage, label).card);
    expect(rows).toHaveLength(10);
    expect(rows.at(-1)).toBe('widget.usage(42,18)');
    expect(rows.at(-2)?.endsWith('…')).toBe(true);
    expect(rows.slice(0, -2)).toEqual(without.slice(0, -2));
  });

  test('a short reply leaves the usage line on the last row all the same', () => {
    const card = composeGlassesWidget([ws('m', 'main', { main: true, mainReply: { text: 'OK' } })], usage, label).card;
    const rows = cardRows(card);
    expect(rows).toHaveLength(10);
    expect(rows).toContain('widget.main OK');
    expect(rows.at(-1)).toBe('widget.usage(42,18)');
  });

  test('without usage there is no usage line', () => {
    const card = composeGlassesWidget([ws('m', 'main', { main: true })], null, label).card;
    expect(card.split('\n').at(-1)).toBe('widget.mainNone');
  });

  test('the byte cap cuts the reply, not the usage line', () => {
    const card = composeGlassesWidget([ws('m', 'main', { main: true, mainReply: { text: '漢'.repeat(400) } })], usage, label).card;
    expect(card.split('\n').at(-1)).toBe('widget.usage(42,18)');
    expect(cardRows(card)).toHaveLength(10);
    expect(new TextEncoder().encode(card).length).toBeLessThanOrEqual(512);
  });

  test('stays inside the refreshed-text byte cap', () => {
    const data = composeGlassesWidget([ws('m', 'main', { main: true, mainReply: { text: '漢'.repeat(400) } })], null, label);
    expect(new TextEncoder().encode(data.card).length).toBeLessThanOrEqual(512);
  });
});

describe('the clock', () => {
  const ja = (key: string, params?: Record<string, string | number>) =>
    key === 'widget.weekdays'
      ? '日,月,火,水,木,金,土'
      : `${params?.month}/${params?.day}(${params?.weekday}) ${params?.time}`;

  test('date, weekday and time to the minute, on the server clock', () => {
    const data = composeGlassesWidget([], null, ja, new Date(2026, 11, 5, 18, 4, 59));
    expect(data.clock).toBe('12/5(土) 18:04');
  });
});

describe('the expanded view', () => {
  test('the groups come first and the main takes the lines left', () => {
    const data = composeGlassesWidget(
      [
        ws('m', 'main', { main: true, mainReply: { text: 'あ'.repeat(300) } }),
        ws('w', 'build', { indicatorState: 'processing' }),
      ],
      null,
      label,
    );
    const lines = data.expanded.split('\n');
    expect(lines[0]).toBe('widget.groupWorking build');
    expect(lines[1]).toBe('');
    expect(lines[2].startsWith('widget.main あ')).toBe(true);
    // Six 50-unit lines of Japanese is past the 512-byte cap, so the cap is
    // what ends it.
    expect(lines[2].endsWith('…')).toBe(true);
    expect(new TextEncoder().encode(data.expanded).length).toBeLessThanOrEqual(512);
  });
});
