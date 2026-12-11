/**
 * Background work, as Claude Code's own footer counts it.
 *
 * The last line of its screen reads `auto mode on · 1 shell` while a
 * background command is running (measured on Claude Code under herdr 0.9.5),
 * and that line is the only place the count is published: the transcript
 * records each start and stop, so a count from it has to replay every one and
 * is wrong the moment one is missed.
 *
 * The footer is whatever sits under the input box's bottom rule. Anything above
 * it is the conversation or the prompt being typed, where "2 shells" is just
 * words somebody wrote.
 */
/**
 * A rule of the input box. While a teammate is the message target, Claude Code
 * writes its name into the top one (`──── @fable-beauty ─`).
 */
export const INPUT_RULE = /^[\s─━]*[─━]{10,}(?: [^─━]+ [─━]+)?[\s─━]*$/;
const COUNT = /^\d+ [a-z]+(?: [a-z]+)?$/;
const FOOTER_MAX_LINES = 4;

/**
 * The lines under the input box's bottom rule, or null when the screen is not
 * showing the input box.
 */
export function claudeFooterLines(screen: string): string[] | null {
  const lines = screen.split('\n').map((l) => l.replace(/\r$/, ''));
  let rule = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (INPUT_RULE.test(lines[i] ?? '')) {
      rule = i;
      break;
    }
  }
  if (rule < 0) return null;
  const footer = lines.slice(rule + 1).filter((l) => l.trim().length > 0);
  // A screen whose last rule is far above the bottom is not showing the input
  // box at all - a dialog, a full-screen diff - and what follows is not a footer.
  if (footer.length === 0 || footer.length > FOOTER_MAX_LINES) return null;
  return footer;
}

export function parseClaudeBackground(screen: string): string[] {
  const footer = claudeFooterLines(screen);
  if (!footer) return [];
  const out: string[] = [];
  for (const line of footer) {
    for (const part of line.split('·')) {
      const text = part.trim();
      if (COUNT.test(text)) out.push(text);
    }
  }
  return out;
}

const REFRESH_AFTER_MS = 10_000;

/**
 * The count per pane, read off the list's critical path.
 *
 * Reading every Claude pane's screen took 110ms for 22 panes (measured), and
 * the session list is rebuilt every five seconds and on every status change.
 * So a build takes whatever was read last and starts the next read without
 * waiting for it; a badge is at most one refresh behind.
 */
interface ScreenEntry {
  at: number;
  value: string[];
  asking: boolean;
  /** herdr's status for the pane when the screen was read. */
  readIn?: string;
  /** herdr's status when the pane was last asked about. */
  seenIn?: string;
  reading: boolean;
}

export class ClaudeBackgroundReader {
  private cache = new Map<string, ScreenEntry>();

  /**
   * @param isAsking whether a screen is a question waiting on the person. The
   * same read answers it, so a pane's screen is fetched once for both.
   */
  constructor(
    private readScreen: (herdrPaneId: string) => Promise<string | null>,
    private isAsking: (screen: string) => boolean = () => false,
  ) {}

  /**
   * @param status herdr's status for the pane now. A change re-reads at once:
   * a question appearing or going away is what moves it.
   */
  get(herdrPaneId: string, now: number, status?: string): string[] {
    const entry = this.entry(herdrPaneId);
    const moved = status !== undefined && status !== entry.seenIn;
    entry.seenIn = status;
    if (!entry.reading && (moved || now - entry.at >= REFRESH_AFTER_MS)) void this.read(herdrPaneId, entry);
    return entry.value;
  }

  /**
   * Whether the last read showed a question, and only if it was read while the
   * pane was in the status it is in now: a question dismissed with Esc leaves
   * the pane `done`, and the read from before that still shows it.
   */
  asking(herdrPaneId: string, status?: string): boolean {
    const entry = this.cache.get(herdrPaneId);
    return !!entry?.asking && entry.readIn === status;
  }

  /** Read now rather than on the next schedule: after a key that may have stopped a task. */
  async refresh(herdrPaneId: string): Promise<void> {
    const entry = this.entry(herdrPaneId);
    if (!entry.reading) await this.read(herdrPaneId, entry);
  }

  private entry(herdrPaneId: string) {
    let entry = this.cache.get(herdrPaneId);
    if (!entry) {
      entry = { at: 0, value: [], asking: false, reading: false };
      this.cache.set(herdrPaneId, entry);
    }
    return entry;
  }

  private read(herdrPaneId: string, target: ScreenEntry): Promise<void> {
    target.reading = true;
    const readIn = target.seenIn;
    return this.readScreen(herdrPaneId)
      .then((screen) => {
        if (!screen) {
          target.value = [];
          target.asking = false;
          return;
        }
        target.asking = this.isAsking(screen);
        target.readIn = readIn;
        // A panel drawn in the input box's place (the task list itself) hides
        // the footer; that says nothing about the count, so it stands.
        if (claudeFooterLines(screen) === null) return;
        target.value = parseClaudeBackground(screen);
      })
      .catch(() => {
        target.value = [];
        target.asking = false;
      })
      .finally(() => {
        target.at = Date.now();
        target.reading = false;
      });
  }

  retain(livePaneIds: Set<string>): void {
    for (const id of this.cache.keys()) {
      if (!livePaneIds.has(id)) this.cache.delete(id);
    }
  }
}
