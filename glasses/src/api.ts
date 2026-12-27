import type {
  SessionsResponse,
  DashboardResponse,
  ConversationResponse,
  ConversationMessage,
  RecordedGlassesLine,
  RecordingDaySummary,
} from './types.ts'
import type { SttProvider } from '../../shared/types.ts'
import { threadAgentOf } from './types.ts'
import { fromOldServer, isOldServer, withOldKeys } from './old-server.ts'

let baseUrl = ''

export function setBaseUrl(url: string): void {
  baseUrl = url.replace(/\/+$/, '')
}

export function getBaseUrl(): string {
  return baseUrl
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`)
  if (!res.ok) throw new Error(`API ${res.status}`)
  return res.json() as Promise<T>
}

export async function getSessions(): Promise<SessionsResponse> {
  return fromOldServer(await fetchJson<SessionsResponse>('/api/sessions'))
}

/** The dashboard widget's lines, as the Even app would fetch them through the relay. */
export function getWidget(lang: string): Promise<Record<string, string>> {
  return fetchJson(`/api/glasses/widget?lang=${encodeURIComponent(lang)}`)
}

/** The Even AI custom agent's token, for the setup guide to show. */
export function getEvenAgentConfig(): Promise<{ token: string; mainEnabled?: boolean }> {
  return fetchJson('/api/even-agent/config')
}

export function getDashboard(): Promise<DashboardResponse> {
  return fetchJson('/api/dashboard')
}

/** Days with screen-mirror recordings, for the replay player. */
export function getRecordingDays(): Promise<{ enabled: boolean; days: RecordingDaySummary[] }> {
  return fetchJson('/api/glasses/recording')
}

/** All recorded lines of one day, in recorded order. */
export function getRecordingDay(day: string): Promise<{ day: string; lines: RecordedGlassesLine[] }> {
  return fetchJson(`/api/glasses/recording/${encodeURIComponent(day)}`)
}

/** Conversation history for one agent session.
 *
 *  `agent` names the reader on the server side: a thread agent (kimi/codex/grok)
 *  keeps its transcript in its own store and is only reachable via `?agent=`.
 *  Omitted — or Claude — the server reads Claude's jsonl, which is the right
 *  default and the wrong answer for everyone else. */
export async function getConversation(
  sessionId: string,
  last = 10,
  agent?: string
): Promise<ConversationMessage[]> {
  const thread = threadAgentOf(agent)
  const agentParam = thread ? `&agent=${encodeURIComponent(thread)}` : ''
  try {
    const id = encodeURIComponent(sessionId)
    const path = (await isOldServer(baseUrl))
      ? `/api/sessions/history/${id}/conversation`
      : `/api/conversations/${id}`
    const data = await fetchJson<ConversationResponse>(`${path}?last=${last}${agentParam}`)
    return data.messages
  } catch {
    return []
  }
}

/**
 * A transcription the server refused or could not make. `screen` is the
 * server's own account of why, for the lens in place of its stock failure
 * text, so a new reason needs no app release.
 */
export class SttFailure extends Error {
  readonly status: number
  readonly screen?: string
  constructor(status: number, screen?: string) {
    super(`STT ${status}`)
    this.status = status
    this.screen = screen
  }
}

/** Send raw 16-bit mono PCM to the server for Groq transcription. Returns the recognized text.
 *  `sessionId` names the workspace being spoken to, so the server can lead the
 *  vocabulary bias with that session's own words. */
export async function transcribe(
  pcm: Uint8Array,
  sampleRate = 16000,
  sessionId?: string
): Promise<string> {
  // Copy into a tightly-sized ArrayBuffer so the fetch body types cleanly.
  const body = new Uint8Array(pcm.length)
  body.set(pcm)
  const session = sessionId ? `&session=${encodeURIComponent(sessionId)}` : ''
  const res = await fetch(`${baseUrl}/api/glasses/stt?sampleRate=${sampleRate}${session}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: body.buffer,
  })
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({}))) as { screen?: unknown }
    throw new SttFailure(res.status, typeof detail.screen === 'string' ? detail.screen : undefined)
  }
  const data = (await res.json()) as { text?: string }
  return (data.text || '').trim()
}

/** Send a free-text prompt to a session (bracketed paste + Enter server-side = submit).
 *  `blockId` targets a specific pane (glasses relay reply routing): in a
 *  multi-pane workspace the blocked pane is not necessarily the active one. */
export async function sendPrompt(sessionId: string, text: string, blockId?: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(blockId ? withOldKeys({ text, blockId }) : { text }),
  })
  if (!res.ok) throw new Error(`prompt ${res.status}`)
}

/** Send raw input bytes (arrow keys / Enter) to a specific pane. Unlike the WS
 *  `input` frame this needs no subscription — used for relay-item choice keys
 *  where the item carries the exact blocked blockId. */
export async function sendPaneInput(sessionId: string, blockId: string, data: string): Promise<void> {
  const session = `${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}`
  const url = (await isOldServer(baseUrl))
    ? `${session}/panes/input`
    : `${session}/blocks/${encodeURIComponent(blockId)}/input`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(withOldKeys({ blockId, data })),
  })
  if (!res.ok) throw new Error(`pane input ${res.status}`)
}

/** Ship a diagnostic line to the hub's browser log (`/api/logs`, no auth).
 *
 *  The glasses run inside a WebView whose console nobody can reach, so an
 *  uncaught exception kills the app with no trace at all. This is the only way
 *  to see why. Best effort: never throws, never blocks the caller. */
/**
 * Posts are chained so the log arrives in the order it was written.
 *
 * They used to go out concurrently, and the file showed it: `page container
 * created` printed before the `main:` line of the same run, startup milestones
 * out of sequence. A log whose order cannot be trusted cannot answer "what
 * happened just before it died", which is the only question being asked of it.
 *
 * One in-flight request at a time. The queue is a promise chain rather than an
 * array because nothing here needs to inspect or drop entries — and a failure
 * must not break the chain, hence the swallow inside the link.
 */
let logChain: Promise<void> = Promise.resolve()

export function reportLog(level: string, message: string, stack?: string): Promise<void> {
  if (!baseUrl) return Promise.resolve()
  logChain = logChain.then(async () => {
    try {
      await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          level,
          message: `[glasses] ${message}`,
          timestamp: new Date().toISOString(),
          stack,
        }),
      })
    } catch { /* the log channel must never be the thing that breaks the app */ }
  })
  return logChain
}

/** Dismiss a relay item ("later / on PC"). The server marks it dismissed and
 *  reflects the change as a `glasses-relay` upsert. */
export async function dismissRelayItem(id: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/glasses/relay/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
  })
  if (!res.ok) throw new Error(`dismiss ${res.status}`)
}

/**
 * What the settings screen may see. The Groq key is write-only, so it is not here.
 *
 * Nor is the prompt that would be sent: this screen has no session, so it never
 * had one to show. Ask `getSttPreview()` for that.
 */
export interface GlassesSettingsView {
  hasApiKey: boolean
  apiKeySource: 'setting' | 'env' | 'none'
  sttLang: string
  sttLangSource: 'setting' | 'default'
  /** Whether a vocabulary prompt is sent at all. */
  sttBias: boolean
  /** `env` is `HRDLE_STT_PROMPT=off`, which this screen cannot switch back on. */
  sttBiasSource: 'setting' | 'env' | 'default'
  sttModel: string
  sttModelSource: 'setting' | 'default'
  /** Every model the server will accept, so this app need not hardcode them. */
  sttModels: string[]
  /** Whether the custom endpoint has a key stored. Write-only, like the Groq
   *  one: whether, never what. */
  hasEndpointKey?: boolean
  /** Seconds before this app blanks its panel; `0` = never. */
  screenOffSeconds: number
  screenOffSecondsSource: 'setting' | 'default'
  /** Seconds without a gesture before this app closes; `0` = never. Absent
   *  from a server that cannot store it. */
  exitIdleSeconds?: number
  /** Whether this app sends the phone's position. Absent from a server that
   *  cannot take one, which the screen reads as "not offered". */
  shareLocation?: boolean
  /** When the last position arrived, never where it was. */
  lastLocation?: { receivedAt: number; accuracy?: number } | null
  /** Where transcription goes, and where that was decided. */
  sttEndpoint: {
    url: string | null
    model: string | null
    /** The first transcriber in the order. */
    provider: SttProvider
    /** Every transcriber in the order tried. Absent from a server older than the order. */
    order?: SttProvider[]
    /** What can be chosen. Absent from a server older than the local engine. */
    providers?: SttProvider[]
    providerSource: 'setting' | 'default'
    /** Whether an utterance goes on down the order when the first fails. */
    fallback: boolean
    source: 'setting' | 'env' | 'none'
    /** Short name of the target that would be hit right now. */
    destination: string
    /** Who hears an utterance, in order, by label. Absent from a server older than the order. */
    route?: string[]
    /** Haas is where speech goes, with the fallback off, and its files have gone: nothing is sent. */
    localGone?: boolean
  }
}

/**
 * What a transcription would carry, for a session and a language.
 *
 * The same object the transcription itself resolves, so this is the answer to
 * "what is being sent right now" rather than a second guess at it.
 */
export interface SttRequestPreview {
  model: string
  modelSource: 'setting' | 'default'
  /** `null` sends no language and lets Whisper detect it. */
  language: string | null
  languageSource: 'request' | 'setting' | 'default'
  /** `null` sends no vocabulary prompt at all. */
  prompt: string | null
  promptSource: 'composed' | 'env' | 'off'
  promptComposition: {
    prompt: string
    groups: Array<{
      name: 'session' | 'glossary'
      budget: number
      taken: string[]
      skipped: Array<{ term: string; reason: 'budget' | 'duplicate' }>
    }>
    usedChars: number
    maxChars: number
  } | null
  sessionId: string | null
}

export function getGlassesSettings(): Promise<GlassesSettingsView> {
  return fetchJson('/api/glasses/settings')
}

/** What would be sent with an utterance from `session`, right now. */
export function getSttPreview(session?: string, lang?: string): Promise<SttRequestPreview> {
  const query = new URLSearchParams()
  if (session) query.set('session', session)
  if (lang) query.set('lang', lang)
  const suffix = query.toString()
  return fetchJson(`/api/glasses/stt-preview${suffix ? `?${suffix}` : ''}`)
}

/** Patch the settings. `null` clears a field; omitting it leaves that one alone. */
export async function putGlassesSettings(patch: {
  groqApiKey?: string | null
  sttLang?: string | null
  sttBias?: 'on' | 'off' | null
  sttModel?: string | null
  sttEndpointKey?: string | null
  screenOffSeconds?: number | null
  exitIdleSeconds?: number | null
  sttEndpointUrl?: string | null
  sttEndpointModel?: string | null
  /** Only for a server older than the order, which reads it as the first. */
  sttProvider?: SttProvider | null
  sttOrder?: SttProvider[]
  sttFallback?: 'on' | 'off' | null
  shareLocation?: boolean | null
}): Promise<GlassesSettingsView> {
  const res = await fetch(`${baseUrl}/api/glasses/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(detail.error || `settings ${res.status}`)
  }
  return res.json() as Promise<GlassesSettingsView>
}

/** Hand the server the phone's latest position. The answer carries nothing
 *  back but whether it was taken. */
export async function putLocation(fix: {
  latitude: number
  longitude: number
  accuracy?: number
  capturedAt?: number
}): Promise<void> {
  const res = await fetch(`${baseUrl}/api/location`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fix),
  })
  if (!res.ok) throw new Error(`location ${res.status}`)
}
