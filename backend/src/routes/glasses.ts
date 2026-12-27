import { Hono } from 'hono';
import { anthropicUsageService } from '../services/anthropic-usage';
import { composeGlassesWidget } from '../services/glasses-widget';
import { tIn } from '../i18n';
import { buildSessionsList } from '../services/session-list';
import { z } from 'zod';
import {
  noteFallbackUsed,
  noteTargetDown,
  noteTargetUp,
  resolveSttDelivery,
  resolveSttEndpoint,
  type SttAttempt,
  type SttTarget,
  sttTargets,
} from '../services/stt-provider';
import {
  MIN_EXIT_IDLE_SECONDS,
  STT_MODELS,
  glassesSettingsView,
  loadGlassesSettings,
  resolveGroqApiKey,
  updateGlassesSettings,
} from '../services/glasses-settings';
import { STT_PROVIDERS } from '../../../shared/types';
import { localStt } from '../services/local-stt';
import { applySttCorrections } from '../services/stt-corrections';
import {
  sttUsageService,
  pcmSeconds,
  readRateLimitHeaders,
  wavSeconds,
} from '../services/stt-usage';
import { buildGlassesRelaySnapshot, notifyGlassesSettingsChanged } from '../services/glasses-relay';
import { phoneLocation } from '../services/phone-location';
import {
  glassesRecordingEnabled,
  listRecordingDays,
  readRecordingDay,
  recordSttRequest,
} from '../services/glasses-screen-recorder';

const glasses = new Hono();

const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // Groq's file limit

/**
 * Wrap raw little-endian 16-bit PCM into a minimal WAV container so Groq's
 * transcription endpoint (which wants a real audio file) accepts it.
 */
function pcmToWav(pcm: Uint8Array, sampleRate: number, channels = 1, bitsPerSample = 16): Uint8Array {
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // audio format = PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, Buffer.from(pcm)]);
}

/**
 * What the lens shows in place of its own failure text, which tells the
 * wearer to say it again. English, like everything the G2 draws.
 */
const LOCAL_GONE_SCREEN =
  '(Haas was not found on the server)\n\nSpeech is set to stay on that machine, so nothing was sent. Install Haas again, or change the order in Settings';

/**
 * POST /api/glasses/stt — transcribe audio via Groq Whisper.
 *
 * Body: raw audio bytes (application/octet-stream).
 *   - Default: little-endian 16-bit mono PCM at `?sampleRate=` (default 16000);
 *     the server wraps it into a WAV before forwarding to Groq.
 *   - `?format=wav`: body is already a complete WAV/other audio file — forwarded as-is.
 * Query: `?sampleRate=<n>` (PCM only), `?lang=<code>`, `?session=<workspace id>`,
 * `?source=chat` (the web chat's microphone, whose words are never recorded).
 * Response: `{ text }`.
 *
 * **This handler decides nothing about what is sent.** The model, the language
 * and the vocabulary prompt come from one call to `resolveSttRequest()`, which
 * holds every precedence rule between them and is what
 * `GET /api/glasses/stt-preview` reports. The key is resolved
 * separately, and only here, because it is write-only and must not be
 * reachable through a preview.
 *
 * What comes back is repaired by `stt-corrections.ts` before it is returned:
 * the prompt biases what is heard and has no say over how it is spelled.
 *
 * Used by the G2 glasses voice-input flow (SDK gives raw mic PCM only, so STT
 * is done server-side; the key never leaves this host).
 */
glasses.post('/stt', async (c) => {
  const { key: apiKey } = await resolveGroqApiKey();
  const endpointKey = (await loadGlassesSettings()).sttEndpointKey;

  const format = c.req.query('format') || 'pcm';
  const fromChat = c.req.query('source') === 'chat';
  const sampleRate = Number(c.req.query('sampleRate')) || 16000;
  // `?session=` names the workspace being spoken to, so its own vocabulary
  // leads the prompt.
  // Content and destination are decided in one call (stt-provider.ts), and the
  // preview reads the same call - so "what was reported" and "what is sent"
  // cannot structurally disagree.
  const { attempts, request: stt, provider } = await resolveSttDelivery({
    sessionId: c.req.query('session'),
    lang: c.req.query('lang'),
    keys: { groq: !!apiKey, endpoint: !!endpointKey },
  });

  // Nothing left to try: every configured target wants a key that is not set,
  // or does not know the language.
  if (attempts.length === 0) {
    return c.json(
      {
        error: provider === 'local'
          ? `The engine on this machine does not know this language (${stt.language})`
          : 'No Groq API key: set one in the glasses settings or GROQ_API_KEY',
      },
      503,
    );
  }

  const raw = new Uint8Array(await c.req.arrayBuffer());
  if (raw.length === 0) {
    return c.json({ error: 'empty audio body' }, 400);
  }
  if (raw.length > MAX_AUDIO_BYTES) {
    return c.json({ error: 'audio too large' }, 413);
  }

  const wav = format === 'wav' ? raw : pcmToWav(raw, sampleRate);
  const audioSeconds = format === 'wav' ? wavSeconds(raw) : pcmSeconds(raw.length, sampleRate);

  // Copy into a freshly-allocated ArrayBuffer-backed view so the Blob part
  // types cleanly (Bun's Uint8Array is ArrayBufferLike, not ArrayBuffer).
  const wavBytes = new Uint8Array(wav.length);
  wavBytes.set(wav);

  const buildForm = (target: SttTarget): FormData => {
    const form = new FormData();
    form.append('file', new Blob([wavBytes.buffer], { type: 'audio/wav' }), 'audio.wav');
    // The one thing that differs per target is the model name - a custom
    // endpoint names its own.
    form.append('model', target.model);
    // A null language means send none, so Whisper detects it.
    if (stt.language) form.append('language', stt.language);
    form.append('response_format', 'json');
    // Greedy decoding keeps short commands fast and deterministic.
    form.append('temperature', '0');
    // What the speech is about. Without it the model has no reason to produce
    // the product's own coinages over ordinary words.
    if (stt.prompt) form.append('prompt', stt.prompt);
    return form;
  };

  /**
   * Write the request into the screen recording, beside the frame that will
   * show its result.
   *
   * Audio is never stored, so a model or a prompt can only be judged by
   * reading transcripts back - and a transcript that does not say which model
   * wrote it leaves the comparison resting on somebody's memory of when the
   * setting was last changed. Off unless the recording is on.
   *
   * One line per target tried. When the fallback stood in, the failed and the
   * successful attempt sit next to each other, so a transcript read back later
   * says where it actually came from.
   */
  const recordAttempt = (
    target: SttTarget,
    result: { ok: boolean; text?: string; raw?: string },
  ) => {
    // The recording is of the glasses, switched on by their wearer. Speech
    // from the chat has no frame beside it and was not agreed to there.
    if (fromChat) return;
    recordSttRequest({
      model: target.model,
      language: stt.language,
      prompt: target.kind === 'local' ? stt.keywords.join('、') || null : stt.prompt,
      promptSource: stt.promptSource,
      sessionId: stt.sessionId,
      audioSeconds,
      ok: result.ok,
      text: result.text,
      // Only when the correction table actually changed something - otherwise
      // it is the same sentence stored twice.
      raw: result.raw !== result.text ? result.raw : undefined,
    });
  };

  /** The transcript as the caller gets it, once a target has answered. */
  const delivered = ({ target, isPrimary }: SttAttempt, raw: string) => {
    noteTargetUp(target.url);
    if (!isPrimary) {
      noteFallbackUsed();
      console.warn(`[glasses/stt] using ${target.label} (primary unavailable)`);
    }
    // Spelling the prompt cannot reach, and the sign-off Whisper writes into
    // silence. An emptied hallucination is reported as nothing said, not as an
    // error: the request happened and its quota was spent either way.
    const text = applySttCorrections(raw);
    recordAttempt(target, { ok: true, text, raw });
    return c.json({ text });
  };

  let lastError = '';
  for (const [index, attempt] of attempts.entries()) {
    const { target, isPrimary } = attempt;
    const isLast = index === attempts.length - 1;
    try {
      if (target.kind === 'local') {
        // Only ever the one target: speech meant to stay here, with the
        // engine's files gone (`sttTargets`). Nothing is tried, and the lens
        // is told why rather than to say it again.
        if (!(await localStt.install.installed())) {
          console.error('[glasses/stt] the local engine has gone; speech kept on this machine was not sent');
          return c.json({ error: 'local engine missing', screen: LOCAL_GONE_SCREEN }, 500);
        }
        return delivered(attempt, await localStt.transcribe(wavBytes, stt.keywords));
      }

      // Each target gets its own key and no other. A URL somebody typed must
      // not receive the Groq key, and a plain `http://` one must not receive it
      // in cleartext.
      const key = target.keySource === 'groq' ? apiKey : endpointKey;
      const res = await fetch(target.url, {
        method: 'POST',
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        body: buildForm(target),
        // The server's own idle timeout is 120s and the wearer watches
        // "Transcribing..." for all of it, so the leg we do not control is
        // bounded well inside that.
        //
        // One deadline, not a short one for the primary: the signal covers the
        // upload too, and a 30s clip is ~960 KB - on a modest uplink a short
        // deadline aborts a remote primary that was working, marks it down, and
        // diverts the next minute of speech elsewhere. A host that is actually
        // down refuses or fails DNS in milliseconds and never reaches this
        // deadline, which is the case the fallback is really for.
        signal: AbortSignal.timeout(60_000),
      });

      // Recorded before the status is acted on: a rejected request still
      // spends quota, and the headers on a 429 are the ones worth having. Not
      // awaited - the user is waiting on the transcript, not on a tally.
      // **Only attempts against the billed target are counted**: this tally
      // answers "how close to Groq's daily cap", and mixing in requests to a
      // custom endpoint would make the remaining headroom unreadable.
      if (target.billed) {
        void sttUsageService.record({
          audioSeconds,
          billedSeconds: audioSeconds,
          ok: res.ok,
          rateLimit: readRateLimitHeaders(res.headers, new Date().toISOString(), target.model),
        });
      }

      if (res.ok) {
        // A broken JSON body is handled here rather than thrown: the catch
        // below would count the same request as both "succeeded" and "never
        // arrived". The send itself has already been decided.
        const data = await res
          .json()
          .then((j) => j as { text?: string })
          .catch(() => null);
        if (!data) {
          lastError = `${target.label} unreadable response`;
          console.error(`[glasses/stt] ${lastError}`);
          noteTargetUp(target.url);
          if (!isPrimary) noteFallbackUsed();
          recordAttempt(target, { ok: false });
          return c.json({ error: 'transcription failed' }, 502);
        }
        return delivered(attempt, data.text || '');
      }

      const detail = await res.text().catch(() => '');
      // 408 and 429 are "not now", not "wrong". Running out of Groq quota is
      // its most likely failure and precisely what a local Whisper is standing
      // by for; treating it as a configuration error took voice input down for
      // the rest of the day with a working endpoint idle.
      const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
      if (retryable) noteTargetDown(target.url);
      lastError = `${target.label} ${res.status}`;
      console.error(`[glasses/stt] ${lastError}: ${detail.slice(0, 300)}`);
      recordAttempt(target, { ok: false });
      // Any other 4xx answers the same wherever it is sent - the request or the
      // key is wrong. The fallback is only for a target that is unavailable.
      if (!retryable || isLast) {
        return c.json({ error: `STT provider error (${res.status})` }, 502);
      }
    } catch (err) {
      // A failure worth counting, but no audio: nothing left the host, so
      // recording the seconds would put speech nobody sent into "Audio today".
      // The local engine spends no quota, so it is not in that tally at all.
      if (target.kind !== 'local') {
        void sttUsageService.record({ audioSeconds: 0, billedSeconds: 0, ok: false });
      }
      noteTargetDown(target.url);
      lastError = `${target.label} unreachable`;
      console.error(`[glasses/stt] ${lastError}:`, err);
      recordAttempt(target, { ok: false });
      if (isLast) return c.json({ error: 'transcription failed' }, 500);
    }
  }
  console.error(`[glasses/stt] all targets failed (${lastError})`);
  return c.json({ error: 'transcription failed' }, 502);
});

/**
 * What would be sent with an utterance from this session, right now.
 *
 * `?session=<workspace id>` and `?lang=<code>` are the two things a real
 * transcription request carries besides the audio, so passing them here gives
 * the same answer that request would get - it is the same call. Without a
 * session, the answer is the one every session shares: the glossary.
 *
 * The Groq key is not in it. Nothing reads that back out, including this.
 */
// The dashboard widget's data, fetched by the Even app itself every minute or
// more. Its own cache-control: the app keeps the last good response anyway.
glasses.get('/widget', async (c) => {
  const [sessions, usage] = await Promise.all([
    buildSessionsList(),
    anthropicUsageService.getUsageLimits().catch(() => null),
  ]);
  // The wearer's language, which need not be the server's: the app passes
  // its own setting, and without one the server's locale stands.
  const lang = c.req.query('lang');
  const label = lang ? (key: string, params?: Record<string, string | number>) => tIn(lang, key, params) : undefined;
  c.header('Cache-Control', 'no-store');
  return c.json(composeGlassesWidget(sessions, usage, label));
});

glasses.get('/stt-preview', async (c) => {
  const { key } = await resolveGroqApiKey();
  const endpointKey = (await loadGlassesSettings()).sttEndpointKey;
  const { preview } = await resolveSttDelivery({
    sessionId: c.req.query('session'),
    lang: c.req.query('lang'),
    keys: { groq: !!key, endpoint: !!endpointKey },
  });
  return c.json(preview);
});

/** The engine this server can run itself: what it would cost, how far an install is, whether it is there. */
glasses.get('/local-stt', async (c) => c.json(await localStt.install.status()));

/** Starts the download and answers at once; progress and failure are read from the GET. */
glasses.post('/local-stt/install', async (c) => {
  const { supported } = await localStt.install.status();
  if (!supported) return c.json({ error: 'the local engine does not run on this machine' }, 409);
  await localStt.install.start();
  return c.json(await localStt.install.status(), 202);
});

/** Removes the files, or stops an install under way. Its place in the order stays, passed over until it is installed again. */
glasses.delete('/local-stt', async (c) => {
  await localStt.remove();
  return c.json(await localStt.install.status());
});

/**
 * The settings the glasses app's own web screens edit.
 *
 * GET returns everything except the key itself — whether one is set, and which
 * source each value comes from, so the screen can say "this is coming from the
 * environment" rather than showing a box that looks empty but is not.
 *
 * It reports what is *stored*. For what would be sent, the screen asks
 * `/stt-preview`: this endpoint has no session and so could never answer that
 * question, and the field that looked as though it did was where an afternoon
 * went.
 */
/**
 * The stored view plus where transcription is actually going.
 *
 * The endpoint block is composed here rather than in `glassesSettingsView`
 * because half the answer (the resolved targets) lives in `stt-provider`, and
 * `glasses-settings` importing it back would be a cycle. `destination` names
 * the target that would be hit right now, which is what the screen shows.
 */
async function settingsWithEndpoint() {
  const view = await glassesSettingsView();
  const endpoint = await resolveSttEndpoint();
  const targets = await sttTargets(view.sttModel);
  return {
    ...view,
    sttEndpoint: {
      url: endpoint.url ?? null,
      model: endpoint.model ?? null,
      // The stored intent, not the resolution. Choosing `custom` before typing
      // a URL resolves to the next one set up, and writing that back snapped
      // the dropdown away under someone who had just moved it - a save that
      // worked, denied by the screen. Same reasoning as `fallback` below.
      provider: targets.order[0],
      // The whole arrangement, set up or not, for a screen that reorders it.
      order: targets.order,
      providers: targets.providers,
      providerSource: targets.providerSource,
      // Where speech goes right now, which is the resolution rather than the
      // intent and is why both are here.
      destination: targets.primary.label,
      // The stored intent, not whether a target exists today: the checkbox
      // must not appear to flip itself off just because no custom URL is set.
      fallback: targets.fallbackOn,
      // Who hears an utterance, in order, as it stands: empty when what is
      // chosen needs a key that is not set.
      route: [targets.primary, ...targets.fallbacks]
        .filter((target) => !target.needsKey || view.hasApiKey)
        .map((target) => target.label),
      // Not something the screen can work out from `providers`: a local
      // engine deleted by hand is not installed, yet still where speech goes.
      localGone: targets.localGone,
      source: endpoint.source,
    },
  };
}

glasses.get('/settings', async (c) => {
  return c.json(await settingsWithEndpoint());
});

/**
 * PUT accepts a patch. `null` clears a field (back to the environment, or to
 * the composed prompt); omitting it leaves that field alone. The key is
 * write-only: it goes in through here and never comes back out.
 */
const GlassesSettingsPatchSchema = z.object({
  groqApiKey: z.string().max(500).nullable().optional(),
  // Whisper takes ISO-639-1; `auto` is ours and means "send none".
  sttLang: z
    .string()
    .regex(/^(auto|[a-z]{2}(-[A-Za-z]{2,4})?)$/, 'expected `auto` or a language code such as `en`')
    .nullable()
    .optional(),
  // The vocabulary bias, as a switch. It replaced a free-text field whose one
  // documented use was the word `off` typed into it.
  sttBias: z.enum(['on', 'off']).nullable().optional(),
  // A closed set: an unknown model is a 400 on every utterance, and the wearer
  // would see only "STT provider error".
  sttModel: z.enum(STT_MODELS).nullable().optional(),
  // Seconds before the glasses blank their panel. 0 = never, an hour at most.
  screenOffSeconds: z.number().int().min(0).max(3600).nullable().optional(),
  // Seconds without a gesture before the glasses app closes. 0 = never.
  exitIdleSeconds: z
    .union([z.literal(0), z.number().int().min(MIN_EXIT_IDLE_SECONDS).max(3600)])
    .nullable()
    .optional(),
  // A custom OpenAI-shaped transcription endpoint. http(s) only - audio goes
  // wherever this points, so a URL that is not one is refused here rather
  // than failing every utterance later.
  sttEndpointUrl: z
    .string()
    .max(500)
    .refine(
      (value) => {
        try {
          const url = new URL(value);
          return url.protocol === 'http:' || url.protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: 'expected an http(s) URL' },
    )
    .nullable()
    .optional(),
  // Free text, not STT_MODELS: a custom server names its own models.
  sttEndpointModel: z.string().max(100).nullable().optional(),
  // The endpoint's own key, kept apart from the Groq one so neither is sent to
  // the other's destination. Absent means keyless, which a local Whisper is.
  sttEndpointKey: z.string().max(500).nullable().optional(),
  // The transcribers in the order an utterance tries them. Whatever is left
  // out goes after what is listed.
  sttOrder: z
    .array(z.enum(STT_PROVIDERS))
    .min(1)
    .max(STT_PROVIDERS.length)
    .refine((order) => new Set(order).size === order.length, { message: 'each transcriber once' })
    .nullable()
    .optional(),
  // Moves one to the front, for a screen that chooses only the first
  // (`firstOnlyScreen` in glasses-settings.ts says when this can go).
  sttProvider: z.enum(STT_PROVIDERS).nullable().optional(),
  // Whether an utterance goes on past the first transcriber when it fails.
  sttFallback: z.enum(['on', 'off']).nullable().optional(),
  shareLocation: z.boolean().nullable().optional(),
});

/**
 * What this machine is currently asking its wearer.
 *
 * Read by another hrdle so a question raised here can reach glasses connected
 * to that one - the app talks to a single server.
 *
 * Behind the password, unlike the posts to `/relay*`: this is every pending
 * question's text.
 */
glasses.get('/relay', async (c) => {
  // The snapshot, which is the same thing a wearer gets on connecting: it
  // assembles an item for any pane blocked right now rather than reading what
  // a tracker happened to see, and the tracker on a machine nobody is watching
  // is not running at all.
  //
  // `peers: false` because the machine asking is merging this into its own set.
  // `force` because the wearer is on the machine that is asking, not this one:
  // the assembly is otherwise skipped whenever nothing is subscribed here, and
  // nothing ever is.
  return c.json({ items: await buildGlassesRelaySnapshot({ peers: false, force: true }) });
});

/**
 * The screen-mirror recording, for the simulator's replay player.
 *
 * Recorded frames are this user's own prompts and notification text, so both
 * endpoints are behind the password (unlike the posts to `/relay*`). Reading
 * works even with recording switched off — old footage stays replayable.
 */
glasses.get('/recording', async (c) => {
  return c.json({ enabled: glassesRecordingEnabled(), days: await listRecordingDays() });
});

glasses.get('/recording/:day', async (c) => {
  const day = c.req.param('day');
  // readRecordingDay validates the YYYY-MM-DD shape itself (its regex is the
  // path-traversal guard), so a bad param and a missing day both land here.
  const lines = await readRecordingDay(day);
  if (lines === null) return c.json({ error: 'no recording for that day' }, 404);
  return c.json({ day, lines });
});

glasses.put('/settings', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = GlassesSettingsPatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'invalid settings' }, 400);
  }
  await updateGlassesSettings(parsed.data);
  // Off means nothing is left to read, not only that nothing new arrives.
  if (parsed.data.shareLocation === false || parsed.data.shareLocation === null) phoneLocation.clear();
  // Applied now on running glasses, not at their next poll: the first person
  // to edit the timeout from the phone read the slow pickup as a failed save.
  notifyGlassesSettingsChanged();
  return c.json(await settingsWithEndpoint());
});

export { glasses };
