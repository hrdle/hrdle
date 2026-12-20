/**
 * What the G2 dashboard widget shows, composed here as finished lines.
 *
 * The widget is declarative: the Even app fetches a JSON object every minute or
 * more and drops each string into a text container, with no expressions and no
 * way to measure. So everything a screen would normally decide - grouping,
 * truncation, which workspace is worth a line - is decided on this side, and a
 * change to it ships with the server rather than with an ehpk and a review.
 */

import { splitLines } from '../../../glasses/src/metrics';
import { boardPaneOf, groupSessionsForBoard } from '../../../shared/board-groups';
import type { ExtendedSessionResponse } from '../../../shared/types';
import { t } from '../i18n';
import type { UsageLimits } from './anthropic-usage';

export interface GlassesWidgetData {
  /**
   * Card, whole: what waits on the wearer, the counts, the main's reply in
   * every line left, and Claude's usage windows last when they could be read.
   * The layout cannot resize a container by its content, so the card is one
   * container and the lines are shared out here: with nothing waiting, the
   * main gets the room.
   */
  card: string;
  /** Card: what is waiting on the wearer, headed by its count. */
  needs: string;
  /** Card: how many are working and how many finished unseen. */
  status: string;
  /** Card: the main's latest reply. */
  main: string;
  /**
   * Expanded, above its footer: one line per group that has anyone in it,
   * then the main's reply in every line left - shared out here for the same
   * reason as the card.
   */
  expanded: string;
  /** Expanded: one line per group that has anyone in it. */
  groups: string;
  /** Expanded: the main's latest reply, on a wider line. */
  mainWide: string;
  /** Expanded: Claude's usage windows, empty when they could not be read. */
  usage: string;
  /**
   * Expanded: date, weekday and time on this server's clock. As of the fetch,
   * and the Even app fetches no more than once a minute, so it can run a
   * minute or two behind; minutes are all it claims.
   */
  clock: string;
}

/**
 * Line widths in half-width units. The panel's font is proportional and the
 * widget cannot measure, so these are a little under what the containers hold
 * (320 and 528 px at size 20); the container clips whatever still overflows.
 */
const CARD_UNITS = 30;
const WIDE_UNITS = 50;
const CARD_NAMES = 3;
/** The card's one container: 280px at a 28px line height. */
const CARD_LINES = 10;
/**
 * The card container's width. Its lines are measured with the panel's own
 * advances rather than counted in units: a unit count has to err short to be
 * safe, and the line it wastes is a gap above the usage line that is meant to
 * sit on the container's last row.
 */
const CARD_PX = 320;
/** Lines the main's reply gets: under its heading on the card, beside it when expanded. */
const CARD_REPLY_LINES = 3;
const WIDE_REPLY_LINES = 3;
/** Expanded's upper container: 224px at a 28px line height, above the footer. */
const WIDE_LINES = 8;
/** Refreshed text is capped at 512 UTF-8 bytes per container. */
const MAX_BYTES = 500;

type Label = (key: string, params?: Record<string, string | number>) => string;

export function composeGlassesWidget(
  sessions: ExtendedSessionResponse[],
  usage: UsageLimits | null,
  label: Label = t,
  now: Date = new Date(),
): GlassesWidgetData {
  const main = sessions.find((s) => s.main);
  const board = groupSessionsForBoard(sessions.filter((s) => !s.main && s.state !== 'lost'));

  const waiting = board.needsYou;
  const needsLines = waiting.length === 0
    ? [label('widget.needsNone')]
    : [
        label('widget.needsYou', { count: waiting.length }),
        ...waiting.slice(0, CARD_NAMES).map((s) => {
          // The name gives way, not the kind: which answer is wanted is the
          // part that decides whether to reach for the phone.
          const kind = waitKind(s, label);
          return `・${fit(displayName(s), CARD_UNITS - width(kind) - 3)} ${kind}`;
        }),
        ...(waiting.length > CARD_NAMES ? [label('widget.more', { count: waiting.length - CARD_NAMES })] : []),
      ];

  const reply = main?.mainReply?.text.replace(/\s+/g, ' ').trim();

  const groupLines = (
    [
      ['groupNeedsYou', board.needsYou],
      ['groupUnseen', board.unseen],
      ['groupWorking', board.working],
    ] as const
  )
    .filter(([, list]) => list.length > 0)
    .map(([key, list]) => fit(`${label(`widget.${key}`)} ${list.map(displayName).join(' / ')}`, WIDE_UNITS));

  const status = label('widget.status', { working: board.working.length, unseen: board.unseen.length });
  const usageLine = usage
    ? label('widget.usage', {
        fiveHour: Math.round(usage.fiveHour.utilization),
        sevenDay: Math.round(usage.sevenDay.utilization),
      })
    : '';
  const rows = (text: string) => splitLines(text, CARD_PX).length;
  // Nothing waiting and the counts share a row only when they fit on it: a
  // wrap would break "Done · unseen" in two.
  const quiet = `${label('widget.needsNone')} / ${status}`;
  const head =
    waiting.length > 0 ? [...needsLines, status] : rows(quiet) === 1 ? [quiet] : [label('widget.needsNone'), status];
  const usageRows = usageLine ? rows(usageLine) : 0;
  // One empty line sets the main's reply apart from the state above it.
  const replyRows = Math.max(1, CARD_LINES - rows(head.join('\n')) - 1 - usageRows);
  const cardBody = capBytes(
    [
      ...head,
      '',
      // The heading leads the reply's first line rather than taking one of its own.
      reply ? fitRows(`${label('widget.main')} ${reply}`, replyRows) : label('widget.mainNone'),
    ].join('\n'),
    // The byte cap cuts the reply, never the usage line after it; the
    // allowance covers the newlines that push it down.
    MAX_BYTES - (usageLine ? byteLength(usageLine) + CARD_LINES : 0),
  );
  // The usage line goes on the container's last row, however short the reply.
  const card = usageLine
    ? `${cardBody}${'\n'.repeat(Math.max(1, CARD_LINES - rows(cardBody) - usageRows + 1))}${usageLine}`
    : cardBody;

  const groupsOrNone = groupLines.length > 0 ? groupLines : [label('widget.needsNone')];
  const wideReplyLines = Math.max(1, WIDE_LINES - groupsOrNone.length - 1);
  const expanded = [
    ...groupsOrNone,
    '',
    reply ? fit(`${label('widget.main')} ${reply}`, WIDE_UNITS * wideReplyLines) : label('widget.mainNone'),
  ];

  return {
    card,
    expanded: capBytes(expanded.join('\n')),
    needs: capBytes(needsLines.join('\n')),
    status,
    main: capBytes(reply ? `${label('widget.main')}\n${fit(reply, CARD_UNITS * CARD_REPLY_LINES)}` : label('widget.mainNone')),
    groups: capBytes((groupLines.length > 0 ? groupLines : [label('widget.needsNone')]).join('\n')),
    mainWide: capBytes(reply ? fit(`${label('widget.main')} ${reply}`, WIDE_UNITS * WIDE_REPLY_LINES) : label('widget.mainNone')),
    usage: usageLine,
    clock: clock(now, label),
  };
}

function clock(now: Date, label: Label): string {
  const weekday = label('widget.weekdays').split(',')[now.getDay()] ?? '';
  const time = `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`;
  return label('widget.clock', { month: now.getMonth() + 1, day: now.getDate(), weekday, time });
}

/**
 * A workspace label without the status suffix the naming convention appends
 * (`— 作業中`, `— 完了済`, `— 中断（...）`): on a sixteen-character line the
 * suffix would take a third of it to say what the group heading already says.
 */
export function displayName(session: ExtendedSessionResponse): string {
  const name = session.name || session.id;
  return name.replace(/\s*[—–]\s*[^—–]*$/, '').trim() || name;
}

function waitKind(session: ExtendedSessionResponse, label: Label): string {
  // A program says only that it waits, not for which kind of answer.
  if (boardPaneOf(session)?.program) return label('widget.input');
  return session.waitingToolName === 'AskUserQuestion' ? label('widget.question') : label('widget.permission');
}

function charWidth(ch: string): number {
  return ch.charCodeAt(0) < 0x80 ? 1 : 2;
}

function width(text: string): number {
  let w = 0;
  for (const ch of text) w += charWidth(ch);
  return w;
}

/** Cut to `units` half-width units, counting anything outside ASCII as two. */
export function fit(text: string, units: number): string {
  if (width(text) <= units) return text;
  let used = 0;
  let out = '';
  for (const ch of text) {
    if (used + charWidth(ch) > units - 2) break;
    used += charWidth(ch);
    out += ch;
  }
  return `${out}…`;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Cut to what the card draws in `maxRows` rows, the ellipsis inside them. */
function fitRows(text: string, maxRows: number): string {
  if (splitLines(text, CARD_PX).length <= maxRows) return text;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (splitLines(`${chars.slice(0, mid).join('')}…`, CARD_PX).length <= maxRows) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join('')}…`;
}

function capBytes(text: string, max: number = MAX_BYTES): string {
  if (byteLength(text) <= max) return text;
  let out = '';
  for (const ch of text) {
    if (byteLength(`${out}${ch}…`) > max) break;
    out += ch;
  }
  return `${out}…`;
}
