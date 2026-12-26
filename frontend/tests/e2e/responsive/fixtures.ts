import type { Page, WebSocketRoute } from '@playwright/test';
import type { ConversationMessage } from '../../../../shared/types';
import { NOTICES } from '../../../src/utils/notices';

/**
 * Boots the SPA with a stubbed backend.
 *
 * These specs exist to catch layout regressions across viewports, so they must
 * run anywhere — including CI, where there is no backend and no herdr. Every
 * /api call is answered from here instead, and every WebSocket is refused.
 *
 * Refusing them is not tidiness. A socket that connects replaces every stub in
 * this file with whatever that server holds: run against a dev server pointed
 * at a real backend, specs failed on live data where the fixture supplies its
 * own. Nothing was wrong with the code, and the failures were reported as if
 * something were. A suite whose data depends on where the dev server happens to
 * point is not a suite, so the dependency is cut here rather than left to
 * whoever runs it.
 */

const SESSIONS = [
  {
    id: 'demo',
    name: 'demo',
    instanceId: 'demo-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastAccessedAt: '2026-01-01T00:00:00.000Z',
    state: 'idle',
    currentPath: '/home/dev/project',
    agent: 'claude',
    theme: 'default',
  },
  {
    id: 'notes',
    name: 'notes',
    instanceId: 'notes-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastAccessedAt: '2026-01-01T00:00:00.000Z',
    state: 'idle',
    currentPath: '/home/dev/notes',
    agent: 'codex',
    theme: 'ocean',
  },
];

/** Endpoint suffix -> JSON body. Anything unmatched falls back to `{}`. */
const ROUTES: Array<[RegExp, unknown]> = [
  [/\/api\/auth\/required$/, { required: false }],
  [/\/api\/auth\/me$/, { authenticated: true }],
  [/\/api\/workspaces$/, { sessions: SESSIONS }],
  [/\/api\/sessions(\?|$)/, { sessions: SESSIONS }],
  [/\/api\/peers$/, { peers: [] }],
  [/\/api\/notify\/hook-status$/, { missing: [] }],
];

export interface BootOptions {
  /** What `demo`'s agent is doing, as the sessions list reports it. */
  indicatorState?: 'processing' | 'waiting_input' | 'idle' | 'completed';
  /** The tool call it is on, as `claudeActivity` reads it from the transcript. */
  activity?: { tool: string; target?: string };
  /** Give `demo` a pane with an agent in it, which is what chat mode needs.
   *  Opt-in: with panes present a row renders differently, and the specs that
   *  measure the row were written without them. */
  withAgentPane?: boolean;
  /** A second agent pane in the same workspace, which draws a tab per pane on
   *  the phone. */
  withSecondAgentPane?: boolean;
  /** What the second pane is doing, as its own row of the sessions list
   *  reports it - and it becomes the picked pane.
   *
   *  Picked here rather than by clicking its tab: a tap asks the server to
   *  focus the pane and the answer comes back on `sessions-updated`, which
   *  this harness has no socket for. What is under test is the screen reading
   *  the picked pane instead of the workspace; the round trip is the server's
   *  and is not stubbed. */
  secondPaneActivity?: { tool: string; target?: string };
  /** This spec drives the WebSocket itself, so leave its route alone.
   *
   *  Playwright matches the last-registered route first, and `bootApp` runs
   *  after the spec's own `routeWebSocket` - so without this the refusal below
   *  would shadow a socket the spec had deliberately set up. */
  ownsWebSocket?: boolean;
  /** Let sheets and dialogs come in as they do for a person. Still by default:
   *  a press that begins while one moves is ignored, and a spec presses sooner
   *  than anyone can. */
  sheetsMove?: boolean;
  /** The same for the keyboard, whose keys a spec measures as soon as it is up. */
  keyboardSlides?: boolean;
  /** The sessions list whole, in place of `demo` and `notes`. The list screen
   *  hears its sessions from a socket per server and nowhere else, so this
   *  answers those sockets with it. */
  sessions?: object[];
  /** The same for a second server, `mac-mini`. */
  peerSessions?: object[];
  /** While `down` is true, every /api request fails as an unreachable
   *  server's does (a network error, not an HTTP status). Flip it to bring
   *  the server back. */
  network?: { down: boolean };
}

const AGENT_PANE = {
  blockId: '%1',
  isActive: true,
  agent: 'claude',
  agentSessionId: 'sess-1',
  currentCommand: 'claude',
  currentPath: '/home/dev/project',
};

/** The same agent again, which is what a real two-pane workspace looks like -
 *  two rows both labelled `claude`, telling nobody which is which. */
const SECOND_AGENT_PANE = {
  blockId: '%6',
  isActive: false,
  agent: 'claude',
  // A different conversation in the same workspace: the transcript switches
  // with the pane.
  agentSessionId: 'sess-2',
  currentCommand: 'claude',
  currentPath: '/home/dev/project',
};

/**
 * Lets the page draw its terminals with the WebGL2 a headless browser has. It
 * runs in software, which the app refuses, and every spec would then be about
 * the fallback.
 */
async function allowSoftwareGl(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
      return getContext.call(this, type, type === 'webgl2' ? { ...options, failIfMajorPerformanceCaveat: false } : options);
    } as typeof getContext;
  });
}

/** Answers a subscribe as the server does, with cells for each of `panes` where the page asked for them. */
export function answerSubscribe(ws: WebSocketRoute, msg: { sessionId: string; cells?: boolean }, panes: string[]): boolean {
  const cells = msg.cells === true;
  ws.send(JSON.stringify({ type: 'subscribed', sessionId: msg.sessionId, ...(cells ? { cells: true } : {}) }));
  if (cells) for (const blockId of panes) ws.send(JSON.stringify({ type: 'cells-slot', sessionId: msg.sessionId, blockId, slot: Number(blockId.slice(1)) }));
  return cells;
}

export async function bootApp(page: Page, options: BootOptions = {}): Promise<void> {
  await allowSoftwareGl(page);
  if (!options.sheetsMove) {
    await page.addInitScript(() => {
      const still = new CSSStyleSheet();
      still.replaceSync('.animate-sheet-in, .animate-modal-in { animation: none !important; }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
    });
  }
  if (!options.keyboardSlides) {
    await page.addInitScript(() => {
      const still = new CSSStyleSheet();
      still.replaceSync('[data-keyboard-in], [data-keyboard-out] { animation: none !important; }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
    });
  }
  // Onboarding is a full-screen overlay; skipping it exposes the real UI, which
  // is what these specs are measuring.
  // A release's notice is drawn over the header the same way.
  await page.addInitScript((noticeIds) => {
    localStorage.setItem('hrdle-onboarding-completed', 'true');
    localStorage.setItem('hrdle-onboarding-sessionlist-completed', 'true');
    localStorage.setItem('hrdle-onboarding-lamps-completed', 'true');
    localStorage.setItem('hrdle-notices-dismissed', JSON.stringify(noticeIds));
  }, NOTICES.map((n) => n.id));

  const first = {
    ...SESSIONS[0],
    ...(options.indicatorState ? { indicatorState: options.indicatorState } : {}),
    ...(options.activity ? { activity: options.activity } : {}),
  };
  const picksSecond = !!options.secondPaneActivity;
  const second = {
    ...SECOND_AGENT_PANE,
    ...(picksSecond
      ? { isActive: true, indicatorState: 'processing', activity: options.secondPaneActivity }
      : {}),
  };
  const firstPane = picksSecond ? { ...AGENT_PANE, isActive: false } : AGENT_PANE;
  const panes = options.withSecondAgentPane ? [firstPane, second] : [AGENT_PANE];
  const sessions =
    options.sessions ??
    (options.withAgentPane || options.withSecondAgentPane
      ? [{ ...first, agentSessionId: 'sess-1', blocks: panes }, ...SESSIONS.slice(1)]
      : [first, ...SESSIONS.slice(1)]);
  const peers = options.sessions
    ? [
        { id: 'local', nickname: 'here', url: '', status: 'online' },
        ...(options.peerSessions
          ? [{ id: 'mac', nickname: 'mac-mini', url: 'https://mac-mini.example.ts.net:5924', color: '#a855f7', status: 'online' }]
          : []),
      ]
    : [];
  const sessionRoutes: Array<[RegExp, unknown]> = [
    [/\/api\/peers$/, { peers }],
    [/\/api\/workspaces$/, { sessions }],
    [/\/api\/sessions(\?|$)/, { sessions }],
  ];

  // Before `goto`, or the app's first connection is made before this is in
  // place. Closing rather than hanging: the client treats a closed socket as a
  // server that is not there, which is the state these specs are written for.
  if (!options.ownsWebSocket) {
    await page.routeWebSocket('**/ws/**', (ws) => {
      if (!options.sessions) {
        ws.close();
        return;
      }
      const own = ws.url().includes('mac-mini') ? options.peerSessions : options.sessions;
      ws.send(JSON.stringify({ type: 'sessions-updated', sessions: own ?? [] }));
    });
  }

  await page.route('**/api/**', async (route) => {
    if (options.network?.down) {
      await route.abort('failed');
      return;
    }
    const url = route.request().url();
    const match = [...sessionRoutes, ...ROUTES].find(([pattern]) => pattern.test(url));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(match ? match[1] : {}),
    });
  });

  await page.addInitScript(() => {
    const counted = window as unknown as { conversationListeners: number };
    counted.conversationListeners = 0;
    for (const [method, by] of [['addEventListener', 1], ['removeEventListener', -1]] as const) {
      const native = window[method].bind(window) as (...args: unknown[]) => void;
      Object.assign(window, {
        [method]: (...args: unknown[]) => {
          native(...args);
          if (args[0] === 'hrdle-conversation') counted.conversationListeners += by;
        },
      });
    }
  });

  await page.goto('/');
  // The bundle is large; wait for React to have painted something real.
  await page.locator('#root > *').first().waitFor({ state: 'attached' });
}

/**
 * Switch the selected pane to its chat: the phone's bar has one toggle, the
 * tablet's header a Chat / Terminal pair under the same test id.
 */
export async function openChatView(page: Page, options: { timeout?: number } = {}): Promise<void> {
  const control = page.getByTestId('action-chat').first();
  await control.waitFor({ timeout: options.timeout });
  const segment = control.getByRole('button', { name: 'Chat', exact: true });
  await ((await segment.count()) > 0 ? segment : control).click({ timeout: options.timeout });
}

/**
 * Put a transcript in the open chat, as the socket these specs refuse would
 * have: needs `withAgentPane`, and the chat opened to hear it.
 */
export async function showConversation(
  page: Page,
  messages: ConversationMessage[],
  type: 'initial-conversation' | 'conversation-update' = 'initial-conversation',
  /** False for one the chat is not expected to draw. */
  drawn = true,
): Promise<void> {
  // The app asks for a conversation only once it listens for one; sent before
  // that, it is lost. Sent once and never again, so that a conversation the
  // app itself drops still fails the spec.
  await page.waitForFunction(() => (window as unknown as { conversationListeners: number }).conversationListeners > 0);
  await page.evaluate(
    ({ messages, type }) => {
      const send = (detail: object) =>
        window.dispatchEvent(new CustomEvent('hrdle-conversation', { detail: { sessionId: 'demo', ...detail } }));
      send({ type: 'conversation-subscribed', ccSessionId: 'sess-1' });
      send({ type, messages });
    },
    { messages, type },
  );
  // Not for an update: its rows may be below the screen, which is a spec's to say.
  if (drawn && type === 'initial-conversation' && messages.length > 0) {
    await page.locator('[data-testid="conversation-scroll"] [data-index]').first().waitFor();
  }
}

/**
 * Changes the chat's height and keeps the page busy from the moment the
 * composer hears of it, so that what is sent meanwhile is the first thing after
 * it. Resolves while the page is busy.
 */
export async function layOutAgainAndHold(page: Page) {
  await page.getByTestId('chat-composer').evaluate((composer) => {
    const chat = composer.parentElement as HTMLElement;
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) {
        first = false;
        const less = chat.style.maxHeight ? '' : `${chat.clientHeight - 60}px`;
        setTimeout(() => { chat.style.maxHeight = less; }, 200);
        return;
      }
      ro.disconnect();
      for (const until = performance.now() + 600; performance.now() < until; );
    });
    ro.observe(chat);
  });
  await page.waitForTimeout(450);
}

/**
 * Press a button of the session list's header. A phone's header keeps
 * Settings and the dashboard behind its menu; a wider one shows them.
 */
export async function pressInListHeader(page: Page, name: string): Promise<void> {
  await page.locator('[data-onboarding="new-session"]').filter({ visible: true }).first().waitFor();
  const more = page.locator('[data-onboarding="list-more"]');
  if (await more.isVisible()) await more.click();
  await page.getByRole('button', { name, exact: true }).filter({ visible: true }).first().click();
}

/** The list's view switch: two segments on a wide header, one button that names the other view on a phone. */
export const boardSwitch = (page: Page) => page.getByRole('button', { name: /^ボード(に切り替える)?$/ });

/** A microphone a spec can speak into: a hiss that is always there, and with `speak` the buzz of a vowel. */
export async function fakeMic(page: Page) {
  await page.addInitScript(() => {
    const mic = { tracks: [] as MediaStreamTrack[], speak: (_: boolean) => {}, ring: () => {} };
    Object.assign(window, { __mic: mic });
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const out = context.createMediaStreamDestination();
      const hiss = context.createBufferSource();
      hiss.buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
      hiss.buffer.getChannelData(0).forEach((_, i, data) => {
        data[i] = Math.random() * 2 - 1;
      });
      hiss.loop = true;
      const gain = context.createGain();
      gain.gain.value = 0.002;
      hiss.connect(gain).connect(out);
      hiss.start();
      const tone = (type: OscillatorType, hz: number) => {
        const source = context.createOscillator();
        const level = context.createGain();
        source.type = type;
        source.frequency.value = hz;
        level.gain.value = 0;
        source.connect(level).connect(out);
        source.start();
        return level.gain;
      };
      const vowel = tone('sawtooth', 150);
      const chime = tone('sine', 1000);
      mic.speak = (on) => {
        vowel.value = on ? 0.3 : 0;
      };
      mic.ring = () => {
        chime.value = 0.3;
        setTimeout(() => {
          chime.value = 0;
        }, 600);
      };
      mic.tracks.push(...out.stream.getTracks());
      return out.stream;
    };
  });
}

export const speak = (page: Page, on: boolean) =>
  page.evaluate((v) => (window as unknown as { __mic: { speak(on: boolean): void } }).__mic.speak(v), on);
