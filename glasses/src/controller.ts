// Glasses app controller — domain layer: the relay item queue drives
// the UI, and an explicit state machine maps ring actions to transitions.
//
// This is the SINGLE handler/domain implementation consumed by both the G2
// path (main.ts, real Even Hub bridge + mic) and the browser debug simulator
// (debug-ui.ts). Platform differences (rendering, mic, STT) are injected via
// GlassesPlatform; everything else — modes, transitions, relay flow, choice
// and voice reply routing — lives here exactly once.
//
// State machine modes:
//   session_list  session browsing (waiting count badge in header)
//   conversation  conversation tab; a waiting overlay banner heads the view
//   overlay       full-screen presentation of one waiting relay item
//   choice        answer a waiting item / TUI prompt with ring (arrow keys + Enter)
//   voice         free-text voice reply (mic → STT → prompt)
//
// Ring routing (input layer):
//   session_list: swipe=navigate  tap=open  doubleTap=overlay (when waiting)
//   conversation: swipe=page  tap=respond to top waiting item (jump when it
//                 belongs to another session) / legacy scrape / voice
//                 doubleTap=dismiss top waiting item, else back to list
//   overlay:      swipe=cycle waiting queue  tap=jump to item session
//                 (choice mode when the item has choices)  doubleTap=dismiss
//   choice:       swipe=arrow keys to the item's sessionId+blockId  tap=Enter
//                 doubleTap=cancel (item stays queued)
//   voice:        tap=stop→transcribe / send  doubleTap=cancel

import { getConversation, getGlassesSettings, putLocation, sendPrompt, sendPaneInput, dismissRelayItem, reportLog } from './api.ts'
import { LocationReporter } from './location-reporter.ts'
import { moveTo, type InlineChoices } from '../../shared/inline-choices'
import { ANSWER_ECHO_MS, CHECK_MARK, MENU_SLEEP_ID, SPEECH_RMS, confirmDraftPages, micLevel, choiceRows, conversationPageBudget, hasMachineScreen, isChecked, getTotalPagesAt, getMultiCountAt, hasCheckbox, hasNotificationRow, listRowsFor, looksMultiSelect, machineGroups, machineOf, noticeScrollSteps, onChoiceSend, rowCursor, showingMachines } from './display.ts'
import type { AppState } from './display.ts'
import {
  DEMO_REPLY_MS,
  DEMO_TRANSCRIBE_MS,
  demoAgentReply,
  demoAnswer,
  demoChoices,
  demoRecap,
  demoTranscript,
  demoConversation,
  demoSessions,
} from './demo.ts'
import { RelayQueue } from './relay-queue.ts'
import { WsClient } from './ws-client.ts'
import type { Session, Pane, ConversationMessage, GlassesRelayItem, ClientFocus } from './types.ts'

const INITIAL_LOAD_COUNT = 20
const LOAD_MORE_INCREMENT = 20
const CONV_REFRESH_INTERVAL = 3000
/** Between one keystroke of a walk and the next. Two writes inside one turn of
 *  the event loop can still arrive at the pane as a single read. */
const KEYSTROKE_GAP_MS = 40

/**
 * One string of input, split into the keys a TUI will count as keys.
 *
 * A CSI sequence is `ESC [`, then parameter bytes, then one final byte in the
 * `@`-`~` range; anything else is a key on its own. Nothing here needs to
 * understand what a sequence *means* - only where one ends, so the next is
 * written separately.
 */
export function splitKeystrokes(data: string): string[] {
  const keys: string[] = []
  let i = 0
  while (i < data.length) {
    if (data[i] !== '\x1b') {
      keys.push(data[i])
      i++
      continue
    }
    let j = i + 1
    if (data[j] === '[' || data[j] === 'O') {
      j++
      while (j < data.length && !/[@-~]/.test(data[j])) j++
      j++
    } else {
      j++
    }
    keys.push(data.slice(i, j))
    i = j
  }
  return keys
}
/**
 * How long a notification holds the panel before giving it back.
 *
 * Long enough to be read at a glance without hurrying — a completion line plus
 * a sentence of recap — and short enough that a wearer walking around is not
 * looking through a message about something they already knew.
 */
export const NOTICE_DISMISS_MS = 8000
/**
 * How long after answering a question the next one may take the screen.
 *
 * Sized against the round trip rather than against reading: the pane has to
 * redraw, the server's 5s tick has to notice, and the new item has to arrive.
 * Two ticks of headroom, and past that the wearer has moved on and it is a
 * notice like anything else.
 */
export const CHOICE_FOLLOW_MS = 15_000

/** The option label without its checkbox — what a row says, apart from whether
 *  it is ticked. */
export function choiceLabel(option: string): string {
  return option.replace(/^\s*\[[ xX*✓✔]\]\s*/, '').trim()
}

/** Whether two option sets are the same question with possibly different boxes
 *  ticked, as opposed to a different question altogether. */
export function sameLabels(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((o, i) => choiceLabel(o) === choiceLabel(b[i]))
}
/**
 * How long the ring has to be still before the screen starts moving itself.
 *
 * The point is that a reader who is working the ring is
 * never fought for control. Long enough that a pause between gestures is not
 * mistaken for having finished reading.
 */
const AUTO_ADVANCE_IDLE_MS = 10_000
/**
 * Seconds a line of Japanese gets before the screen moves on.
 *
 * Measured against the device rather than guessed: five seconds for a whole
 * three-line strip read as hurried, and fifteen for the same strip read right
 * — which is this, per line.
 *
 * Every step is a redraw over BLE, so slow is also cheap.
 */
const SECONDS_PER_LINE_MS = 5000

/**
 * How often the notice gives up another `NOTICE_SCROLL_CHARS` from its front.
 *
 * The strip scrolls by character now, so a step is a fraction of a line rather
 * than a whole one and has to come round proportionally sooner. Ten characters
 * every two and a half seconds is four a second — the same reading pace the
 * five-second line was approved at, in thirds of a line instead of whole ones.
 *
 * Paced with `NOTICE_SCROLL_CHARS` rather than independently of it: the two
 * set the reading speed together, and only their ratio to each other sets how
 * often the glasses redraw. Halving both would read identically and cost twice
 * as much over BLE.
 *
 * It is also the clock every other interval below is counted in, so those stay
 * multiples of it.
 */
const AUTO_SCROLL_STEP_MS = 2500

/**
 * A page turn replaces the whole body, so it is priced as the strip was: three
 * lines' worth. Not seven — a page is skimmed for where it left off, not read
 * from the top.
 */
const AUTO_PAGE_STEP_MS = 3 * SECONDS_PER_LINE_MS

/**
 * How long the closing message stays on the panel before the run ends.
 *
 * Six lines at the reading pace the rest of this file assumes (five seconds a
 * line) would be half a minute, which is too long to hold a wearer who has
 * already noticed. This is the compromise: long enough to read the first line
 * and look up, short enough that the glasses are not held by a run that has
 * nothing left to do.
 */
const FATAL_LINGER_MS = 8000

/**
 * How long the end of a scroll stays up before it goes back to the top.
 *
 * Without it the last line appeared and was gone in the time any other line
 * gets — and the last line is the one worth waiting for. Priced like a page
 * turn: long enough to finish the sentence and look away.
 */
const AUTO_SCROLL_DWELL_MS = 3 * SECONDS_PER_LINE_MS

/**
 * How many times round the recap goes before it rests.
 *
 * Looping was the point — a reader looking up a minute later should find it
 * readable from the start — but looping forever means a full redraw every five
 * seconds for as long as the conversation stays open, over BLE, for nobody.
 * Two passes is a minute of motion, which is long enough for someone who is
 * there and short enough not to spend the evening drawing for someone who is
 * not. A ring gesture starts the count over: that is a reader arriving.
 */
const AUTO_SCROLL_MAX_PASSES = 2

/**
 * Idle time before the panel goes dark; `0` = never, which is the default.
 *
 * The panel stays lit for as long as this app is up, so auto-off exists as an
 * opt-in: the settings screen stores seconds server-side (`screenOffSeconds`)
 * and the controller fetches them on connect, on resume, on a settings-changed
 * push and on a slow poll. Off by default because the app never slept before
 * this feature, and a default is not the place to change behavior under an
 * existing wearer. This constant must agree with the server's
 * DEFAULT_SCREEN_OFF_SECONDS, or an app that never reached its server sleeps
 * on a different clock than the screen says.
 *
 * When enabled, only the read-only screens sleep (list, conversation,
 * overlay). Choice and voice are the wearer mid-input, and a panel that goes
 * dark while it *is* the input loses what they were in the middle of.
 */
export const SCREEN_OFF_IDLE_MS = 0

/**
 * The timeout a settings view carries, or null when it carries none.
 *
 * A server older than this field sends nothing, and `screenOffSeconds: number`
 * is an assertion over its JSON rather than a guarantee. `NaN` would slip past
 * both of `tickScreenOff`'s guards - every comparison against it is false - and
 * blank the panel permanently, against a server the wearer has no reason to
 * connect with an unusable screen.
 */
export function screenOffMsFrom(view: { screenOffSeconds?: number }): number | null {
  return msFrom(view.screenOffSeconds)
}

/** The same reading for the idle exit, where a `NaN` would never close. */
export function exitIdleMsFrom(view: { exitIdleSeconds?: number }): number | null {
  return msFrom(view.exitIdleSeconds)
}

/** How long something that took the screen by itself holds the idle exit off:
 *  closing over a question nobody has had time to read would lose it. */
const EXIT_ARRIVAL_GRACE_MS = 30_000

function msFrom(seconds: number | undefined): number | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return null
  return seconds * 1000
}

/** How many auto-advance ticks between settings fetches: 48 × 2.5s = two
 *  minutes, which is one small GET against how stale a phone edit may look. */
const SETTINGS_POLL_TICKS = 48

export type RingAction = 'tap' | 'doubleTap' | 'swipeUp' | 'swipeDown' | 'longPress'

/** Platform capabilities the controller cannot provide itself. The G2 wires
 *  the real Even Hub bridge + mic; the debug simulator fakes them. */
export interface GlassesPlatform {
  /**
   * Real hardware, not the browser simulator.
   *
   * Both run this controller and both show the same screen; the difference is
   * that only a wearer has actually been told something. The server silences
   * the browser push on this, so a simulator claiming it would take the user's
   * notifications away while a preview window sat open on their desk.
   */
  onDevice: boolean
  /** Re-render the whole UI from the (mutated) state. */
  render(state: AppState): void
  /** Start mic capture. Returns false when audio is unavailable. */
  startMicCapture(): Promise<boolean>
  stopMicCapture(): Promise<void>
  /** Transcribe collected PCM into text. `sessionId` is the workspace being
   *  spoken to, which biases the recognition toward that session's own
   *  vocabulary server-side. */
  transcribeAudio(pcm: Uint8Array, sessionId?: string): Promise<string>
  /** Durable across a WebView restart. The device writes to the host app's
   *  storage, which outlives the page; the simulator uses localStorage. */
  saveState(json: string): void
  loadState(): Promise<string | null>
  /**
   * Ask the host to show its own exit confirmation.
   *
   * `shutDownPageContainer(1)`, not `(0)`: the user gets a dialogue they can
   * cancel, and confirming it is what produces `SYSTEM_EXIT_EVENT`. Nothing is
   * cleaned up here — the exit is not decided yet, and tearing down a listener
   * for a dialogue the user then cancels leaves the app on screen and deaf.
   */
  requestExit(): void
  /**
   * A gesture arrived while this app was believed to be in the background.
   *
   * The host routes ring input to whatever the glasses are showing, so the
   * gesture is proof the belief is wrong. The platform layer keeps its own
   * copy of that flag (the heartbeat reports it) and its own idea of what the
   * panel is showing, and both are stale by the time this is called.
   */
  onForegroundRegained(): void
  /** Names this run of the app to the server, which is the only party able to
   *  see that the host left a previous one running. Absent in the simulator,
   *  which never takes part in retirement either way. */
  instanceId?: string
  /** This run has been retired in favour of a newer one. The controller has
   *  already let go of its own clocks, socket and microphone; this is for
   *  whatever the entry point started on its own. */
  onSuperseded?: () => void
  /** Close this run for good, without asking. Distinct from `requestExit`,
   *  which raises the host's cancellable dialogue: nothing here is a question
   *  to the wearer, and a cancelled exit would leave the run it was called for
   *  exactly as stuck as it already was. */
  exitNow?: (reason: string) => void
  /**
   * One position from the phone, as the host answers it (`null` for none).
   *
   * The device only. The simulator runs on a desk, and a desk's position sent
   * while sharing is on would replace the phone's with somewhere the person
   * is not.
   */
  getLocation?: () => Promise<unknown>
}

/** Where a reply (choice keys / voice prompt) is routed. blockId targets the
 *  exact blocked pane in multi-pane workspaces (replyTo routing). */
interface ReplyTarget {
  sessionId: string
  blockId?: string
  /** The relay item being answered. Auto items self-clear when herdr reports
   *  the pane unblocked; agent self-notes have no blocked epoch, so they are
   *  dropped explicitly on a successful reply. */
  itemId?: string
  /**
   * The transcript is text for a field the pane already has open, not a prompt.
   *
   * A prompt is typed and entered and the question is over. This is one row of
   * a multi-select being filled in: the words go in as they stand, the box
   * ticks itself, and the picker is still up afterwards with the other options
   * still tickable and the send row still to press.
   */
  fillsField?: boolean
}

/**
 * The rate the microphone is opened at, on the device and in the simulator
 * alike. Shared rather than kept private to each, because the margins
 * `trimSilence` leaves are counted in samples: reckoned against a rate the
 * audio does not actually arrive at, they are wrong by exactly that ratio and
 * say nothing about it.
 */
export const MIC_SAMPLE_RATE = 16000

/**
 * How long after a menu choice a "gone to the background" is the menu closing.
 *
 * Measured on device: the host reports the exit within a second of the entry
 * being chosen. Wide enough to cover that, and short enough that a wearer who
 * leaves for another app in the same breath is still recognised as leaving.
 */
const MENU_CLOSE_MS = 2000

/**
 * One phrase of the draft. `text` is null until the transcription answers.
 *
 * A line break the wearer asked for is one of these too, with `text` already
 * set. Holding it here rather than in a separate list is what lets a single
 * undo take it back like anything else they added.
 */
interface DraftPhrase {
  text: string | null
  failed: boolean
  /** The server's own account of the failure, for the lens (`SttFailure.screen`). */
  failedScreen?: string
  /** A break the wearer inserted, not something that was said. */
  br?: boolean
}

/** The shortest gap between two header redraws of the level meter. */
const LEVEL_REDRAW_MS = 250

/**
 * Loudness of one chunk, as RMS.
 *
 * The bytes are little-endian signed 16-bit; read as unsigned they would make
 * every negative sample enormous and nothing would ever be quiet.
 */
export function pcmRms(pcm: Uint8Array): number {
  const n = pcm.length >> 1
  if (n === 0) return 0
  let sum = 0
  for (let i = 0; i < n; i++) {
    let v = pcm[i * 2] | (pcm[i * 2 + 1] << 8)
    if (v >= 0x8000) v -= 0x10000
    sum += v * v
  }
  return Math.sqrt(sum / n)
}

/**
 * Drop the quiet at both ends of a phrase.
 *
 * Both ends have some: the press lands before the wearer starts saying
 * anything and the release after they have finished. Silence is not nothing to
 * Whisper - it answers with an invented sign-off phrase, which would then be
 * in the draft. A quarter-second margin stays either side so the first and
 * last consonants are not clipped, which is the failure that would be blamed
 * on the microphone.
 */
export function trimSilence(pcm: Uint8Array, sampleRate = MIC_SAMPLE_RATE): Uint8Array {
  const window = sampleRate >> 3
  const margin = sampleRate >> 2
  const total = pcm.length >> 1
  if (total <= window) return pcm
  let first = -1
  let last = -1
  for (let at = 0; at + window <= total; at += window) {
    if (pcmRms(pcm.subarray(at * 2, (at + window) * 2)) < SPEECH_RMS) continue
    if (first < 0) first = at
    last = at + window
  }
  if (first < 0) return pcm
  const from = Math.max(0, first - margin)
  const to = Math.min(total, last + margin)
  return pcm.subarray(from * 2, to * 2)
}

/**
 * The phrases as the one string the agent is sent.
 *
 * A space joins two Latin phrases and nothing joins two Japanese ones: the
 * transcripts arrive trimmed, so without this the halves of an English
 * sentence run together into one word.
 *
 * The screen shows the same phrases one to a line, which is a different job -
 * a line break is how a wearer sees where an undo would cut, and is not
 * something to send to an agent as part of the instruction.
 */
export function joinPhrases(phrases: string[]): string {
  let out = ''
  for (const phrase of phrases) {
    if (!phrase) continue
    // A break carries its own separation. Spacing it as well would put a
    // stray space at the end of the line above, where nothing can be seen of
    // it and an agent reads it as part of the sentence.
    if (phrase === '\n') {
      out += phrase
      continue
    }
    if (out && !out.endsWith('\n') && needsSpace(out, phrase)) out += ' '
    out += phrase
  }
  return out
}

/**
 * Japanese, and the full-width punctuation that ends a Japanese sentence.
 *
 * `。` and `、` matter as much as the kana do: a transcript ends on one far
 * more often than on a character, so a rule that only looked at letters would
 * put a space after every sentence.
 */
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f]/

/**
 * Whether two phrases need a space between them.
 *
 * Everything but Japanese meeting Japanese: transcripts arrive trimmed, and a
 * sentence ending in a full stop followed by the next one gave
 * `the tests.and push` - which is what the wearer would have sent, since this
 * builds the instruction rather than only the screen.
 *
 * The nearest *letter* decides, not the nearest character. A transcript ends on
 * punctuation far more often than on a letter, and the punctuation it ends on
 * is not reliably the full-width kind - `…`, an ASCII question mark and a
 * curly quotation mark all turn up after Japanese. Classifying the character
 * itself put a Latin space into the middle of a Japanese sentence for every one
 * of them.
 */
function needsSpace(before: string, after: string): boolean {
  return !(CJK.test(lastLetter(before)) && CJK.test(firstLetter(after)))
}

function lastLetter(text: string): string {
  return text.match(/[\p{L}\p{N}](?=[^\p{L}\p{N}]*$)/u)?.[0] ?? ''
}

function firstLetter(text: string): string {
  return text.match(/[\p{L}\p{N}]/u)?.[0] ?? ''
}

/** Concatenate collected PCM chunks into one contiguous buffer. */
function concatPcm(chunks: Uint8Array[]): Uint8Array {
  let len = 0
  for (const c of chunks) len += c.length
  const out = new Uint8Array(len)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}

/** Merge consecutive assistant messages and filter out tool-result-only messages */
function filterConversation(msgs: ConversationMessage[]): ConversationMessage[] {
  const result: ConversationMessage[] = []
  for (const m of msgs) {
    // Skip tool result-only messages (output is heavily truncated)
    if (!m.content?.trim() && !m.toolUse?.length && m.toolResult?.length) continue

    // Merge assistant tool-use-only message with previous assistant text
    if (m.role === 'assistant' && !m.content?.trim() && m.toolUse?.length) {
      const prev = result[result.length - 1]
      if (prev?.role === 'assistant' && prev.content?.trim()) {
        prev.toolUse = [...(prev.toolUse || []), ...m.toolUse]
        continue
      }
    }

    result.push({ ...m })
  }
  return result
}

function initialState(): AppState {
  return {
    mode: 'session_list',
    sessions: [],
    sessionIndex: 0,
    conversation: [],
    conversationOffset: 0,
    conversationPage: 0,
    conversationLastLoaded: 0,
    conversationHasMore: false,
    conversationLoading: false,
    choiceIndex: 0,
    choiceOptions: [],
    relayWaiting: [],
    relayInfo: [],
    overlayItemId: null,
  }
}

export class GlassesController {
  readonly state: AppState = initialState()
  readonly ws: WsClient
  /**
   * Running on canned data, with no socket and no server.
   *
   * The screens, the gestures and the controller are the real ones - this only
   * decides where the data comes from and swallows the four things that would
   * otherwise reach an agent. A separate demo controller would be a second
   * implementation of every transition, and the ones that drift are always the
   * ones nobody is looking at.
   */
  private demo = false
  /** Turns the demo's own answers have added to the canned transcript, so a
   *  reply the wearer spoke or picked survives the next reload of it. */
  private demoExtra: ConversationMessage[] = []
  /** The agent's pending reply to one of them. Held so leaving the demo can
   *  stop it landing on a screen that is no longer the demo's. */
  private demoTimer: ReturnType<typeof setTimeout> | null = null
  private readonly platform: GlassesPlatform
  private readonly queue = new RelayQueue()

  private choiceTarget: ReplyTarget | null = null
  /**
   * Until when an answered pane may pull the wearer back into the picker.
   *
   * One AskUserQuestion holds several questions, and the pane draws the next
   * one straight after the Enter that answered the last. Without this the app
   * drops to the conversation and the remaining questions are only reachable
   * from the notice - which is the same screen the wearer just left, so in
   * practice they are not reachable at all.
   *
   * A window rather than a flag: it is a follow-up only while it plausibly
   * follows. Minutes later it is a new decision and gets a notice like any
   * other.
   */
  private choiceFollowUntil = 0
  private voiceTarget: ReplyTarget | null = null
  private overlayReturnMode: 'session_list' | 'conversation' = 'session_list'
  /** Pending auto-dismissal of a notification overlay; null when none is due. */
  private noticeTimer: ReturnType<typeof setTimeout> | null = null
  /** The two clocks started by `connect()`, held so the way out can stop them. */
  private autoTimer: ReturnType<typeof setInterval> | null = null
  /** The gap between saying the run is closing and closing it. */
  private exitTimer: ReturnType<typeof setTimeout> | null = null
  /** Torn down by the host. Nothing draws, nothing reconnects, nothing ticks. */
  private stopped = false
  /** Present only where the platform can read a position. */
  private readonly location: LocationReporter | null
  /** Last ring gesture, so the auto-advance clock can stay out of the way. */
  /**
   * Whether audio is being taken in right now.
   *
   * The microphone stays open across the whole recording - opening and closing
   * it per phrase is what the mic-op queue exists to avoid - so "between
   * phrases" is a gate on the incoming chunks rather than a closed device.
   *
   * Closed between phrases so a wearer who stops to think is not dictating the
   * room: a television or a nearby conversation clears the speech threshold
   * perfectly well, and no threshold can tell their voice from another's.
   */
  private listening = false

  private lastGestureAt = 0
  /**
   * Last proof someone is (or should be) looking: a gesture, a resume, or an
   * item taking the screen. The screen-off clock counts from here, not from
   * `lastGestureAt` alone - a question that took the panel moments before the
   * deadline must not be blanked before anyone could have walked over to it.
   */
  private lastActivityAt = Date.now()
  /** Idle time before the panel goes dark; `0` disables. Server-tunable. */
  private screenOffIdleMs = SCREEN_OFF_IDLE_MS
  /** Time without a gesture before this app closes itself; `0` disables. */
  private exitIdleMs = 0
  /** When the app was opened or last brought back. Both are the wearer's
   *  doing, so the idle exit counts from here as well as from a gesture. */
  private openedAt = Date.now()
  /** Ticks of the auto-advance clock since the settings were last fetched. */
  private settingsPollTicks = 0
  /** What that gesture was. Reported on the way out: `SYSTEM_EXIT_EVENT` is
   *  the user confirming the host's exit dialogue, so what they pressed just
   *  before it is the difference between "they meant to leave" and "the app
   *  handed a gesture to the OS that the wearer meant for the app". */
  private lastGestureKind: RingAction | 'none' = 'none'
  /** Whether this app is the one the glasses are showing. Render calls made
   *  while it is not are consumed by the host and never reach the display, so
   *  they are pure BLE traffic for a panel nobody is looking at. */
  private foreground = true
  /** Ticks since the last auto step, so a page turn can cost several of them. */
  private autoTicks = 0
  /** Completed passes over the recap, counted towards AUTO_SCROLL_MAX_PASSES. */
  private autoPasses = 0
  /** Set once the screen has shown everything it has, twice. Nothing moves
   *  again until a gesture says someone is there. */
  private autoResting = false
  /**
   * A reader paged back, so the screen stays where they put it.
   *
   * Ten seconds of ring silence is not evidence that a page has been read - a
   * reply longer than a screen, read at a person's own pace, takes more than
   * that per page, and the view moved out from under them mid-sentence. They
   * page back, and ten seconds later it happens again.
   *
   * Paging *back* is the thing only a reader does: the clock never produces
   * it. So it is taken as "someone is here", and the same contract
   * `maybeRefreshConversation` already keeps is kept - nothing moves on its own
   * until the view is at the newest message again.
   *
   * Kept on the state as `autoAdvance` rather than here: the footer says which
   * of the two the screen is in, and a private copy would be a second answer to
   * that question.
   */
  private get readerPinned(): boolean { return this.state.autoAdvance === false }
  private set readerPinned(held: boolean) { this.state.autoAdvance = !held }

  /** Hand the screen back to the clock. Explicit signals only - never a
   *  refresh, and never a scroll. */
  private resumeAutoAdvance(): void {
    this.readerPinned = false
    this.autoPasses = 0
    this.autoResting = false
    // A fresh dwell too: ticks left over from before the pin would make the
    // first page turn arrive early.
    this.autoTicks = 0
  }

  private audioChunks: Uint8Array[] = []
  /**
   * Whether the wearer is in a recording - not whether the device is listening.
   *
   * The two are different for as long as a host call takes to answer, and every
   * gesture reads this one: a tap to finish that arrived while the microphone
   * was still opening was being dropped, and a recording interrupted by the
   * glasses showing something else was left running, both because the flag they
   * read only became true once the host had answered.
   */
  private recording = false
  /**
   * Whether the microphone this run opened is open.
   *
   * Audio needs both: the previous capture's microphone is still running until
   * its stop reaches the host, and its chunks would otherwise be collected as
   * this recording's and uploaded under a session nobody spoke them to.
   */
  private micOpen = false
  /**
   * Whether this instance has raised the host's exit dialogue.
   *
   * Raising it - cancelled or not - leaves the host refusing the microphone for
   * the rest of the instance, and nothing the app calls brings it back. Only a
   * restart does, so a refusal after it is told as that, not as a failure to
   * try again.
   */
  private exitDialogueRaised = false
  /** Whether anything above `SPEECH_RMS` has been heard in this phrase. */
  private heardSpeech = false
  /** Samples collected into the phrase being spoken now. */
  private phraseSamples = 0
  /** The draft, oldest phrase first. Identity matters: a transcription that
   *  answers after its phrase was taken back has nowhere to put its words. */
  private phrases: DraftPhrase[] = []
  /** When the level meter last went out, so it cannot go out on every chunk. */
  private lastLevelDrawAt = 0
  /**
   * Bumped by everything that starts or ends a capture.
   *
   * Opening and closing the microphone are host calls, and a gesture can land
   * while one is still in flight - a tap to finish, a double tap to leave and
   * a tap to start again all fit inside one `stopMicCapture`. The continuation
   * would then be acting for a recording that is over, on the buffers of the
   * one that replaced it. Nothing here can make the host faster, so instead
   * each continuation carries the number its run had and stands down when it
   * no longer matches.
   */
  private voiceRun = 0
  /** Microphone calls, one after another. See `micOp`. */
  private micChain: Promise<void> = Promise.resolve()
  private lastConvRefresh = 0

  constructor(platform: GlassesPlatform) {
    this.platform = platform
    const getLocation = platform.getLocation
    this.location = getLocation
      ? new LocationReporter({
          getFix: getLocation,
          send: putLocation,
          log: (message) => this.log('info', message),
        })
      : null
    this.ws = new WsClient({
      onSessionsUpdated: (sessions, focus) => this.onSessionsUpdated(sessions, focus),
      onTerminalOutput: () => this.maybeRefreshConversation(),
      onReady: () => this.onWsReady(),
      onError: () => {},
      onRelaySnapshot: (items) => this.onRelaySnapshot(items),
      onRelayUpsert: (item) => this.onRelayUpsert(item),
      onRelayRemove: (id) => this.onRelayRemove(id),
      onSuperseded: (by) => this.onSuperseded(by),
      onSettingsChanged: () => this.refreshScreenOffSetting(),
      onLocationRequest: () => void this.location?.request(),
      onGiveUp: () => this.onWsGaveUp(),
    })
  }

  /**
   * A newer run of the app has connected; this one is the leftover.
   *
   * The host launches a new WebView without tearing down the previous one, and
   * from inside neither can see the other — everything-evenhub#16 records two
   * instances running concurrently for sixteen minutes, the stale one still
   * holding the microphone. The server can see both, so it is the one that says
   * which is which.
   *
   * No resume point is saved on the way out. The newcomer has already read the
   * saved one and is where the reader is; writing this instance's position over
   * it would move them back to wherever this run happened to be looking.
   */
  private onSuperseded(by: string): void {
    if (this.stopped) return
    this.log('error', `superseded: retired by instance ${by} — releasing everything`)
    this.shutdown()
    this.platform.onSuperseded?.()
  }

  /**
   * The server has been unreachable long enough to stop trying.
   *
   * Drawn before it goes, and the delay is the whole reason there is a gap
   * between saying so and doing it: a WebView that disappears looks exactly
   * like one the host killed, which is the failure the wearer has been living
   * with. A sentence on the panel is the difference between "it crashed again"
   * and "it could not reach the server, so it closed".
   *
   * `shutdown` runs after the message rather than before it, because it stops
   * the render queue.
   */
  private onWsGaveUp(): void {
    // Already counting down. The client only gives up once — it marks itself
    // closed before saying so — but a second call here would orphan the first
    // timer rather than replace it, and an interval nobody holds is exactly
    // the failure this guard prevents.
    if (this.stopped || this.exitTimer) return
    this.log('error', 'ws: server unreachable — showing the reason, then closing')
    this.state.fatal = 'offline'
    this.render()
    this.exitTimer = setTimeout(() => {
      this.exitTimer = null
      if (this.stopped) return
      this.shutdown()
      this.platform.exitNow?.('server unreachable')
    }, FATAL_LINGER_MS)
  }

  /**
   * Start on canned data instead of connecting.
   *
   * Nothing here opens a socket, so a demo run costs the network nothing and
   * survives having no server at all - which is the situation it exists for.
   */
  startDemo(): void {
    this.demo = true
    this.state.demo = true
    this.demoExtra = []
    this.clearDemoTimer()
    this.onSessionsUpdated(demoSessions())
    this.render()
  }

  /** Leave the demo, taking its data with it. The caller puts the setup guide
   *  back up; this only has to stop being a session list. */
  stopDemo(): void {
    this.demo = false
    this.state.demo = false
    this.clearDemoTimer()
    this.demoExtra = []
    this.state.sessions = []
    this.state.sessionIndex = 0
    this.state.conversation = []
    this.state.mode = 'session_list'
  }

  /**
   * An answer, taken as far as a real one goes.
   *
   * A demo that accepts a reply and shows nothing for it demonstrates the one
   * thing this app is for - answering an agent without a keyboard - stopping
   * one step short of the part that proves it worked. So the answer joins the
   * transcript as the wearer's turn, the workspace goes to work, and the agent
   * answers it.
   */
  private demoReply(text: string): void {
    this.demoExtra.push(demoAnswer(text))
    this.setDemoIndicator('processing')
    this.resumeAutoAdvance()
    this.state.mode = 'conversation'
    void this.loadConversation().then(() => this.render())
    this.clearDemoTimer()
    this.demoTimer = setTimeout(() => {
      this.demoTimer = null
      if (!this.demo || this.stopped) return
      this.demoExtra.push(demoAgentReply(text))
      this.setDemoIndicator('completed')
      void this.loadConversation().then(() => this.render())
    }, DEMO_REPLY_MS)
  }

  /** The answered workspace's own indicator, so the list behind the transcript
   *  tells the same story: asked, working, done. */
  private setDemoIndicator(state: 'processing' | 'completed'): void {
    const target = this.state.sessions[this.state.sessionIndex]
    if (!target) return
    target.indicatorState = state
    // The recap leads the conversation screen and the demo's opening one says
    // the workspace is waiting. Answered, it is not.
    target.ccRecap = demoRecap(state)
  }

  private clearDemoTimer(): void {
    if (!this.demoTimer) return
    clearTimeout(this.demoTimer)
    this.demoTimer = null
  }

  /** Connect the WS and mark this connection as "glasses present". The
   *  relay subscription is (re)sent on every connect; the server answers with
   *  a snapshot, then pushes upserts/removals. */
  connect(): void {
    if (this.stopped) return
    this.refreshScreenOffSetting()
    this.ws.subscribeGlassesRelay(this.platform.onDevice, this.platform.instanceId)
    this.ws.connect()
    // One timer for the life of the app rather than start/stop bookkeeping on
    // every state change. It costs nothing when nothing is working: the tick
    // returns before touching the display.
    //
    // "The life of the app" was taken literally and the ids thrown away, which
    // left nothing able to stop them once the host took the app down — two
    // clocks drawing to a revoked panel for as long as the WebView lasted.
    this.autoTimer = setInterval(() => {
      this.tickScreenOff()
      this.tickIdleExit()
      this.tickAutoAdvance()
      // The slow settings poll rides the same clock: one GET every couple of
      // minutes, so a timeout edited on the phone reaches running glasses
      // without waiting for a reconnect.
      if (++this.settingsPollTicks >= SETTINGS_POLL_TICKS) {
        this.settingsPollTicks = 0
        if (this.foreground && !this.stopped) this.refreshScreenOffSetting()
      }
    }, AUTO_SCROLL_STEP_MS)
  }

  /**
   * Put the panel out once nobody has been here for `SCREEN_OFF_IDLE_MS`.
   *
   * Rides the auto-advance clock rather than owning a timer: a 2.5s grain on
   * a three-minute deadline is noise, and one clock is one thing to stop.
   *
   * The demo never sleeps. It exists to be watched by a reviewer whose first
   * root double-tap must reach the host's exit dialogue - a dark demo would
   * spend that gesture on waking instead, which is the one screen where the
   * gesture's OS meaning is not ours to reassign.
   */
  private tickScreenOff(): void {
    const st = this.state
    if (this.screenOffIdleMs <= 0) {
      // Switching the timeout off is done by someone looking at a dark panel
      // wanting it back; leaving it dark reads as a save that did not work.
      //
      // Not a panel they darkened on purpose. The timeout is off by default
      // and this tick runs every 2.5 seconds, so a deliberate sleep was being
      // undone within a moment of being asked for - and the gesture meant to
      // relight it then reached the screen underneath instead, which is how a
      // recording ended up at its sending screen on a double tap.
      if (st.screenOff && !this.stopped && !this.sleptOnRequest) this.wake(true)
      return
    }
    if (this.stopped || !this.foreground || st.screenOff || this.demo) return
    if (st.mode !== 'session_list' && st.mode !== 'conversation' && st.mode !== 'overlay') return
    if (Date.now() - Math.max(this.lastGestureAt, this.lastActivityAt) < this.screenOffIdleMs) return
    st.screenOff = true
    this.render()
  }

  /**
   * Close the app once nobody has used it for `exitIdleMs`.
   *
   * The glasses drain several times faster while an app is open, with the panel
   * dark and nothing written to it, so putting the panel out does not save the
   * battery and closing does. It counts in the background too, where the drain
   * is the same.
   *
   * Voice and choice are the wearer mid-input: a draft would be lost.
   */
  private tickIdleExit(): void {
    if (this.exitIdleMs <= 0 || this.stopped || this.demo || this.exitTimer) return
    const { mode } = this.state
    if (mode !== 'session_list' && mode !== 'conversation' && mode !== 'overlay') return
    const now = Date.now()
    if (now - Math.max(this.lastGestureAt, this.openedAt) < this.exitIdleMs) return
    if (now - this.lastActivityAt < EXIT_ARRIVAL_GRACE_MS) return
    this.log('info', `idle exit: no gesture for ${Math.round(this.exitIdleMs / 1000)}s`)
    this.saveResumePoint()
    this.shutdown()
    this.platform.exitNow?.('idle')
  }

  /**
   * Take the timeouts the settings screen holds. Fire-and-forget: an app that
   * cannot reach its server keeps the built-in default, which the server's own
   * default matches.
   *
   * Also called on a slow poll (`SETTINGS_POLL_TICKS`), because the screen
   * that edits this is a phone and the glasses are already running: a save
   * that only landed on the next reconnect looked like a save that did not
   * work (measured 2026-08-14, the first edit anyone made from the phone).
   */
  private refreshScreenOffSetting(): void {
    void getGlassesSettings()
      .then((view) => {
        const ms = screenOffMsFrom(view)
        if (ms !== null) this.screenOffIdleMs = ms
        const exitMs = exitIdleMsFrom(view)
        if (exitMs !== null) this.exitIdleMs = exitMs
        this.location?.setEnabled(view.shareLocation === true)
      })
      .catch(() => {})
  }

  /** Relight the panel. The screen underneath was kept, so this is only the
   *  flag and the redraw; callers about to draw a new screen skip the render. */
  private wake(render: boolean): void {
    this.lastActivityAt = Date.now()
    this.sleptOnRequest = false
    if (!this.state.screenOff) return
    this.state.screenOff = false
    if (render) this.render()
  }

  /**
   * Darken the panel now, rather than when the idle timer says so.
   *
   * The timeout answers "I stopped looking"; this answers "not now" - a
   * wearer who is mid-conversation with a person and does not want a lit
   * panel between them. It is the same state either way, so a notice still
   * relights it and a double tap still wakes it. Only that one does: every
   * other gesture is swallowed while the panel is dark, so a sleeve against
   * the ring in a pocket lights nothing.
   *
   * Sleeping is refused on the screens that ARE the input: darkening the
   * panel mid-utterance would leave the wearer speaking into nothing.
   */
  /** Set while the panel is dark because the wearer asked, rather than because
   *  the idle timer ran out. Only that kind survives being foregrounded. */
  private sleptOnRequest = false

  /** For the heartbeat: what the panel is doing, in the log's own words. */
  screenNote(): string {
    const st = this.state
    return ` screen=${st.screenOff ? (this.sleptOnRequest ? 'slept' : 'dark') : 'lit'} mode=${st.mode}${st.mode === 'voice' ? `/${st.voicePhase}${this.listening ? '/listening' : ''}` : ''}`
  }

  sleepNow(): void {
    const st = this.state
    if (st.screenOff || this.stopped) return
    // The screens that ARE the input keep the panel: darkening one mid-gesture
    // would leave the wearer speaking or picking into nothing. Between phrases
    // the voice screen is not one of them - the finger is off, no audio is
    // being taken in, and the draft sits there waiting.
    const resting =
      st.mode === 'session_list' || st.mode === 'conversation' || st.mode === 'overlay' ||
      (st.mode === 'voice' && !this.listening)
    if (!resting) return
    st.screenOff = true
    this.sleptOnRequest = true
    this.render()
  }

  /**
   * An entry of the menu the glasses OS draws for this app was chosen.
   *
   * Which entry means what is decided here rather than where the choice
   * arrives, because it arrives in two places: the host hands the device an
   * item id, and the simulator has a button standing in for the same menu. A
   * mapping written at each of them is one that can differ between them, which
   * is the divergence that only ever reproduces on a device.
   */
  menuItem(itemID: number): void {
    // Stamped inside the branch, not ahead of it. The stamp arms the swallow
    // in `onForegroundExit`, and what justifies swallowing that exit is a
    // property only this entry has: the menu closes and the app comes back to
    // the front, so the exit is a moment rather than a departure. The host's
    // own entries do not come back, and an exit swallowed for one of those is
    // never corrected - nothing arrives to correct it - so the app draws on
    // behind whatever replaced it and the microphone `startVoice` opened stays
    // open under another app.
    if (itemID !== MENU_SLEEP_ID) return
    this.menuItemAt = Date.now()
    this.sleepNow()
  }

  /**
   * When the wearer last chose an entry of the host's menu.
   *
   * Read by `onForegroundExit`, which the host sends immediately afterwards.
   */
  private menuItemAt = 0

  /**
   * Show the next thing that does not fit.
   *
   * Seven lines is not enough for a recap and a conversation at once, so both
   * used to end at `…` — the reader told there was more, with no way to reach
   * it. This walks the overflow instead: the notice strip first, then the
   * pages of the message, one step at a time, and stops when there is nothing
   * left to show rather than looping back.
   *
   * One thing moves at a time. A screen with a scrolling recap above a paging
   * conversation is not readable at a glance, which is the only way this
   * screen is ever read.
   */
  private tickAutoAdvance(): void {
    const st = this.state
    if (st.mode !== 'conversation') return
    // Nobody is looking at this panel, and nothing sent to it would arrive.
    // Advancing anyway would also walk the recap past the point the reader
    // left it, so they come back to the middle of something.
    if (this.stopped || !this.foreground || this.state.screenOff) return
    // Everything has been shown, twice. Drawing again would be for nobody.
    if (this.autoResting) return
    // The reader is working the ring; do not fight them for it.
    if (Date.now() - this.lastGestureAt < AUTO_ADVANCE_IDLE_MS) return
    // They paged back, which the clock never does. Held until they are at the
    // newest message again.
    if (this.readerPinned) return

    const steps = noticeScrollSteps(st)
    if ((st.noticeWindow ?? 0) < steps - 1) {
      st.noticeWindow = (st.noticeWindow ?? 0) + 1
      this.autoTicks = 0
      this.render()
      return
    }

    // The scroll is at its end, or there was nothing to scroll. Either way the
    // strip has said what it has, so the next step waits longer than a line:
    // a page turn's worth, which is also how long the last line deserves
    // before it is taken away.
    const wait = steps > 1 ? AUTO_SCROLL_DWELL_MS : AUTO_PAGE_STEP_MS
    if (++this.autoTicks < wait / AUTO_SCROLL_STEP_MS) return
    this.autoTicks = 0

    const totalPages = this.currentMsgTotalPages()
    if (st.conversationPage < totalPages - 1) {
      // Turning the page drops the recap anyway (deeper paging buys message
      // space with it), so there is nothing to send back to the top.
      st.conversationPage++
      this.render()
      return
    }
    // Nothing further to page to. Back to the first character of the recap and
    // round again, rather than sitting on its tail forever — the reader who
    // looks up a minute later should find it readable from the start.
    if (steps > 1 && (st.noticeWindow ?? 0) !== 0) {
      // Back to the top, then count the pass. Resting at the top rather than
      // on the tail: whenever the reader does look up, the recap reads from
      // its beginning.
      st.noticeWindow = 0
      this.render()
      if (++this.autoPasses >= AUTO_SCROLL_MAX_PASSES) this.autoResting = true
      return
    }
    // Nothing scrolls and no page is left — there is nothing to come back for.
    this.autoResting = true
    // Everything on this screen has been shown. Stop: arriving at the end and
    // staying there is what "read it all" looks like.
  }

  // ── Suspend and resume ──
  //
  // The phone suspends the WebView whenever the Even app goes to the
  // background — lock screen, app switcher — and the app looks dead from the
  // wearer's side. It is not a crash and cannot be prevented from here, so
  // what is left is to come back well: notice the resume, reconnect, and pick
  // up where the reader was rather than at the top of a fresh list.

  /** Anything older than this is not where the reader still is. */
  private static readonly RESUME_WINDOW_MS = 30 * 60 * 1000

  private saveResumePoint(): void {
    const st = this.state
    const session = this.currentSession()
    try {
      this.platform.saveState(
        JSON.stringify({
          at: Date.now(),
          mode: st.mode === 'conversation' ? 'conversation' : 'session_list',
          sessionId: session?.id,
          blockId: st.selectedPaneId,
          offset: st.conversationOffset,
          page: st.conversationPage,
          pinned: this.readerPinned,
        }),
      )
    } catch { /* a resume point is a nicety; never let it take the app down */ }
  }

  /** Put the reader back where they were, if they were there recently. */
  private async restoreResumePoint(): Promise<void> {
    let saved: {
      at?: number
      mode?: string
      sessionId?: string
      blockId?: string
      offset?: number
      page?: number
      pinned?: boolean
    }
    try {
      const raw = await this.platform.loadState()
      if (!raw) return
      saved = JSON.parse(raw)
    } catch {
      return
    }
    if (!saved.at || Date.now() - saved.at > GlassesController.RESUME_WINDOW_MS) return
    if (saved.mode !== 'conversation' || !saved.sessionId) return
    const idx = this.state.sessions.findIndex((s) => s.id === saved.sessionId)
    if (idx < 0) return
    const st = this.state
    this.restoringResumePoint = true
    try {
      st.sessionIndex = idx
      st.selectedPaneId = saved.blockId
      st.mode = 'conversation'
      this.ws.subscribe(saved.sessionId)
      this.render()
      await this.loadConversation()
      // Offset survives; the page does not, because the conversation may have
      // grown and page N of the old text is not page N of the new.
      st.conversationOffset = Math.min(saved.offset ?? 0, Math.max(0, st.conversation.length - 1))
      // The pin is saved as itself: a reader holding a later page of the
      // newest message is at offset 0, so position cannot infer it.
      if (saved.pinned) this.readerPinned = true
      this.render()
    } finally {
      this.restoringResumePoint = false
    }
  }

  /** The app is back. Its socket died while it slept and its screen is stale. */
  onForegroundEnter(): void {
    if (this.stopped) return
    this.foreground = true
    this.openedAt = Date.now()
    // Being brought back is the wearer's doing, so the panel relights: a
    // resume onto a dark screen reads as the crash it took a day to rule out.
    //
    // Except when they put it to sleep themselves. Choosing Sleep from the
    // host's menu backgrounds this app and foregrounds it again as the menu
    // closes, so relighting here undid the very thing they had just asked
    // for - and the panel a wearer deliberately darkened is not one they need
    // reassuring about.
    if (!this.sleptOnRequest) this.wake(false)
    // The timeout may have been retuned from the phone while this slept.
    this.refreshScreenOffSetting()
    this.ws.connect()
    this.render()
    void this.maybeRefreshConversation()
  }

  onForegroundExit(): void {
    // The host sends this the moment an entry of its own menu is chosen, and
    // by then the menu has closed and this app is what the wearer is looking
    // at. Taken at face value it stops the drawing that the entry exists to
    // make possible: the panel darkened on request is still ours to relight
    // when something arrives, and a wearer who chose that entry and then saw
    // a notice never drawn is exactly the case the host's own screen-off
    // already fails at. Measured: the entry is followed by this within a
    // second, and the panel then stayed dark through a notice it had already
    // decided to show.
    //
    // The host's account of what is in front is unreliable in the other
    // direction too - `onForegroundEnter` exists because gestures arrive
    // while this app believes it is hidden.
    if (Date.now() - this.menuItemAt < MENU_CLOSE_MS) return
    // Stop drawing. The host consumes render calls made from the background
    // and drops them before the display, so everything sent from here is BLE
    // traffic that reaches nobody — and a WebView burning its budget on that
    // is a WebView the phone has a reason to throttle.
    this.foreground = false
    this.saveResumePoint()
    // Close the microphone as well. Nothing would have closed it: a recording
    // interrupted by the glasses showing something else went on streaming 16kHz
    // PCM from a screen nobody could see, and the PCM stops arriving while
    // `recording` still claims otherwise. A microphone held open behind a
    // screen nobody is looking at is battery spent on nothing, so it goes
    // whether or not a phrase was open, and the next hold opens it again.
    if (this.recording) {
      // The open still in flight belongs to a device that is about to be
      // stopped. Left valid, its continuation writes `micOpen = true` after
      // the stop has landed, and the next hold then skips an open that never
      // happened - a screen saying it is listening to a closed microphone,
      // with no audio to end the phrase and nothing on it to say why.
      this.voiceRun++
      // Not gated on `micOpen`: an open still in flight lands after this, and
      // the queue is what puts the stop behind it. Gated, a background that
      // arrived mid-open left the device running with nothing watching it.
      this.micOpen = false
      void this.micOp(() => this.platform.stopMicCapture()).catch(() => {})
      // The phrase being spoken goes: the audio stops arriving here and what
      // was captured is half a sentence. The phrases already closed stay.
      // Opening the host's own menu backgrounds this app, and a draft built
      // over several holds is not the wearer asking to throw it away - they
      // come back to it paused, exactly as a release would have left it.
      this.audioChunks = []
      this.phraseSamples = 0
      this.heardSpeech = false
      this.listening = false
      this.state.voiceListening = false
      this.state.voiceLevel = 0
    }
  }

  /** Whether the host has torn this down. Read by the simulator's diagnostics,
   *  where the whole point of the exit buttons is seeing that it took. */
  isStopped(): boolean {
    return this.stopped
  }

  /**
   * Whether this app is still drawing.
   *
   * For the log. The host's own last word on the subject is traced as it
   * arrives, and the two disagree by design - an exit that follows a menu
   * choice is the menu closing - so the heartbeat carries this one, which is
   * what actually decides whether a panel gets written to. It is on the
   * heartbeat and the exit line rather than left to the transitions, because
   * a death with no transition before it cannot otherwise be read as the
   * front dying or the back dying long afterwards.
   */
  isForeground(): boolean {
    return this.foreground
  }

  /**
   * Log a line that says which run wrote it.
   *
   * `main.ts` stamps the run id on everything it traces, and lines written from
   * here were the exception — they reached the log naked, so a reader could not
   * tell which of two concurrent instances produced them, and the id-keyed log
   * monitor dropped them entirely.
   *
   * It mattered most for the one line that exists to identify an instance: the
   * retirement notice named the newcomer and not the run being retired. Fixed as
   * a class rather than a line, because the next `reportLog` added here would
   * have had the same hole.
   */
  private log(level: string, message: string): void {
    const id = this.platform.instanceId
    void reportLog(level, id ? `[${id}] ${message}` : message)
  }

  /** What the wearer last did, and how long ago — for the exit line. */
  lastGesture(): { kind: RingAction | 'none'; agoMs: number } {
    return {
      kind: this.lastGestureKind,
      agoMs: this.lastGestureAt ? Date.now() - this.lastGestureAt : -1,
    }
  }

  /**
   * The host has taken the app down. Put everything back before going quiet.
   *
   * Only reachable from `ABNORMAL_EXIT_EVENT` and `SYSTEM_EXIT_EVENT`, and
   * deliberately not from `requestExit`: asking the host for its exit dialogue
   * is not the same as leaving, and the wearer can cancel it.
   *
   * Until this existed the app kept running after the exit — drawing to a
   * container the host had revoked at about one refused write a second, one run
   * still going 64 minutes later. Official submission guidance rejects exactly
   * that ("Lingering webviews inside the Even Realities App are rejected"), and
   * a mic left open kept the BLE link busy for a screen nobody could see.
   */
  onHostExit(_kind: 'abnormal' | 'system'): void {
    // The host has been seen sending an exit while the app was already leaving,
    // and a second resume point written from a torn-down state is worse than
    // none — it would overwrite the one saved while the reader's place was still
    // known.
    if (this.stopped) return
    // First, because everything below stops things the save reads from.
    this.saveResumePoint()
    this.shutdown()
  }

  /**
   * Release everything this controller started.
   *
   * Idempotent, and safe to call from a handler that may fire more than once —
   * the host has been seen sending an exit while the app was already on the way
   * out. `stopped` is what makes it stick: clearing the timers stops the clocks,
   * but async work already in flight (a conversation load, a transcription)
   * still comes back and calls `render`, so the flag closes that door too.
   */
  private shutdown(): void {
    if (this.stopped) return
    this.stopped = true
    this.location?.stop()
    if (this.autoTimer) {
      clearInterval(this.autoTimer)
      this.autoTimer = null
    }
    // The host can take the run down inside the closing message's own delay,
    // and then there is nothing left for that timer to close.
    if (this.exitTimer) {
      clearTimeout(this.exitTimer)
      this.exitTimer = null
    }
    // A recording the host tore down mid-way: the self-stop would otherwise
    // wake a dead controller up to transcribe and draw.
    this.clearNoticeTimer()
    this.voiceRun++
    this.recording = false
    this.micOpen = false
    this.audioChunks = []
    this.heardSpeech = false
    this.phraseSamples = 0
    this.phrases = []
    // Unconditional: `recording` says whether the PCM was being collected, not
    // whether the microphone is open — `startVoice` opens it before anything
    // sets that flag, and a failed open leaves it false. `audioControl(false)`
    // on a closed mic costs one no-op call; a mic left open costs the wearer's
    // battery until the WebView dies.
    void Promise.resolve(this.platform.stopMicCapture()).catch(() => {})
    this.ws.close()
  }

  // ── Ring input (the single handler set shared by G2 and debug) ──

  /**
   * A sustained press: start speaking, or start the next phrase.
   *
   * The one input every screen still had free. It is spent on the microphone
   * because dictation is the only thing here whose shape matches a press that
   * has a beginning and an end, and because the tap it replaces was the input
   * standing between a wearer and the host's own menu.
   *
   * Taken as it arrives, including the one that opens the host's own menu
   * (`tap` then long press, both of which reach the app). Telling those apart
   * by the gap since the tap cannot work - measured across ten days of the
   * event log, deliberate holds after a tap are spread continuously from 0.9
   * to 3 seconds with the menu's own among them - and the attempt cost the
   * first hold of every dictation, since the tap that opens the voice screen
   * is itself the tap being counted from.
   *
   * What makes that affordable is the rule any screen giving this gesture a
   * meaning has to keep: a press nobody meant must leave nothing behind. Here
   * a phrase with nothing said in it sends no request and adds no line.
   */
  longPress(): void {
    void this.handle('longPress')
  }

  /**
   * The finger came off: the phrase is over.
   *
   * The boundary is the release rather than a stretch of quiet, so a wearer
   * who stops mid-sentence to find a word keeps one phrase instead of two, and
   * a short one closes the moment they let go rather than waiting out a
   * silence rule they cannot see.
   *
   * Only meaningful while a phrase is open. One arriving on a screen that
   * never started listening has nothing to close.
   */
  longPressEnd(): void {
    if (this.state.mode !== 'voice' || !this.listening) return
    this.closePhrase()
  }

  tap(): void { void this.handle('tap') }
  doubleTap(): void { void this.handle('doubleTap') }
  swipeUp(): void { void this.handle('swipeUp') }
  swipeDown(): void { void this.handle('swipeDown') }

  /**
   * A chunk of microphone audio, taken in only while a phrase is open.
   *
   * Between phrases the device is left open and the chunks are dropped here
   * instead. Closing it would be the honest thing to do with a microphone
   * nobody is speaking into, but an open takes long enough that the first word
   * of the next phrase falls inside it - so the gap is paid for in discarded
   * audio rather than in lost words. It is also what keeps the room out of the
   * draft: the wearer thinking between phrases is not dictating, and a
   * television in earshot is not either.
   */
  onAudioData(pcm: Uint8Array): void {
    if (!this.recording || !this.micOpen || !this.listening) return
    this.audioChunks.push(pcm)
    this.phraseSamples += pcm.length >> 1

    const rms = pcmRms(pcm)
    this.showMicLevel(rms)
    // The threshold is no longer a boundary - the finger is. All it decides is
    // whether anything was said at all, so a hold the wearer thought better of
    // does not spend a request on a second of room noise.
    if (rms >= SPEECH_RMS) this.heardSpeech = true
  }

  /** Explicit state machine dispatch: (mode, action) → transition. */
  private async handle(action: RingAction): Promise<void> {
    // Gone. The host keeps delivering ring input to a page it has already
    // revoked, and acting on it would restart the very work `shutdown` stopped.
    if (this.stopped) return
    // Every ring gesture goes through here, so this is the one place that has
    // to know the reader is driving. The auto-advance clock stays out of the
    // way for AUTO_ADVANCE_IDLE_MS afterwards.
    this.lastGestureAt = Date.now()
    this.lastGestureKind = action
    // Only the app the glasses are showing is given ring input, so a gesture
    // outranks a stale `FOREGROUND_EXIT`. Without this the app draws nothing
    // for the rest of its life the first time an ENTER goes missing — which is
    // what cancelling the host's exit dialogue does — and a screen frozen on
    // its last frame is far worse than the traffic the flag was saving.
    if (!this.foreground) {
      this.foreground = true
      this.platform.onForegroundRegained()
    }
    // Someone is here. Whatever the screen had settled into, it starts over.
    this.autoPasses = 0
    this.autoResting = false
    // Dark panel: the double-tap relights it and is spent doing so - it must
    // not fall through to the root exit dialogue, or waking the screen would
    // also ask to leave the app. Everything else is ignored *without* waking,
    // which is the point: a brush against the ring - in a pocket, or while
    // the wearer's hands are busy with something else - is a single touch,
    // and a single touch on a dark screen now does nothing at all.
    if (this.state.screenOff) {
      if (action === 'doubleTap') this.wake(true)
      return
    }
    this.lastActivityAt = Date.now()
    switch (this.state.mode) {
      case 'session_list': return this.onSessionListAction(action)
      case 'conversation': return this.onConversationAction(action)
      case 'overlay': return this.onOverlayAction(action)
      case 'choice': return this.onChoiceAction(action)
      case 'voice': return this.onVoiceAction(action)
    }
  }

  // ── session_list ──

  /** Walk the list one row at a time. Rows are workspaces and, where a
   *  workspace holds more than one and is open, its panes — so the same
   *  gesture moves between workspaces and into them without a second control. */
  private moveListCursor(step: number): void {
    const st = this.state
    const rows = listRowsFor(st)
    if (!rows.length) return
    const i = rowCursor(st) + step
    if (i < 0 || i >= rows.length) return
    const row = rows[i]
    // The notices row is neither a session nor a pane, so where the cursor is
    // cannot be expressed by those two alone. Leaving the session fields as they
    // were is deliberate: swiping onto the notices and back off again returns to
    // the row the reader came from rather than to the top of the list.
    st.listOnNotifications = row.notifications === true
    if (row.notifications) return
    st.sessionIndex = row.sessionIndex
    st.selectedPaneId = row.blockId
  }

  // ── machines ──

  /** Walk the machine screen: the notices row (when there is one) above the
   *  machines, the same shape as the session list. */
  private moveMachineCursor(step: number): void {
    const st = this.state
    const n = machineGroups(st).length
    const onNotices = st.listOnNotifications === true && hasNotificationRow(st)
    const at = onNotices ? -1 : Math.min(Math.max(0, st.machineCursor ?? 0), n - 1)
    const next = at + step
    if (next < 0) {
      if (hasNotificationRow(st)) st.listOnNotifications = true
      return
    }
    if (next >= n) return
    st.listOnNotifications = false
    st.machineCursor = next
  }

  private async onMachineListAction(action: RingAction): Promise<void> {
    const st = this.state
    switch (action) {
      case 'swipeUp':
        this.moveMachineCursor(-1)
        this.render()
        return
      case 'swipeDown':
        this.moveMachineCursor(1)
        this.render()
        return
      case 'tap': {
        if (st.listOnNotifications && hasNotificationRow(st)) {
          this.enterOverlay()
          return
        }
        const group = machineGroups(st)[Math.min(Math.max(0, st.machineCursor ?? 0), machineGroups(st).length - 1)]
        if (!group) return
        st.sessionIndex = group.firstIndex
        st.selectedPaneId = undefined
        st.machinePick = false
        this.render()
        return
      }
      case 'doubleTap':
        // The machines are the root when there are any: the exit dialogue
        // the host expects of a root page (see the session list's double-tap).
        this.askHostToExit()
        return
    }
  }

  private async onSessionListAction(action: RingAction): Promise<void> {
    const st = this.state
    if (showingMachines(st)) return this.onMachineListAction(action)
    switch (action) {
      case 'swipeUp':
        this.moveListCursor(-1)
        this.render()
        return
      case 'swipeDown':
        this.moveListCursor(1)
        this.render()
        return
      case 'tap': {
        // The way in to the relay items. The overlay has always been able to
        // walk all of them — `swipe:next`, with a counter — and until now the
        // only thing that could open it was a question arriving.
        if (st.listOnNotifications && hasNotificationRow(st)) {
          this.enterOverlay()
          return
        }
        const s = this.currentSession()
        if (!s) return
        // A heading opens or shuts; only a pane's own row leads in. The
        // cursor stays on the heading either way, which is where a reader
        // shutting a fold expects to still be.
        if ((s.blocks?.length ?? 0) >= 2 && !st.selectedPaneId) {
          const open = new Set(st.expandedWorkspaces ?? [])
          if (open.has(s.id)) open.delete(s.id)
          else open.add(s.id)
          st.expandedWorkspaces = [...open]
          this.render()
          return
        }
        // A tap on a row is the wearer choosing, so it outbids a tablet left
        // visible on a desk. The subscribe below cannot say that on its own -
        // following the focus makes the identical call.
        this.ws.claimFocus(s.id)
        this.ws.subscribe(s.id)
        st.mode = 'conversation'
        st.conversation = []
        st.conversationOffset = 0
        st.conversationPage = 0
        st.noticeWindow = 0
        this.resumeAutoAdvance()
        this.render()
        await this.loadConversation()
        this.render()
        return
      }
      case 'doubleTap':
        // The root page owes the host its exit dialogue. Even Hub review
        // rejects an app whose home screen does not call
        // `shutDownPageContainer(1)` on a double-tap ("Please ensure double
        // tapping at the root page on OS can invoke exit dialogue"), and the
        // OS treats root double-tap as the way out whether or not the app
        // agrees — which is how an app with its own meaning for the gesture
        // gets exited by someone who thought they were doing something else.
        //
        // The waiting overlay used to be here. It is not lost: an item that
        // needs an answer opens the overlay by itself, which is the path
        // every waiting item has actually arrived by.
        //
        // A demo root is still a root: the same gesture asks the same question
        // there. Routing it back to the setup screen instead would make the
        // one screen a reviewer reaches first the one place the gesture means
        // something else.
        //
        // With peers the machines are the root and this list is
        // one level down, so the same gesture goes up to them instead.
        if (hasMachineScreen(st)) {
          const current = st.sessions[st.sessionIndex]
          const idx = current ? machineGroups(st).findIndex((g) => g.id === machineOf(current)) : 0
          st.machineCursor = Math.max(0, idx)
          st.listOnNotifications = false
          st.machinePick = true
          this.render()
          return
        }
        this.askHostToExit()
        return
    }
  }

  // ── conversation ──

  private async onConversationAction(action: RingAction): Promise<void> {
    const st = this.state
    switch (action) {

      case 'swipeUp': {
        const wasAt = [st.conversationOffset, st.conversationPage, st.noticeWindow ?? 0]
        // Page up within message, then previous message(s)
        if (st.conversationPage > 0) {
          st.conversationPage--
        } else if (st.conversationOffset < st.conversation.length - 1) {
          const jump = getMultiCountAt(st.conversation, st.conversationOffset)
          st.conversationOffset = Math.min(st.conversation.length - 1, st.conversationOffset + jump)
          st.conversationPage = Math.max(0, this.currentMsgTotalPages() - 1)
        } else if (st.conversationHasMore && !st.conversationLoading) {
          // At oldest loaded message — fetch more. Offset is measured from the
          // newest, so existing messages keep their offsets after prepending.
          const loaded = await this.loadMoreConversation()
          if (loaded && st.conversationOffset < st.conversation.length - 1) {
            const jump = getMultiCountAt(st.conversation, st.conversationOffset)
            st.conversationOffset = Math.min(st.conversation.length - 1, st.conversationOffset + jump)
            st.conversationPage = Math.max(0, this.currentMsgTotalPages() - 1)
          }
        }
        // A scroll that moved something is a hand on the ring. One that moved
        // nothing is not reading - pinning it would silently freeze the
        // transcript, on the gesture that used to mean "catch me up".
        if (st.conversationOffset !== wasAt[0] || st.conversationPage !== wasAt[1] || (st.noticeWindow ?? 0) !== wasAt[2]) {
          this.readerPinned = true
        }
        this.render()
        return
      }
      case 'swipeDown': {
        const wasAt = [st.conversationOffset, st.conversationPage, st.noticeWindow ?? 0]
        // Page down within message, then next message(s)
        const totalPages = this.currentMsgTotalPages()
        if (st.conversationPage < totalPages - 1) {
          st.conversationPage++
        } else if (st.conversationOffset > 0) {
          const jump = getMultiCountAt(st.conversation, st.conversationOffset - 1)
          st.conversationOffset = Math.max(0, st.conversationOffset - jump)
          st.conversationPage = 0
          st.noticeWindow = 0
        }
        // Same movement check both ways; the newest message is where a reader
        // lingers, so arriving there by hand is not a release either.
        if (st.conversationOffset !== wasAt[0] || st.conversationPage !== wasAt[1] || (st.noticeWindow ?? 0) !== wasAt[2]) {
          this.readerPinned = true
        }
        this.render()
        return
      }
      case 'tap': {
        const top = this.queue.topWaiting()
        const cur = this.currentSession()
        if (top && cur && top.sessionId !== cur.id) {
          // Tap on the overlay banner: the waiting item belongs to another
          // session → jump to it.
          await this.jumpToItem(top)
          return
        }
        if (top) {
          // Waiting item for the session being viewed → respond. Structured
          // relay choices win; terminal scraping is the fallback.
          if (top.choices?.length) {
            this.enterChoice(
              top.choices,
              { sessionId: top.sessionId, blockId: top.blockId, itemId: top.id },
              this.inlineFromItem(top),
              top.choiceDetails,
              top.choiceFreeText,
              top.choiceKeys,
              top.choiceFieldRows,
              top.choiceSend,
            )
            return
          }
          // No options on the item means the server could not read any, and it
          // is the only party that reads. There used to be a second reading
          // here, of the terminal buffer, and it is what actually served the
          // junk: a `grep` listing and a paragraph of prose, both offered as
          // menus on 2026-08-12. Speaking the answer is the honest fallback.
          await this.startVoice({ sessionId: top.sessionId, blockId: top.blockId, itemId: top.id })
          return
        }
        // No relay item: the tap opens the microphone's screen without
        // opening the microphone. Speaking is the hold, once there.
        //
        // Two steps rather than one because the gap between them is where
        // anything that has to lead the instruction goes - a line break today,
        // a saved command like `/compact` later. A hold that started recording
        // from here left nowhere to put them.
        //
        // Resolved against the open workspace rather than read raw: the cursor
        // keeps `selectedPaneId` from wherever it last stood, and several paths
        // move `sessionIndex` without it (a refresh reordering the list, a
        // relay item opening a conversation). A pane id from the previous
        // workspace is not a pane of this one, and the server — correctly —
        // refuses to guess, so the reply used to 404 into a swallowed catch.
        // Undefined here means "this workspace's active pane", which is the
        // right fallback and the one the server already implements.
        const blockId = this.currentPane()?.blockId
        // The demo has no server behind it, so its picker is scripted here
        // rather than arriving as a relay item. It is the multi-select, which
        // is the picker with the most to show.
        if (this.demo && cur && isSessionWaiting(cur)) {
          this.enterChoice(demoChoices(), { sessionId: cur.id, blockId })
          return
        }
        if (cur) await this.startVoice({ sessionId: cur.id, blockId })
        return
      }
      case 'doubleTap': {
        // The pin is the innermost level, so it comes off ahead of the banner
        // dismiss: behind the dismiss, the release was out of reach for as
        // long as anything stayed queued - and with the refresh honoring the
        // pin, so was a live transcript. The queued item keeps its turn; it
        // takes the next double-tap.
        if (this.readerPinned) {
          st.conversationOffset = 0
          st.conversationPage = 0
          // Handed back the same way every other release does it, because a
          // reader cannot see which path released the screen: the notice goes
          // back to its first window rather than sitting where the clock had
          // walked it to, and the footer redraws before the load rather than
          // after it - a gesture whose only sign is a word that appears when
          // the network gets round to it reads as a gesture that missed.
          st.noticeWindow = 0
          this.resumeAutoAdvance()
          this.render()
          await this.loadConversation()
          this.render()
          return
        }
        // Double-tap on the overlay banner = dismiss ("later / on PC").
        const top = this.queue.topWaiting()
        if (top) {
          await this.dismissItem(top)
          return
        }
        // Back out one level at a time. Having read some way into the history,
        // the way out is to the top of it — swiping all the way down again to
        // leave is the wrong amount of work. Only from the newest message does
        // the same gesture leave the session.
        if (st.conversationOffset > 0 || st.conversationPage > 0) {
          st.conversationOffset = 0
          st.conversationPage = 0
          st.noticeWindow = 0
          this.resumeAutoAdvance()
          this.render()
          await this.loadConversation()
          this.render()
          return
        }
        st.mode = 'session_list'
        // One level up from a conversation is its machine's
        // list, whatever screen the jump into it was made from.
        st.machinePick = false
        // The one moment the order is allowed to change: whatever started
        // waiting while this conversation was open should be at the top when
        // the list comes back, and the cursor is not moving yet.
        this.resortSessions()
        this.render()
        return
      }
    }
  }

  // ── overlay ──

  private async onOverlayAction(action: RingAction): Promise<void> {
    const st = this.state
    // The wearer is driving now; a notification must not vanish mid-gesture.
    this.clearNoticeTimer()
    const items = this.queue.sorted()
    const item = (st.overlayItemId ? this.queue.get(st.overlayItemId) : undefined) || items[0]
    switch (action) {
      case 'swipeUp':
      case 'swipeDown': {
        if (items.length < 2) return
        const idx = item ? items.indexOf(item) : 0
        const delta = action === 'swipeDown' ? 1 : -1
        st.overlayItemId = items[(idx + delta + items.length) % items.length].id
        this.render()
        return
      }
      case 'tap': {
        if (!item) {
          this.exitOverlay()
          return
        }
        // Jump to the item's session (subscribe + open conversation; choice
        // mode when the item carries structured choices).
        await this.jumpToItem(item)
        return
      }
      case 'doubleTap': {
        if (!item) {
          this.exitOverlay()
          return
        }
        await this.dismissItem(item)
        return
      }
    }
  }

  // ── choice ──

  /**
   * The key the pane takes for this row.
   *
   * Its position, for every agent that numbers its rows `1.`, `2.`, `3.` - and
   * whatever the server says otherwise. Grok writes the keys itself and its
   * free-text row answers to `z`, so counting would have sent it a `4` it has
   * no option for.
   */
  private choiceKeyFor(index: number): string {
    return this.state.choiceKeys?.[index] ?? String(index + 1)
  }

  /**
   * What finishes a multi-select.
   *
   * The send row is this app's own - it is not one of the pane's options - so
   * it has no `choiceKeys` entry and the server names it separately. The Tab
   * is what this always sent, and is kept for a server that names nothing:
   * against Claude Code it moves the pane's cursor to the Submit button and
   * stops, which is why the walk exists, but it is still the only thing known
   * to do anything at all on a pane this app has never been told about.
   */
  private sendKey(): string {
    return this.state.choiceSend ?? '\t'
  }

  private async onChoiceAction(action: RingAction): Promise<void> {
    const st = this.state
    const rows = choiceRows(st).length
    switch (action) {
      case 'swipeUp': {
        if (st.choiceIndex <= 0) return Promise.resolve()
        st.choiceIndex--
        this.render()
        return Promise.resolve()
      }
      case 'swipeDown': {
        if (st.choiceIndex >= rows - 1) return Promise.resolve()
        st.choiceIndex++
        this.render()
        return Promise.resolve()
      }
      case 'tap':
        // The row that takes text, before anything else looks at the row.
        //
        // It used to be tested last, after the multi-select branch below had
        // already returned - so on a multi-select the microphone never opened.
        // Recorded on 2026-08-12: a wearer tapped `Type something`, got a
        // ticked box and no dictation, tapped `Chat about this` and got a
        // screen that did not move at all. The second one had reached the pane
        // and taken the question down with it; the panel just never followed.
        //
        // Every agent draws one of these rows and the ring cannot type into
        // any of them - which is why they used to be dropped before the item
        // was built at all. The glasses have a microphone, so this is the row
        // a wearer wants when none of the options fit, and it has to behave
        // the same way on both kinds of list.
        if (!onChoiceSend(st) && this.state.choiceFreeText?.includes(st.choiceIndex)) {
          await this.answerByVoice(st.choiceIndex)
          return
        }
        // What a tap does depends on the row, and the row says which. An option
        // is answered by its own number; the send row is the Tab that carries a
        // multi-select on to the next question.
        if (st.choiceMulti && !onChoiceSend(st)) {
          // Tick it here as well as on the pane. The relay's re-read is what
          // makes it true, and that is a tick of the clock away - long enough
          // for a toggle to look like a gesture that did nothing.
          this.toggleLocalChoice()
          // A list with no keys of its own is ticked by walking to the row and
          // pressing Enter - which is what `sendInlineChoice` does, and it
          // remembers where it left the pane's cursor. That memory is the whole
          // difference: the relay re-reads every five seconds, and a wearer
          // ticking three boxes in three seconds would otherwise walk the
          // second and third from where the pane no longer is.
          if (this.inlineChoices) this.sendInlineChoice(st.choiceIndex)
          else await this.sendKeyStrokes(this.choiceKeyFor(st.choiceIndex))
          return
        }
        // The send row is this app's own and is not a row of the pane, so a
        // walk to it would be a walk to an option. It has its own key.
        if (onChoiceSend(st)) await this.sendKeyStrokes(this.sendKey())
        else if (this.inlineChoices) this.sendInlineChoice(st.choiceIndex)
        else await this.sendKeyStrokes(this.choiceKeyFor(st.choiceIndex))
        this.answeredItem(this.choiceTarget?.itemId)
        this.choiceFollowUntil = Date.now() + CHOICE_FOLLOW_MS
        this.echoAnswer(this.pickedText())
        if (this.demo) {
          const picked = this.pickedText()
          if (picked) this.demoReply(picked)
          else st.mode = 'conversation'
          this.render()
          return Promise.resolve()
        }
        st.mode = 'conversation'
        this.resumeAutoAdvance()
        this.render()
        void this.loadConversation().then(() => this.render())
        return Promise.resolve()
      case 'doubleTap':
        // Cancel without answering — the item stays queued. The same gesture
        // does the same thing on every screen, which is why the multi-select's
        // send is a row and not this.
        // Nothing was answered, so nothing follows: a picker that reopened
        // itself after being closed would be the app overruling the wearer.
        this.choiceTarget = null
        this.choiceFollowUntil = 0
        st.mode = 'conversation'
        this.render()
        return Promise.resolve()
    }
  }

  /**
   * Answer the row that takes text, by opening the microphone at it.
   *
   * Every such row is reached the same way from here - send the key it was
   * given, then listen. What the key *is* differs, and deciding that is the
   * server's job: a digit for the rows that open a prompt, the arrows that put
   * the pane's cursor on the row for the ones that are a field. The app has no
   * rule of its own about which, on purpose. A rule here costs an ehpk build
   * and a store review every time an agent draws its picker differently, and
   * two agents already do.
   *
   * The two differ afterwards, which the item says outright (`choiceFieldRows`)
   * rather than leaving to be inferred from the shape of a label:
   *
   * - a prompt row is finished with. Its key takes the question down, the item
   *   is answered, and the transcript is sent as a whole turn.
   * - a field is one row of a list still being answered. The words go in where
   *   they stand and the picker stays up.
   */
  private async answerByVoice(index: number): Promise<void> {
    const target = this.choiceTarget
    if (!target) return
    // Sent even when empty: the server has a walk of no steps to express when
    // the pane is already sitting on the row, and an empty key is how.
    const key = this.choiceKeyFor(index)
    if (key) await this.sendKeyStrokes(key)
    if (this.state.choiceFieldRows?.includes(index)) {
      await this.startVoice({ ...target, fillsField: true })
      return
    }
    this.answeredItem(target.itemId)
    await this.startVoice(target)
  }

  /**
   * Tick or untick the option under the cursor, in this app's own copy.
   *
   * The pane is the authority and its redraw arrives through the relay, so this
   * is a guess - but a guess that is right every time except when the key never
   * landed, and the next re-read corrects it. Without it the panel showed the
   * old box for as long as it took the server to look again, which reads as a
   * tap that did nothing on the one screen whose whole subject is the tap.
   */
  private toggleLocalChoice(): void {
    const st = this.state
    const opt = st.choiceOptions[st.choiceIndex]
    if (opt === undefined) return
    st.choiceOptions = st.choiceOptions.map((o, i) =>
      i === st.choiceIndex
        ? isChecked(o)
          ? o.replace(/\[[xX*\u2713\u2714]\]/, '[ ]')
          : o.replace('[ ]', `[${CHECK_MARK}]`)
        : o,
    )
    this.render()
  }

  /** What the wearer answered, as a sentence: the ticked options in a
   *  multi-select, the option under the cursor in a single-pick list. Null when
   *  a multi-select was sent with nothing ticked - there is no answer to relay
   *  and the demo should not invent one. */
  private pickedText(): string | null {
    const st = this.state
    if (!st.choiceMulti) {
      const one = st.choiceOptions[st.choiceIndex]
      return one ? choiceLabel(one) : null
    }
    const picked = st.choiceOptions.filter(isChecked).map(choiceLabel)
    return picked.length ? picked.join(', ') : null
  }

  /**
   * Say what was just sent, for a couple of seconds.
   *
   * The item itself stays until the server sees the pane move - a scraped
   * question belongs to the pane's blocked epoch and the app does not own its
   * lifetime. That leaves the tap silent, which on the device read as not
   * knowing whether the pick had gone anywhere. This says only what the app
   * actually knows: these are the keys that went.
   */
  private echoAnswer(text: string | null): void {
    if (!text) return
    this.state.answered = { text, until: Date.now() + ANSWER_ECHO_MS }
    if (this.echoTimer) clearTimeout(this.echoTimer)
    this.echoTimer = setTimeout(() => {
      this.echoTimer = null
      // Left in place rather than cleared on a timer alone: `relayBannerLines`
      // checks the clock too, so a render that happens for any other reason
      // already shows the right thing. This one exists to make a render happen
      // when nothing else would.
      this.render()
    }, ANSWER_ECHO_MS)
  }

  private echoTimer: ReturnType<typeof setTimeout> | null = null

  /**
   * Choice keys go to the item's sessionId+blockId. REST needs no subscription
   * and routes to the exact blocked pane; WS input is the fallback.
   *
   * Only ever a key that names what it wants - a digit, a Tab, an Enter - and
   * never an arrow. Arrows made this screen a second cursor over the pane's
   * own, and the two came apart the moment anything redrew: every tick of a
   * multi-select box changes the option text, the relay re-reads it, the picker
   * reopens on the new item at row 1 while the pane's cursor is still on row 3,
   * and from then on each swipe moves the pane from somewhere the wearer cannot
   * see. Measured on a live pane on 2026-08-06 - three swipes in, the panel
   * offered `Banana` and the pane was sitting on `Type something`.
   *
   * `1`..`9` sidesteps all of it. Claude Code and kimi both take an option's own
   * number - choosing it in a single-pick list, ticking it in a multi-select -
   * and neither moves its cursor when they do, so there is no second cursor to
   * keep in step. The index this app holds is now a display cursor and nothing
   * more, which is what it always looked like from the outside.
   */
  /**
   * The same, one keystroke per write.
   *
   * A walk sent as `\x1b[B\x1b[B\x1b[B\x1b[B` in a single write moves Claude
   * Code's cursor **nothing at all** - measured against 2.1.228 on 2026-08-13,
   * against the same pane where one arrow per write moves one row each time.
   * Its input is read a chunk at a time and a chunk is taken for one key, so
   * everything after the first sequence is dropped; a walk ending in Enter
   * fared worse still, arriving as a bare Enter that toggled whatever row the
   * cursor had not moved off.
   *
   * The gap matters as much as the split: two writes inside one turn of the
   * event loop can still reach the pane as one read.
   */
  private async sendKeyStrokes(data: string): Promise<void> {
    const keys = splitKeystrokes(data)
    for (let i = 0; i < keys.length; i++) {
      // Awaited, not merely spaced: a keystroke is one HTTP request, and two in
      // flight together arrive in whichever order they finish. A walk delivered
      // out of order lands somewhere else and presses whatever is there.
      if (i > 0) await new Promise((r) => setTimeout(r, KEYSTROKE_GAP_MS))
      await this.sendChoiceKey(keys[i])
    }
  }

  private async sendChoiceKey(data: string): Promise<void> {
    const t = this.choiceTarget
    if (!t) return
    // Cursor movement is local to the panel in a demo; there is no pane whose
    // cursor could disagree with it, and nothing to send a key to.
    if (this.demo) return
    if (t.blockId) {
      await sendPaneInput(t.sessionId, t.blockId, data).catch(() => {
        this.ws.sendInput(t.sessionId, data)
      })
    } else {
      this.ws.sendInput(t.sessionId, data)
    }
  }

  // ── voice ──

  private async onVoiceAction(action: RingAction): Promise<void> {
    switch (action) {
      case 'longPress':
        // Between phrases, this is how the next one begins. During one it is
        // a no-op rather than a second start: the finger arriving again while
        // the wearer is already mid-sentence means nothing new.
        if (this.state.voicePhase !== 'recording' || this.listening) return
        this.listening = true
        this.state.voiceListening = true
        this.renderDraft()
        // Closed while the app was in the background; open it again before the
        // wearer gets far into the phrase.
        if (!this.micOpen) await this.beginCapture()
        return
      case 'tap':
        if (this.state.voicePhase === 'recording') {
          await this.stopAndTranscribe()
          return
        }
        if (this.state.voicePhase === 'confirm' && this.state.voiceText) {
          await this.sendVoice()
        }
        return
      // Back one screen, which from a finished draft is the microphone it came
      // from rather than the way out entirely. Cancelling a sending screen
      // returns what was being sent; it does not throw it away. Double-tapping
      // again from there is what abandons it - the same "leave" this gesture
      // means everywhere, arrived at one step at a time.
      //
      // Except when the microphone is what failed. That screen is reached
      // without passing through a recording, so the step this escape is made of
      // does not exist there and the gesture would only retry the open. A
      // permission does not change between two double-taps - the host refuses
      // this capability outright and silently - so the way out of that one is
      // out.
      case 'doubleTap':
        if (this.state.voicePhase === 'confirm' && !this.state.voiceMicFailed) {
          await this.resumeVoice()
        } else {
          await this.cancelVoice()
        }
        return
      // Up goes back, down goes on - the direction every other screen already
      // reads that way (the conversation swipes up into older messages, the
      // picker up towards the first row). A draft is the same shape: its
      // beginning is up, and its newest phrase is the one at the end.
      case 'swipeUp':
        if (this.state.voicePhase === 'confirm') this.turnDraftPage(-1)
        else this.undoPhrase()
        return
      case 'swipeDown':
        // Letting go is what ends a phrase now, so this gesture came free on
        // the recording screen. It spends it on the one thing a voice cannot
        // say.
        if (this.state.voicePhase === 'confirm') this.turnDraftPage(1)
        else this.breakLine()
        return
    }
  }

  private async startVoice(target: ReplyTarget): Promise<void> {
    this.voiceTarget = target
    this.phrases = []
    this.state.voicePhrases = []
    this.state.voicePage = 0
    this.state.voiceHeardSpeech = false
    this.state.mode = 'voice'
    this.state.voicePhase = 'recording'
    this.state.voiceText = ''
    this.state.voiceFailed = false
    this.state.voiceFailedScreen = undefined
    this.state.voiceSessionName = this.sessionLabel(target.sessionId)
    // Opened, not listening. The tap asks for the screen; the hold asks for
    // the microphone. The device is started anyway so the first hold reaches
    // an open one - waiting until then costs the first word of the first
    // phrase, which is the one nobody thinks to repeat.
    this.listening = false
    this.state.voiceListening = false
    this.state.voiceOpening = true
    this.render()
    await this.beginCapture()
    this.state.voiceOpening = false
    this.render()
  }

  /**
   * Open the microphone at the start of a phrase. False when it would not open.
   *
   * Nothing to open in a demo: transcription is the server's job and a demo has
   * no server, so a real recording would arrive at "(nothing was recognized)"
   * every time. The screens and the gestures are unchanged; only the audio is
   * not real.
   */
  private askHostToExit(): void {
    this.exitDialogueRaised = true
    this.platform.requestExit()
  }

  private async beginCapture(): Promise<void> {
    this.audioChunks = []
    this.phraseSamples = 0
    this.heardSpeech = false
    this.state.voiceLevel = 0
    this.state.voiceMicFailed = false
    this.state.voiceMicNeedsRestart = false
    this.recording = true
    this.micOpen = false
    const run = ++this.voiceRun
    if (this.demo) {
      this.micOpen = true
      return
    }
    // A host that answers with neither true nor false has still not opened a
    // microphone, and left as a rejection it would take the caller down with it.
    const opened = await this.micOp(() => this.platform.startMicCapture()).catch(() => false)
    // Nothing below belongs to this run any more, so none of it is written -
    // not the failure flag either, which would otherwise report this run's
    // microphone trouble on the screen of the one that replaced it.
    if (run !== this.voiceRun) {
      // The microphone is a single device: closing it here would close it on
      // whoever is recording now. Only a microphone nobody is using is ours to
      // put back - and nobody else's stop can do it for us, because the run
      // that left had not opened this one yet.
      if (opened && !this.recording) void this.micOp(() => this.platform.stopMicCapture())
      return
    }
    if (!opened) {
      this.recording = false
      this.state.voiceMicFailed = true
      this.state.voiceMicNeedsRestart = this.exitDialogueRaised
      this.state.voicePhase = 'confirm'
      this.render()
      return
    }
    this.micOpen = true
  }

  /**
   * Run one microphone call after the last one, never beside it.
   *
   * There is one microphone, and a stop already on its way to the host will
   * close whatever is open when it lands - including a recording that started
   * after it. Queued, the start that follows a stop happens after it, and the
   * device ends up in the state the last gesture asked for.
   */
  private micOp<T>(op: () => Promise<T>): Promise<T> {
    const next = this.micChain.then(op, op)
    this.micChain = next.then(
      () => {},
      () => {},
    )
    return next
  }

  /**
   * Back to the draft after seeing it, rather than sending it as it stands.
   *
   * Reached by a double tap, so the finger is not down: this returns the
   * screen and leaves the microphone waiting, exactly as the tap that opened
   * it did. The next phrase begins on a hold, like every other one.
   */
  private async resumeVoice(): Promise<void> {
    if (this.recording) return
    this.state.voicePhase = 'recording'
    this.state.voiceFailed = false
    this.state.voiceFailedScreen = undefined
    this.render()
    await this.beginCapture()
  }

  /**
   * Put the loudness on the panel, but not on every chunk of audio.
   *
   * Every redraw is a BLE write, which the glasses' battery pays for, so this
   * draws only when the step has actually changed and never faster than
   * `LEVEL_REDRAW_MS`. What goes out is one container either way: the meter is
   * the only thing that moved, and a container whose content has not changed is
   * skipped before it reaches the panel.
   */
  private showMicLevel(rms: number): void {
    if (this.stopped || !this.foreground || this.state.screenOff) return
    const level = micLevel(rms)
    if (level === this.state.voiceLevel) return
    const now = Date.now()
    // A voice crossing a step boundary on alternate chunks would otherwise
    // redraw as fast as the audio arrives.
    if (now - this.lastLevelDrawAt < LEVEL_REDRAW_MS) return
    this.lastLevelDrawAt = now
    this.state.voiceLevel = level
    this.render()
  }


  /**
   * End the phrase being spoken and send it to be transcribed.
   *
   * Room noise is not a phrase. Sending it spends a request to be told what
   * silence sounds like, and what comes back is not nothing - it is a stock
   * sign-off Whisper invents, which would then be in the draft.
   */
  private closePhrase(): void {
    const audio = trimSilence(concatPcm(this.audioChunks))
    const spoke = this.heardSpeech
    this.audioChunks = []
    this.phraseSamples = 0
    this.heardSpeech = false
    // The phrase is over, so stop taking audio in. The wearer arms the next
    // one with another long press - which is the point of the change: the gap
    // between phrases is theirs to think in, not the room's to dictate into.
    this.listening = false
    this.state.voiceListening = false
    if (!spoke) {
      this.renderDraft()
      return
    }
    this.state.voiceHeardSpeech = true
    const phrase: DraftPhrase = { text: null, failed: false }
    this.phrases.push(phrase)
    this.renderDraft()
    void this.transcribePhrase(phrase, audio)
  }

  private async transcribePhrase(phrase: DraftPhrase, audio: Uint8Array): Promise<void> {
    let text = ''
    let failed = false
    let failedScreen: string | undefined
    try {
      text = await this.platform.transcribeAudio(audio, this.voiceTarget?.sessionId)
    } catch (err) {
      // Kept apart from an empty transcript: the request not arriving and the
      // audio holding no words are different things to be told, and only one
      // of them is answered by speaking more clearly.
      console.warn('[voice] transcription failed:', err)
      failed = true
      // Read by shape, not by class: the simulator's platform rethrows the
      // same error, but a test's or another platform's need not be one.
      const screen = (err as { screen?: unknown } | null)?.screen
      if (typeof screen === 'string') failedScreen = screen
    }
    // Taken back, or the whole draft cancelled, while this was in flight.
    // These words belong to a phrase that no longer exists, and redrawing the
    // panel to say so costs a BLE round trip for a screen that has moved on.
    if (!this.phrases.includes(phrase)) return
    phrase.text = text
    phrase.failed = failed
    phrase.failedScreen = failedScreen
    this.renderDraft()
  }

  /** Rebuild the draft from its phrases, and let the wait end when they are in. */
  private renderDraft(): void {
    const st = this.state
    // Two shapes of the same thing: the lines a wearer reads and checks an undo
    // against, and the one string an agent is given.
    st.voicePhrases = this.phrases.map((p) =>
      p.br
        ? { kind: 'break' }
        : p.failed ? { kind: 'lost' } : p.text === null ? { kind: 'pending' } : { kind: 'text', text: p.text },
    )
    // Whatever moved, the wearer is being shown a different draft from the one
    // they were reading - so it starts from the top again rather than holding a
    // page number that now points somewhere else.
    st.voicePage = 0
    st.voiceText = joinPhrases(this.phrases.map((p) => p.text ?? ''))
    // One phrase that did not come back is a gap in a draft that still has
    // words in it; only a draft with nothing left in it is worth the screen
    // that says the recording was not the problem.
    st.voiceFailed = !st.voiceText && this.phrases.some((p) => p.failed)
    st.voiceFailedScreen = st.voiceFailed ? this.phrases.find((p) => p.failedScreen)?.failedScreen : undefined
    if (st.voicePhase === 'transcribing' && !this.phrases.some((p) => p.text === null)) {
      st.voicePhase = 'confirm'
    }
    this.render()
  }

  /**
   * Move through a draft that outgrew the panel.
   *
   * By hand rather than on a clock: this screen is a decision, and one that
   * has to be waited out is worse than one that has to be worked. Past either
   * end nothing happens, so a swipe cannot walk off the draft.
   */
  private turnDraftPage(by: number): void {
    const st = this.state
    const page = Math.max(0, Math.min((st.voicePage ?? 0) + by, confirmDraftPages(st) - 1))
    if (page === (st.voicePage ?? 0)) return
    st.voicePage = page
    this.render()
  }

  /**
   * Take back the last phrase.
   *
   * The last *closed* one, not the words being spoken now: those are not on
   * the screen yet, and a gesture that removed something invisible would be
   * indistinguishable from one that did nothing.
   */
  /**
   * Put a line break where the wearer is standing in the draft.
   *
   * The one character dictation cannot produce: a transcript arrives with
   * punctuation and never with structure, so an instruction with two parts to
   * it came out as one run of words. Offered between phrases, where the finger
   * is off and the draft is sitting still - during one the touchpad is held
   * and the gesture cannot arrive anyway.
   */
  private breakLine(): void {
    if (this.state.voicePhase !== 'recording' || this.listening) return
    this.phrases.push({ text: '\n', failed: false, br: true })
    this.renderDraft()
  }

  private undoPhrase(): void {
    if (this.phrases.length === 0) return
    this.phrases.pop()
    this.renderDraft()
  }

  private async stopAndTranscribe(): Promise<void> {
    if (!this.recording) return
    this.recording = false
    this.micOpen = false
    const run = ++this.voiceRun
    // Whichever of the two stopped it, the other must not fire later.
    this.state.voicePhase = 'transcribing'
    // Before the microphone has finished closing, not after. The wearer has
    // said they are done, and a screen still promising `tap:done` for as long
    // as the host takes to answer is promising an action that now does nothing.
    this.render()
    if (this.demo) {
      await new Promise((resolve) => setTimeout(resolve, DEMO_TRANSCRIBE_MS))
      if (run !== this.voiceRun) return
      // Through the draft, like everything else. A demo has no audio to make a
      // phrase out of, but it has the same screens and the same gestures, and
      // an undo that quietly did nothing was the difference showing.
      this.phrases.push({ text: demoTranscript(), failed: false })
      this.renderDraft()
      return
    }
    await this.micOp(() => this.platform.stopMicCapture()).catch(() => {})
    // Left, or started again, while the microphone was closing. Everything
    // below writes the draft and the phase, and both belong to whoever is
    // recording now.
    if (run !== this.voiceRun) return
    this.closePhrase()
    this.renderDraft()
  }

  /**
   * Free-text voice reply → POST prompt with the item's sessionId + blockId.
   *
   * A send that failed used to be indistinguishable from one that worked: the
   * error was swallowed, the item was marked answered anyway, and the screen
   * went back to the conversation. Spoken words disappeared with nothing to
   * say where — the only trace was a 404 in the server log, and only if someone
   * thought to look. So a failure now keeps the confirm screen up (the text is
   * still there, tap sends it again) and says so in the log.
   */
  private async sendVoice(): Promise<void> {
    const t = this.voiceTarget
    const text = this.state.voiceText?.trim()
    if (t && text) {
      try {
        // Nothing is sent - there is no agent - but the conversation moves on
        // as it would have, which is the point of demonstrating this at all.
        if (this.demo) {
          this.demoReply(text)
          return
        }
        // Typed where the pane's cursor stands, and nothing more: no Enter.
        //
        // A prompt is a whole turn - it is entered and the pane moves on. This
        // is one row of a picker being filled in, and Enter there toggles the
        // row rather than submitting it. So the words go in and the picker
        // stays up, which is also what the wearer sees: the row now reads back
        // what they said, and the send row is still theirs to press.
        if (t.fillsField) {
          this.fillChoiceField(text)
          return
        }
        await sendPrompt(t.sessionId, text, t.blockId)
      } catch (err) {
        this.log(
          'error',
          `voice send failed (session=${t.sessionId} pane=${t.blockId ?? 'active'}): ${err}`,
        )
        return
      }
      this.answeredItem(t.itemId)
    }
    this.state.mode = 'conversation'
    // Speaking is the other explicit "yours again" signal.
    this.resumeAutoAdvance()
    this.render()
    void this.loadConversation().then(() => this.render())
  }

  /**
   * Put the transcript into the picker row the pane is sitting on, and go back
   * to the picker.
   *
   * Back to the picker rather than to the conversation, which is what every
   * other voice send does: the question is not answered yet. The row now reads
   * back what was said and its box has ticked itself, but the other options are
   * still tickable and the send row still has to be pressed - and a wearer
   * dropped into the conversation at this point would have no way back to any
   * of it.
   *
   * The item is not marked answered here for the same reason.
   */
  private fillChoiceField(text: string): void {
    // Down the same pipe as the keys, because it is the same pipe: text typed
    // at a pane is input like an arrow is, and this is where the paneless
    // session and the demo are already handled.
    void this.sendChoiceKey(text)
    // Said locally rather than waited for: the relay's re-read is what makes it
    // true, and until it lands the row would still read `Type something` - a
    // wearer who has just watched their words transcribed, seeing the row they
    // put them in unchanged.
    const st = this.state
    st.choiceOptions = st.choiceOptions.map((o, i) =>
      i === st.choiceIndex && hasCheckbox(o) ? `[${CHECK_MARK}] ${text}` : o,
    )
    st.mode = 'choice'
    this.render()
  }

  private async cancelVoice(): Promise<void> {
    this.voiceRun++
    if (this.recording) {
      this.recording = false
      this.micOpen = false
      await this.micOp(() => this.platform.stopMicCapture()).catch(() => {})
    }
    this.phrases = []
    this.audioChunks = []
    this.state.voicePhrases = []
    this.state.voiceText = ''
    this.state.mode = 'conversation'
    this.render()
  }

  // ── Transitions shared by several modes ──

  private enterOverlay(itemId?: string): void {
    this.overlayReturnMode = this.state.mode === 'conversation' ? 'conversation' : 'session_list'
    this.state.mode = 'overlay'
    this.state.overlayItemId = itemId ?? this.queue.topWaiting()?.id ?? null
    this.render()
  }

  private exitOverlay(): void {
    this.clearNoticeTimer()
    this.state.mode = this.overlayReturnMode
    this.state.overlayItemId = null
    this.render()
  }

  /**
   * Give the screen back on its own.
   *
   * A question is entitled to hold the panel until it is answered. A
   * notification is not: an agent finishing is a thing to have been told once,
   * and making the wearer raise a hand to clear every completion would turn
   * the feature into a chore. So it behaves like a notification anywhere else
   * — it appears, it is read, it leaves.
   */
  private scheduleNoticeDismiss(itemId: string): void {
    this.clearNoticeTimer()
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null
      // Only if it is still the thing on screen. A gesture or a newer item in
      // the meantime has already decided this item's fate.
      if (this.state.mode === 'overlay' && this.state.overlayItemId === itemId) {
        this.exitOverlay()
      }
    }, NOTICE_DISMISS_MS)
  }

  private clearNoticeTimer(): void {
    if (!this.noticeTimer) return
    clearTimeout(this.noticeTimer)
    this.noticeTimer = null
  }

  /**
   * Whether an item may take the screen.
   *
   * The server says how much attention the item is worth (`present`); this
   * says only what the server cannot see. Reading is interruptible — the
   * overlay returns to the exact place it left, and eight seconds later it
   * does so by itself. Choosing an option and dictating a prompt are not: the
   * panel IS the input there, and replacing it mid-gesture would lose what the
   * wearer was in the middle of saying.
   *
   * Deliberately the whole of this side's policy. Every past change to *which*
   * items interrupt cost an ehpk build and a store review, which is why the
   * wrong answer stayed shipped; the field is where those changes go now.
   */
  private canTakeOverFor(item: GlassesRelayItem): boolean {
    const present = item.present ?? (item.kind === 'waiting' ? 'takeover' : 'takeover-if-elsewhere')
    if (present === 'banner') return false
    // Mid-utterance / mid-pick: the wearer is using the panel, not reading it.
    // Only the read-only screens ever sleep, so a dark panel is past this.
    if (
      !this.state.screenOff &&
      this.state.mode !== 'session_list' &&
      this.state.mode !== 'conversation'
    ) {
      return false
    }
    // "This conversation is done" thrown over the conversation itself tells
    // the reader nothing they cannot see, and an agent working in bursts would
    // raise it again every turn. That is a lit-panel argument, and it stops at
    // the lit panel: dark, the reader sees nothing, so nothing is redundant —
    // this is the one screen state where the session's own notice is news.
    // A relight is not free: wake() restarts the idle clock, so each notice
    // costs a full screenOffSeconds of lit panel, not just the seconds the
    // overlay holds. That period is the wearer's own opt-in setting, which is
    // what keeps the cost self-limiting.
    if (
      present === 'takeover-if-elsewhere' &&
      !this.state.screenOff &&
      this.state.mode === 'conversation'
    ) {
      return item.sessionId !== this.currentSession()?.id
    }
    return true
  }

  /** Jump to a relay item's session: subscribe + open its conversation, and
   *  enter choice mode straight away when the item carries choices. */
  private async jumpToItem(item: GlassesRelayItem): Promise<void> {
    const idx = this.state.sessions.findIndex((s) => s.id === item.sessionId)
    if (idx >= 0) this.state.sessionIndex = idx
    // The item names its pane, or none. Left as it stood, the previous
    // workspace's pane id came along: pane ids repeat across workspaces, so
    // it matched a pane of this one and, with the fold reading a chosen pane
    // as "open", showed this workspace unfolded for no reason.
    this.state.selectedPaneId = item.blockId
    // Reached only by a tap on the item, so this is a choice like any other.
    this.ws.claimFocus(item.sessionId)
    this.ws.subscribe(item.sessionId)
    this.state.mode = 'conversation'
    this.state.overlayItemId = null
    this.state.conversation = []
    this.state.conversationOffset = 0
    this.state.conversationPage = 0
    this.state.noticeWindow = 0
    this.resumeAutoAdvance()
    if (item.choices?.length) {
      this.enterChoice(
        item.choices,
        { sessionId: item.sessionId, blockId: item.blockId, itemId: item.id },
        this.inlineFromItem(item),
        item.choiceDetails,
        item.choiceFreeText,
        item.choiceKeys,
        item.choiceFieldRows,
        item.choiceSend,
      )
      void this.loadConversation().then(() => this.render())
      return
    }
    this.render()
    await this.loadConversation()
    this.render()
  }

  /**
   * Whether an arriving waiting item is the continuation of the picker the
   * wearer is in, or has just left.
   *
   * Two cases, one rule - it has to be the same pane as the reply target:
   *
   * - still in the picker: the pane redrew with a different question under it,
   *   so every gesture from here was going to answer the wrong one
   * - just answered: the next question of a multi-step AskUserQuestion
   *
   * Not the item already being answered (a restatement of the same question is
   * not a new one), and never in the demo, where there is no pane to follow.
   */
  private shouldFollowChoice(item: GlassesRelayItem): boolean {
    if (this.demo) return false
    if (item.kind !== 'waiting' || !item.choices?.length) return false
    const t = this.choiceTarget
    if (!t || item.sessionId !== t.sessionId || item.id === t.itemId) return false
    // An unknown pane on either side is the single-pane case, where the
    // session already identifies the target.
    if (t.blockId && item.blockId && item.blockId !== t.blockId) return false
    if (this.state.mode === 'choice') return true
    return this.state.mode === 'conversation' && Date.now() < this.choiceFollowUntil
  }

  /**
   * Open the picker on a set of options.
   *
   * The cursor goes back to the top, except when the same question has simply
   * been re-read: a multi-select re-reads on every tick of a box, and a cursor
   * that jumped home each time made the second tick land somewhere the wearer
   * had not chosen. Same labels means same question - the boxes are what
   * changed, and where the wearer had got to is still where they are.
   */
  private enterChoice(
    options: string[],
    target: ReplyTarget,
    inline?: InlineChoices,
    details?: string[],
    freeText?: number[],
    keys?: string[],
    fieldRows?: number[],
    send?: string,
  ): void {
    const keepCursor =
      this.state.mode === 'choice' &&
      this.choiceTarget?.sessionId === target.sessionId &&
      this.choiceTarget?.blockId === target.blockId &&
      sameLabels(this.state.choiceOptions, options)
    this.choiceTarget = target
    this.choiceFollowUntil = 0
    this.state.choiceOptions = options
    // Cleared when absent rather than left alone: a locally scraped picker
    // carries none, and the previous question's descriptions under this one's
    // options would be answering something nobody asked.
    this.state.choiceDetails = details
    this.state.choiceFreeText = freeText
    this.state.choiceKeys = keys
    // Cleared when absent for the same reason as the descriptions: a row marked
    // a field on the last question is a row this one would type into rather
    // than answer.
    this.state.choiceFieldRows = fieldRows
    // Cleared when absent for the third time: a walk measured on the last
    // question's pane would land somewhere in this one's list and press it.
    this.state.choiceSend = send
    this.state.choiceMulti = looksMultiSelect(options)
    // Set here rather than left over from whatever ran last: two halves feed
    // this - a relay item that already carries the reading, and a terminal
    // scrape that does it locally - and a stale value from one would answer
    // the other's question.
    this.inlineChoices = inline
    this.state.choiceInline = inline
    if (!keepCursor) this.state.choiceIndex = 0
    this.state.choiceSessionName = this.sessionLabel(target.sessionId)
    this.state.mode = 'choice'
    this.render()
  }

  /** Dismiss an item ("later / on PC"). Optimistic local drop; the server's
   *  dismissed reflection is then a no-op. Restored when the REST call fails. */
  private async dismissItem(item: GlassesRelayItem): Promise<void> {
    this.queue.remove(item.id)
    this.syncRelay()
    if (this.state.mode === 'overlay') {
      const next = this.queue.topWaiting()
      if (next) {
        this.state.overlayItemId = next.id
        this.render()
      } else {
        this.exitOverlay()
      }
    } else {
      this.render()
    }
    try {
      if (!this.demo) await dismissRelayItem(item.id)
    } catch {
      this.queue.upsert(item)
      this.syncRelay()
      this.render()
    }
  }

  /** A relay item was answered (choice Enter / voice send). Auto items clear
   *  themselves when herdr reports the pane unblocked, so they are left alone
   *  here. Agent self-notes have no blocked epoch to clear them, so drop the
   *  item explicitly — optimistic local remove + server dismiss so a reconnect
   *  snapshot doesn't resurrect it — else it lingers on the glasses. */
  private answeredItem(itemId: string | undefined): void {
    if (!itemId) return
    const item = this.queue.get(itemId)
    if (!item || item.source !== 'agent') return
    this.queue.remove(itemId)
    this.syncRelay()
    if (!this.demo) void dismissRelayItem(itemId).catch(() => { /* reconnect snapshot re-syncs */ })
  }

  /**
   * The pane's own reading of a side-by-side row, as the relay item carries it.
   *
   * The server does this scrape too, and once an item carries choices the app
   * never reaches its own scrape for that pane - so this is the path that
   * actually runs for a notification, and the local one is for a session whose
   * buffer the app happens to be subscribed to.
   *
   * Undefined unless the item says both which way it is answered and where the
   * pane's cursor is. A missing `choiceSelected` is not a zero: it would put
   * the walk at a guessed starting point, which is exactly the blind cursor
   * that had cursor-driving removed. An older server sends neither field, and
   * then this is undefined and the numbered path answers as it always did.
   */
  private inlineFromItem(item: {
    choices?: string[]
    choiceInput?: string
    choiceSelected?: number
    choiceAxis?: 'row' | 'column'
  }): InlineChoices | undefined {
    if (item.choiceInput !== 'arrow') return undefined
    if (!item.choices?.length || typeof item.choiceSelected !== 'number') return undefined
    if (item.choiceSelected < 0 || item.choiceSelected >= item.choices.length) return undefined
    return { options: item.choices, selected: item.choiceSelected, axis: item.choiceAxis }
  }

  /** Terminal scrape — fallback when the active waiting item has no choices. */

  /**
   * Where the pane's own cursor sits on the row now open in the picker.
   * Undefined for every other kind of prompt, which is what keeps the
   * answering path below from firing on one.
   */
  private inlineChoices?: InlineChoices

  /**
   * Answer a row of side-by-side options: walk the pane's cursor to the row the
   * wearer picked, then confirm.
   *
   * The walk starts from a measured position rather than an assumed one, so a
   * redraw between the read and the tap cannot leave the two cursors pointing
   * at different things - the failure that had cursor-driving removed in
   * 0.0.52. Measured against a live OpenCode pane: the arrows move it, both
   * wrap, and Enter confirms.
   */
  private sendInlineChoice(index: number): void {
    const inline = this.inlineChoices
    if (!inline) return
    const move = moveTo(inline, index)
    // Down a list, along a row of buttons. Sending one for the other moves
    // nothing at all, which is a picker that looks like it worked.
    const arrow =
      inline.axis === 'column'
        ? move.key === 'forward'
          ? '\x1b[B'
          : '\x1b[A'
        : move.key === 'forward'
          ? '\x1b[C'
          : '\x1b[D'
    // One payload, not one request per key.
    //
    // Each send is a POST of its own and none of them waits, so the order they
    // reach the PTY in is the order they happen to finish in. Measured by the
    // work-1 session on a cold control session: the first input pays for
    // ensurePaneReachable and listPanes, about 100ms, while the one behind it
    // takes 1ms - so Enter overtook the arrow and confirmed whatever the cursor
    // was still on. A wearer who picked Reject was told the command ran.
    //
    // Awaiting each one would also fix the order, but a walk is a single act
    // and there is no reason to let it be interleaved at all. In one request
    // the guarantee is real rather than probable: it is the single stdin pipe
    // the pane already promises.
    void this.sendChoiceKey(arrow.repeat(move.count) + '\r')
    // The pane is where we just sent it; a re-read will confirm, but until then
    // this keeps a second tap from walking from a stale position.
    this.inlineChoices = { ...inline, selected: index }
  }

  // ── WS event wiring ──

  /** Restore on the first list that arrives: before that there is no session
   *  to match the saved id against. */
  private maybeRestoreOnce(): void {
    if (this.restoredResumePoint || this.state.sessions.length === 0) return
    this.restoredResumePoint = true
    if (this.state.mode !== 'session_list') return // already somewhere on purpose
    void this.restoreResumePoint()
  }

  private onWsReady(): void {
    // Re-subscribe the session being viewed after a reconnect (the relay
    // subscription itself is re-sent by the WS client).
    const s = this.currentSession()
    if (s && this.state.mode !== 'session_list') this.ws.subscribe(s.id)
  }

  private restoredResumePoint = false
  /** True while the resume point is being put back. `loadConversation` ends by
   *  resetting the offset, so a periodic refresh landing mid-restore would
   *  undo it and drop the reader at the newest message — the very thing the
   *  resume point exists to avoid. */
  private restoringResumePoint = false

  private onSessionsUpdated(sessions: Session[], focus?: ClientFocus): void {
    const st = this.state
    const prevId = st.sessions[st.sessionIndex]?.id
    const prevMachineOf = st.sessions[st.sessionIndex] ? machineOf(st.sessions[st.sessionIndex]) : undefined
    // Update the session data in place and hold the order the list is already
    // in. A refresh never re-sorts.
    //
    // Re-sorting here is what moved the cursor on its own. The order is by
    // indicator state, so one other session finishing was enough to shuffle
    // the row being aimed at somewhere else - measured on a live tailnet, a
    // single agent answering a question moved its own row from 11 to 2 and
    // shifted the nine between them, twice, inside ten seconds. A thumb
    // walking down the list cannot aim at a row that moves.
    //
    // Waiting-first is worth having when the list *opens*, which is what
    // `resortSessions` is for. It is not worth having while the list is being
    // read, and the two were the same code path until now.
    if (st.sessions.length) {
      const newMap = new Map(sessions.filter((s) => s.state !== 'lost').map((s) => [s.id, s]))
      st.sessions = st.sessions
        .map((s) => newMap.get(s.id) || s)
        .filter((s) => newMap.has(s.id))
      // Add any new sessions at the end
      for (const s of sessions) {
        if (s.state !== 'lost' && !st.sessions.some((e) => e.id === s.id)) {
          st.sessions.push(s)
        }
      }
    } else {
      st.sessions = this.sortSessions(sessions)
      // With peers the list opens on the machines. Decided on
      // the first list only: a later refresh must not throw the reader back up.
      if (st.mode === 'session_list' && hasMachineScreen(st)) {
        st.machinePick = true
        st.machineCursor = 0
      }
    }
    // A fold is remembered against a workspace id, and herdr hands the same id
    // out again: ids are not stored with a counter, so a restarted server
    // numbers from the workspaces it restored and a closed w7 is the next w7.
    // Measured on herdr 0.9.0 - three creates in one process gave w7/w8/w9,
    // and the first create after a restart gave w7 back. The app outlives that
    // restart (it is what the glasses are running), so without this the wearer
    // meets a workspace they have never opened already unfolded.
    if (st.expandedWorkspaces?.length) {
      const live = new Set(st.sessions.map((s) => s.id))
      st.expandedWorkspaces = st.expandedWorkspaces.filter((id) => live.has(id))
    }
    // Re-find the previously selected session
    if (prevId) {
      const newIdx = st.sessions.findIndex((s) => s.id === prevId)
      // A session that went away leaves the cursor on its
      // machine when the machine still has one, rather than on whatever
      // sits at that index now.
      const prevMachine = prevMachineOf
      const sameMachine = prevMachine === undefined ? -1 : st.sessions.findIndex((s) => machineOf(s) === prevMachine)
      st.sessionIndex = newIdx >= 0 ? newIdx : sameMachine >= 0 ? sameMachine : Math.min(st.sessionIndex, Math.max(0, st.sessions.length - 1))
    } else if (st.sessionIndex >= st.sessions.length) {
      st.sessionIndex = Math.max(0, st.sessions.length - 1)
    }
    this.maybeRestoreOnce()
    if (this.followFocus(focus)) return // already re-rendered
    this.render()
    this.maybeRefreshConversation()
  }

  /** Follow the session the user opened on the phone/tablet in their hand.
   *  Returns true when it took over the render.
   *
   *  Deliberately narrow: it never changes mode, so a glance at the session
   *  list is not yanked into a conversation. It also yields to every mode that
   *  is mid-decision or mid-send — a reply must land where the header says it
   *  will, and the phone moving on cannot be allowed to redirect it. */
  private followFocus(focus: ClientFocus | undefined): boolean {
    if (!focus) return false // every client hidden → hold the current view
    // The reader is working the ring; do not fight them for it. The same rule
    // the auto-advance clock keeps, and for the same reason - a wearer swiping
    // down the list had the cursor pulled back to whatever a browser tab
    // elsewhere happened to be showing, every five seconds, for as long as
    // both were open. Following a phone is worth having when nobody is
    // holding the ring, and only then.
    if (Date.now() - this.lastGestureAt < AUTO_ADVANCE_IDLE_MS) return false
    const st = this.state
    if (st.mode !== 'session_list' && st.mode !== 'conversation') return false
    if (focus.sessionId === st.sessions[st.sessionIndex]?.id) return false
    const idx = st.sessions.findIndex((s) => s.id === focus.sessionId)
    if (idx < 0) return false
    // The list shows the machine of the session the cursor is
    // on, so a cursor moved onto another machine's session swaps the whole
    // list under a reader who did nothing. A phone opening a session on
    // another machine is not a reason to leave the one they chose; in the
    // conversation the switch is on screen and stays as it was.
    if (st.mode === 'session_list' && hasMachineScreen(st)) {
      const current = st.sessions[st.sessionIndex]
      if (current && machineOf(st.sessions[idx]) !== machineOf(current)) return false
    }

    st.sessionIndex = idx
    // A focus names a workspace, never a pane. The pane chosen in the
    // previous workspace is not one of this one's (see `jumpToItem`).
    st.selectedPaneId = undefined
    if (st.mode === 'session_list') {
      // Move the cursor only; entering a session stays a deliberate tap.
      this.render()
      return true
    }
    this.ws.subscribe(focus.sessionId)
    st.conversation = []
    st.conversationOffset = 0
    st.conversationPage = 0
    st.noticeWindow = 0
    this.resumeAutoAdvance()
    this.render()
    void this.loadConversation().then(() => this.render())
    return true
  }

  private onRelaySnapshot(items: GlassesRelayItem[]): void {
    this.queue.applySnapshot(items)
    this.syncRelay()
    // (Re)connected with a decision already pending: present it, under the same
    // rule a fresh one arrives by. A reconnect is not a reason to show the
    // wearer less than they would have been shown a moment earlier.
    const top = this.queue.topWaiting()
    // A snapshot arrives on every reconnect, so an item already on show is not
    // news - and re-presenting it relights a panel the wearer let sleep, once
    // per reconnect for as long as the link is unhappy.
    const alreadyShown = this.state.mode === 'overlay' && this.state.overlayItemId === top?.id
    if (top && !alreadyShown && this.canTakeOverFor(top)) {
      this.wake(false)
      this.enterOverlay(top.id)
      return
    }
    this.render()
  }

  private onRelayUpsert(item: GlassesRelayItem): void {
    const isNew = this.queue.upsert(item)
    this.syncRelay()
    // The next question of the one being answered. It takes the screen without
    // being asked, because the wearer is mid-answer and the alternative is a
    // notice they have to find their way back to.
    if (this.shouldFollowChoice(item)) {
      this.wake(false)
      this.enterChoice(
        item.choices as string[],
        { sessionId: item.sessionId, blockId: item.blockId, itemId: item.id },
        this.inlineFromItem(item),
        item.choiceDetails,
        item.choiceFreeText,
        item.choiceKeys,
        item.choiceFieldRows,
        item.choiceSend,
      )
      return
    }
    // A notification is only a notification if it is seen, so it takes the
    // screen — and, being one, hands it back without being asked. A question
    // stays until it is answered or put off.
    if (isNew && this.canTakeOverFor(item)) {
      // The active event is what relights a dark panel: the wearer asked to be
      // interrupted by these, and a notification drawn onto a screen that
      // stays black was never delivered.
      this.wake(false)
      this.enterOverlay(item.id)
      if (item.kind === 'info') this.scheduleNoticeDismiss(item.id)
      return
    }
    this.render()
  }

  /** Item removed server-side (blocked resolved / TTL) → clear the overlay. */
  private onRelayRemove(id: string): void {
    if (!this.queue.remove(id)) return
    this.syncRelay()
    if (this.state.mode === 'overlay') {
      const cur = this.state.overlayItemId ? this.queue.get(this.state.overlayItemId) : undefined
      if (!cur) {
        const next = this.queue.topWaiting()
        if (next) {
          this.state.overlayItemId = next.id
        } else {
          // Queue drained — the overlay clears automatically.
          this.exitOverlay()
          return
        }
      }
    }
    this.render()
  }

  // ── Sessions / conversation data ──

  private currentSession(): Session | undefined {
    return this.state.sessions[this.state.sessionIndex]
  }

  private sessionLabel(sessionId: string): string {
    const s = this.state.sessions.find((x) => x.id === sessionId)
    return s ? s.customTitle || s.name || s.id.slice(0, 8) : sessionId
  }

  /**
   * Put the list back into waiting-first order, keeping the cursor on its
   * session wherever that lands.
   *
   * Called when the session list is opened, and never while it is on screen -
   * a list that rearranges under a moving thumb cannot be navigated. Between
   * openings the order is held and only the session data behind it refreshes.
   */
  private resortSessions(): void {
    const st = this.state
    const currentId = st.sessions[st.sessionIndex]?.id
    st.sessions = this.sortSessions(st.sessions)
    if (!currentId) return
    const idx = st.sessions.findIndex((s) => s.id === currentId)
    if (idx >= 0) st.sessionIndex = idx
  }

  /** Waiting-first ordering: sessions with a relay waiting item lead, then the
   *  indicator order (waiting_input → processing → completed → idle). */
  private sortSessions(sessions: Session[]): Session[] {
    const order: Record<string, number> = { waiting_input: 0, processing: 1, completed: 2, idle: 3 }
    const relayIds = new Set(this.queue.waitingItems().map((i) => i.sessionId))
    return [...sessions]
      .filter((s) => s.state !== 'lost')
      .sort((a, b) => {
        const ra = relayIds.has(a.id) ? -1 : (order[a.indicatorState || 'idle'] ?? 9)
        const rb = relayIds.has(b.id) ? -1 : (order[b.indicatorState || 'idle'] ?? 9)
        return ra - rb
      })
  }

  private syncRelay(): void {
    this.state.relayWaiting = this.queue.waitingItems()
    this.state.relayInfo = this.queue.infoItems()
  }

  private currentMsgTotalPages(): number {
    // The same line budget the body will draw with. Counted against the
    // panel's full height while a notice was up, the footer promised fewer
    // pages than paging actually needed and the tail of a message was
    // unreachable.
    return getTotalPagesAt(
      this.state.conversation,
      this.state.conversationOffset,
      conversationPageBudget(this.state),
    )
  }

  /** The pane the cursor is on, when the list row was a pane. */
  private currentPane(): Pane | undefined {
    const id = this.state.selectedPaneId
    if (!id) return undefined
    return (this.currentSession()?.blocks ?? []).find((p) => p.blockId === id)
  }

  /**
   * Which conversation the open view is reading, and by whose reader.
   *
   * A pane of a multi-pane workspace is its own agent conversation, with its
   * own session id — reading the workspace's showed one of them and silently
   * omitted the rest. The workspace level is the fallback, and there a thread
   * agent (kimi/codex/grok) carries `agentSessionId` where Claude carries
   * `ccSessionId`: taking only the latter left those workspaces reading an
   * empty Claude transcript, which is what `(no messages)` was.
   */
  private conversationTarget(): { id: string; agent?: string } | undefined {
    const pane = this.currentPane()
    if (pane?.agentSessionId) return { id: pane.agentSessionId, agent: pane.agent }
    const session = this.currentSession()
    const id = session?.ccSessionId ?? session?.agentSessionId
    return id ? { id, agent: session?.agent } : undefined
  }

  /**
   * Reload the open conversation.
   *
   * Deliberately leaves `noticeWindow` alone: this runs on every refresh of a
   * conversation already being read, and resetting it here snapped the recap
   * back to its first line each time the agent said anything. Opening a
   * different conversation resets it — those call sites do it themselves.
   */
  private async loadConversation(): Promise<void> {
    // Deliberately does not touch the pin - this also runs on the periodic
    // refresh. Callers that discard the position call resumeAutoAdvance().
    const target = this.conversationTarget()
    if (!target) {
      this.state.conversation = []
      this.state.conversationLastLoaded = 0
      this.state.conversationHasMore = false
      return
    }
    const raw = this.demo
      ? [...demoConversation(), ...this.demoExtra]
      : await getConversation(target.id, INITIAL_LOAD_COUNT, target.agent)
    this.state.conversation = filterConversation(raw)
    this.state.conversationLastLoaded = INITIAL_LOAD_COUNT
    // If backend returned exactly the requested count, more may be available.
    this.state.conversationHasMore = raw.length >= INITIAL_LOAD_COUNT
    this.state.conversationOffset = 0
    this.state.conversationPage = 0
  }

  /** Load more older messages by requesting a larger `last` count. Returns true if new messages were added. */
  private async loadMoreConversation(): Promise<boolean> {
    // The same target the open view was loaded from: reading the workspace's
    // Claude transcript here swapped the conversation out from under a reader
    // who was paging back through a pane's.
    const target = this.conversationTarget()
    if (!target) return false
    if (!this.state.conversationHasMore || this.state.conversationLoading) return false

    this.state.conversationLoading = true
    try {
      const newLast = this.state.conversationLastLoaded + LOAD_MORE_INCREMENT
      // The demo's transcript is all of it; there is no older page.
      if (this.demo) {
        this.state.conversationLoading = false
        this.state.conversationHasMore = false
        return false
      }
      const raw = await getConversation(target.id, newLast, target.agent)
      const filtered = filterConversation(raw)
      // If no new messages were added, we've reached the beginning.
      if (filtered.length <= this.state.conversation.length) {
        this.state.conversationHasMore = false
        this.state.conversationLastLoaded = newLast
        return false
      }
      this.state.conversation = filtered
      this.state.conversationLastLoaded = newLast
      this.state.conversationHasMore = raw.length >= newLast
      return true
    } finally {
      this.state.conversationLoading = false
    }
  }

  /** Auto-refresh the conversation when terminal output arrives (throttled). */
  private maybeRefreshConversation(): void {
    if (this.state.mode !== 'conversation') return
    if (this.restoringResumePoint) return
    // Never refresh out from under someone who has scrolled back:
    // loadConversation resets offset and page, so a reader was being yanked
    // to the newest message every few seconds. Paging back to the latest
    // resumes live updates.
    if (this.state.conversationOffset > 0 || this.state.conversationPage > 0) return
    // The pin holds at offset 0 too (any down-swipe catch-up ends there), and
    // a reload resets the page - swapping the text under a reader the clock
    // is not allowed to move.
    if (this.readerPinned) return
    const now = Date.now()
    if (now - this.lastConvRefresh < CONV_REFRESH_INTERVAL) return
    this.lastConvRefresh = now
    void this.loadConversation().then(() => this.render())
  }

  /**
   * Draw the current state — unless nobody would see it.
   *
   * The host drops render calls made from the background before they reach
   * the display, so every one of them is BLE traffic spent on nothing. State
   * still updates underneath; `onForegroundEnter` draws whatever it has become
   * in one frame, which is the only frame that was ever going to be seen.
   */
  private render(): void {
    // `stopped` first: after a host exit the panel is not ours, and this is the
    // one place every draw passes through — including the ones asked for by
    // work that was already in flight when the exit arrived.
    if (this.stopped || !this.foreground) return
    this.platform.render(this.state)
  }
}

function isSessionWaiting(s: Session): boolean {
  return s.indicatorState === 'waiting_input' || (!!s.waitingToolName && s.waitingToolName !== 'UserInput')
}
