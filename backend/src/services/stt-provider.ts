/**
 * Where a transcription is sent. **This module is the only answer.**
 *
 * The sender (`routes/glasses.ts`) and the usage tally
 * (`services/stt-usage.ts`) must never resolve the destination
 * separately: the failure mode is a dashboard that keeps naming Groq and its
 * prices while speech actually goes to a server in the next room. Both read
 * `sttTargets()`, so they cannot disagree.
 *
 * The request is the OpenAI transcription shape, so any endpoint speaking it
 * can stand in for Groq - a local Whisper, whisper.cpp's server, a commercial
 * OpenAI-compatible service. Pointed at a machine of one's own, audio never
 * leaves the tailnet.
 *
 * The third target is this machine's own engine (`local-stt/`), where it has
 * been installed. It is a child process rather than a URL, so the route hands
 * it the audio directly.
 *
 * Which transcribers speech goes to, and in what order, is `sttOrder` in the
 * glasses settings (`sttOrderOf`). Unset, it derives from what exists - the
 * custom endpoint first when one is configured, Groq otherwise, then the
 * local engine and the other external one - so an install nobody has
 * arranged sends to what it has configured.
 *
 * A transcriber that is not set up - Groq with no key, a custom server with no
 * URL, the local engine not installed - is passed over wherever it stands, so
 * the first one left is always the one the settings screen numbers first. The
 * fallback switch (`sttFallback`, default on) decides whether an utterance
 * goes on past it; one that does not know the language is passed over only
 * then, since with the switch off nothing else was agreed to. Groq's free tier
 * allows 100 requests a day on `whisper-large-v3`, which a heavy day spends by
 * the afternoon.
 *
 * The one exception is the local engine as the one used, with the fallback
 * off, once it has been installed: that is speech meant to stay on this
 * machine, so an engine whose files have gone stays the destination and the
 * utterance fails rather than leaves. "The one used" counts only what is set
 * up ahead of it, since that is what Settings numbers. Removing it from
 * Settings is the person choosing otherwise (`LocalSttInstall.kept`). One
 * never installed is passed over.
 *
 * Each transcriber that failed is passed over for a minute (`shouldSkipTarget`),
 * wherever it stands in the order.
 */

import type { SttProvider } from '../../../shared/types';

import { loadGlassesSettings, resolveGroqApiKey, sttOrderOf } from './glasses-settings';
import { localStt } from './local-stt';
import { type SttRequest, resolveSttRequest } from './stt-request';

export interface SttTarget {
  kind: SttProvider;
  /** Where the request is posted. For the local engine it only identifies the target. */
  url: string;
  model: string;
  /** Whether the target requires an API key. A keyless target must not turn
   *  a missing key into a 503. */
  needsKey: boolean;
  /**
   * Which stored key authenticates this target.
   *
   * A key belongs to one destination. Sending one key to whatever URL is
   * configured hands the Groq key to a host somebody typed - and to a plain
   * `http://` one, in cleartext - with no way to decline.
   */
  keySource: 'groq' | 'endpoint';
  /** Whether requests here spend billed quota. Cost accounting keys on this. */
  billed: boolean;
  /** Short name for logs and the dashboard's narrow column. */
  label: string;
  /** Language codes it recognizes; absent means any. */
  languages?: string[];
}

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_MODEL = 'whisper-large-v3-turbo';

const GROQ: SttTarget = {
  kind: 'groq',
  url: GROQ_URL,
  model: GROQ_MODEL,
  needsKey: true,
  keySource: 'groq',
  billed: true,
  label: 'Groq',
};

/** The built-in billed target, at a given model. Exported for the usage
 *  summary's test-facing default. */
export function groqTarget(model: string = GROQ_MODEL): SttTarget {
  return { ...GROQ, model };
}

/** Display name for a target. An IP stays as it is; a hostname keeps only its
 *  first label - a Tailscale FQDN does not fit the dashboard column. */
function hostOf(url: string): string {
  try {
    const { hostname } = new URL(url);
    return /^[\d.]+$/.test(hostname) ? hostname : hostname.split('.')[0];
  } catch {
    return url;
  }
}

/**
 * The configured custom endpoint, if any, with where the answer came from.
 *
 * `source` feeds the settings screen's status line: without it, a screen has
 * no way to say whether "Groq" means "chosen" or "nothing else configured".
 */
export interface SttEndpointResolution {
  url?: string;
  model?: string;
  source: 'setting' | 'none';
}

export async function resolveSttEndpoint(): Promise<SttEndpointResolution> {
  const stored = await loadGlassesSettings();
  if (stored.sttEndpointUrl) {
    return { url: stored.sttEndpointUrl, model: stored.sttEndpointModel, source: 'setting' };
  }
  return { source: 'none' };
}

/**
 * Primary and fallback, decided once. **Every runtime path goes through
 * here** - delivery via `resolveSttDelivery`, the dashboard via
 * `getUsageSummary` - which is what makes "where does speech go" a question
 * with one answer.
 */
export async function sttTargets(defaultModel: string = GROQ_MODEL): Promise<{
  primary: SttTarget;
  /** What stands in when the primary fails, in order. Empty when the fallback is off. */
  fallbacks: SttTarget[];
  source: SttEndpointResolution['source'];
  provider: SttProvider;
  /** Every transcriber in the order an utterance tries them, set up or not. */
  order: SttProvider[];
  /** What can be chosen here. The local engine is in it once installed. */
  providers: SttProvider[];
  providerSource: 'setting' | 'default';
  /** The stored intent, apart from whether a fallback target exists to use. */
  fallbackOn: boolean;
  /** The local engine is the destination although its files have gone. */
  localGone: boolean;
}> {
  const endpoint = await resolveSttEndpoint();
  const stored = await loadGlassesSettings();
  const order = sttOrderOf(stored);
  const fallbackOn = stored.sttFallback !== 'off';

  const custom: SttTarget | null = endpoint.url
    ? {
        kind: 'custom',
        url: endpoint.url,
        // The model rides with its URL: a custom server names its own models,
        // and pairing Groq's names with someone else's URL 400s every
        // utterance.
        model: endpoint.model || defaultModel,
        // Not *required*: a local Whisper runs keyless, and a missing key must
        // not 503. A commercial compatible endpoint that does want one is
        // given `sttEndpointKey`, never Groq's.
        needsKey: false,
        keySource: 'endpoint',
        billed: false,
        label: hostOf(endpoint.url),
      }
    : null;
  const groq: SttTarget = { ...GROQ, model: defaultModel };
  const hasGroqKey = (await resolveGroqApiKey()).source !== 'none';
  const installed = await localStt.install.installed();
  const external: Record<Exclude<SttProvider, 'local'>, SttTarget | null> = {
    groq: hasGroqKey ? groq : null,
    custom,
  };
  const usedFirst = order.find((kind) => kind === 'local' || external[kind]);
  const gone = !installed && usedFirst === 'local' && !fallbackOn ? await localStt.install.kept() : null;
  const engine = installed ?? gone;
  const local: SttTarget | null = engine
    ? {
        kind: 'local',
        url: 'local:',
        model: engine.name,
        needsKey: false,
        keySource: 'endpoint',
        billed: false,
        label: engine.label,
        languages: installed?.languages,
      }
    : null;

  const byKind: Record<SttProvider, SttTarget | null> = { ...external, local };
  const setUp = order
    .map((kind) => byKind[kind])
    .filter((target): target is SttTarget => target !== null);
  // With nothing set up, Groq is still where speech is meant to go, and the
  // missing key is what the utterance reports.
  const [primary, ...rest] = setUp.length > 0 ? setUp : [groq];

  return {
    primary,
    fallbacks: fallbackOn ? rest : [],
    source: endpoint.source,
    provider: primary.kind,
    order,
    providers: ['groq', 'custom', ...(installed ? (['local'] as const) : [])],
    // `setting` only when the stored order is what put this one first.
    // Placing `custom` first before typing a URL resolves to the next one set
    // up, and reporting that as chosen tells the screen "Groq, by you" about
    // a decision nobody made.
    providerSource: stored.sttOrder && order[0] === primary.kind ? 'setting' : 'default',
    fallbackOn,
    localGone: !!gone,
  };
}

/**
 * How long a transcriber known to be down is passed over before it is tried
 * again.
 *
 * A machine that is up but refusing connections answers instantly; a machine
 * that is asleep or unplugged answers never, and every request would wait out
 * the full connect timeout before going on. One minute balances "come back
 * soon after the machine wakes" against "do not spend every utterance waiting
 * on a machine that is off".
 *
 * Kept per URL, so a window is about the transcriber that earned it: the
 * second in the order can be a server that is off as well as the first, and a
 * newly arranged order does not inherit another transcriber's penalty.
 */
const TARGET_RETRY_MS = 60_000;

const downSince = new Map<string, number>();
let lastFallbackAt: string | undefined;

/**
 * Answered by comparing clocks rather than by expiring state on read:
 * `/stt-preview` calls into this too, and a read-only query must never change
 * what the next transcription does.
 */
function withinRetryWindow(url: string): boolean {
  const since = downSince.get(url);
  return since !== undefined && Date.now() - since < TARGET_RETRY_MS;
}

/** A transcriber did not answer. An open window is not extended - the first
 *  failure's clock is the honest one. */
export function noteTargetDown(url: string): void {
  if (!withinRetryWindow(url)) downSince.set(url, Date.now());
}

/** A transcriber answered. The watch on it is over. */
export function noteTargetUp(url: string): void {
  downSince.delete(url);
}

/** A transcription went through one that is not first in the order. */
export function noteFallbackUsed(): void {
  lastFallbackAt = new Date().toISOString();
}

/** Whether to pass a transcriber over rather than wait on it again. */
export function shouldSkipTarget(url: string): boolean {
  return withinRetryWindow(url);
}

/** Dashboard state: whether the primary is being passed over, and when
 *  another transcriber last carried a transcription. */
export function sttHealth(primaryUrl?: string): { primaryDown: boolean; lastFallbackAt?: string } {
  const down =
    primaryUrl === undefined ? [...downSince.keys()].some(withinRetryWindow) : withinRetryWindow(primaryUrl);
  return { primaryDown: down, lastFallbackAt };
}

/** Test hook: clear the in-process health state. */
export function resetSttHealth(): void {
  downSince.clear();
  lastFallbackAt = undefined;
}

/** The targets one transcription will try, in order. The first is the one
 *  being sent to right now. */
export interface SttAttempt {
  target: SttTarget;
  isPrimary: boolean;
}

/**
 * What `/stt-preview` reports: the resolved request, with the delivery's own
 * facts layered on.
 *
 * `model` is replaced with **the model actually being sent** - it differs
 * from the settings' chosen model only when a custom endpoint names its own,
 * and then `modelSource` says `endpoint`.
 */
export interface SttDeliveryPreview
  extends Omit<SttRequest, 'model' | 'modelSource' | 'keywords'> {
  /** Wider than the Groq model union: a custom endpoint names its own. */
  model: string;
  modelSource: SttRequest['modelSource'] | 'endpoint';
  /** Short name of the target being sent to right now. */
  destination: string;
  /** Where a failed request escapes to; null when nowhere. */
  fallback: string | null;
  /** Every target this utterance would try, in order, by label. Empty when none can be. */
  route: string[];
}

export interface SttDelivery {
  attempts: SttAttempt[];
  provider: SttProvider;
  /** What every attempt is built from. */
  request: SttRequest;
  preview: SttDeliveryPreview;
}

/**
 * Decide *what* is sent and *where* in one call. **Delivery and preview both
 * read this**, extending the guarantee `resolveSttRequest()` already makes -
 * "what the preview reports is what the transcription sends" - across the
 * destination. Split into two resolvers with a precedence rule each, that
 * guarantee quietly breaks the first time only one of them learns something.
 *
 * While the fallback is standing in, the preview answers **the fallback**:
 * its contract is "what is being sent right now", not "what the settings
 * would prefer".
 */
export async function resolveSttDelivery(options: {
  sessionId?: string;
  lang?: string;
  /** Which stored keys exist, by the target they authenticate. The keys
   *  themselves stay out of here - they are write-only. */
  keys: { groq: boolean; endpoint: boolean };
}): Promise<SttDelivery> {
  const request = await resolveSttRequest({ sessionId: options.sessionId, lang: options.lang });

  const targets = await sttTargets(request.model);
  // A target that needs a key it does not have cannot be tried - Groq leads
  // without one only when nothing else is set up, and then the 503 says so.
  // One that does not know the language would write it as the one it knows.
  const language = request.language?.split('-')[0];
  const usable = (t: SttTarget) =>
    (!t.needsKey || options.keys[t.keySource]) &&
    (!t.languages || !language || t.languages.includes(language));
  const candidates = [targets.primary, ...targets.fallbacks].filter(usable);
  // One known to be down is passed over - a sleeping machine answers never,
  // and Groq out of quota answers 429 to every utterance until its day
  // refills. With every one down, they are all tried: there is nothing else.
  const up = candidates.filter((target) => !shouldSkipTarget(target.url));
  const attempts: SttAttempt[] = (up.length > 0 ? up : candidates).map((target) => ({
    target,
    isPrimary: target === targets.primary,
  }));

  const sending = attempts[0]?.target ?? targets.primary;
  const { keywords, ...shown } = request;
  return {
    attempts,
    provider: targets.provider,
    request,
    preview: {
      ...shown,
      // The local engine is sent keywords in place of the prompt, so for it
      // they are the answer to "what is sent".
      ...(sending.kind === 'local'
        ? { prompt: keywords.join('、') || null, promptComposition: null }
        : {}),
      model: sending.model,
      modelSource: sending.model === request.model ? request.modelSource : 'endpoint',
      destination: sending.label,
      fallback: attempts[1]?.target.label ?? null,
      route: attempts.map((attempt) => attempt.target.label),
    },
  };
}
