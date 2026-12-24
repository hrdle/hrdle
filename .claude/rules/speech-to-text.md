---
paths:
  - "backend/src/services/stt-*.ts"
  - "backend/src/services/local-stt/**"
  - "backend/src/services/glasses-settings.ts"
  - "backend/src/routes/glasses.ts"
  - "backend/src/commands/stt-prompt.ts"
  - "shared/stt-vocabulary.ts"
  - "frontend/src/components/settings/VoicePage.tsx"
  - "frontend/src/hooks/useSttSettings.ts"
  - "glasses/src/settings-ui.ts"
---

# Speech to text

The G2's SDK only hands over raw PCM, so transcription happens on the server at
`POST /api/glasses/stt` (`routes/glasses.ts`) through Groq
`whisper-large-v3-turbo`. `GROQ_API_KEY` never leaves this host.

**One function resolves what is sent, and one endpoint reports it.**
`services/stt-request.ts`'s `resolveSttRequest({ sessionId, lang })` returns the
whole request - model, language, prompt, each value's source, and for the prompt
which group produced which term and where the budget cut - and
`GET /api/glasses/stt-preview?session=&lang=` serves exactly that object. The
route calls it once and packs the result into the `FormData`; it decides
nothing. Split across several functions with a precedence rule each, "what is
this session sending" can only be answered by reading all of them, and the
answer comes out confidently wrong. The Groq key is deliberately **not** in
there: it is write-only, and a preview carrying it would be the way it came back
out.

`services/stt-prompt.ts` composes the vocabulary-biasing `prompt`. Its order is
**the speaking session's own words, then the glossary**, filled up to what fits
Whisper's 224-token ceiling (190 characters) - and the session may take **no
more than half of it**, so the glossary is there whatever else is set.

**A new workspace takes a copy of the glossary and stops sharing it.** From
creation its vocabulary is one list it owns, so terms it will never say can be
deleted - which a shared layer cannot offer. Workspaces that already existed
keep taking the shared glossary at composition time; **one of them can decline
it wholesale** (`hrdle stt-prompt --no-glossary`, stored beside its theme), and
then its own words take the whole 190. The glossary is the words *this product* is made of, so a workspace about
cooking or bookkeeping cannot spend the half held for it: measured on the
health-and-cooking workspace, 18 of its own terms filled 90 of the 95 it was
allowed while 96 characters went to nineteen development terms that are never
spoken there. The half-budget reservation exists to stop one group filling the
line; a workspace sharing with nothing has no second group to protect, so the
reservation lifts with the glossary.

A term added to the glossary on new evidence therefore reaches **new**
workspaces only. That is the trade the copy is for: the curation loop is worth
less than a workspace being able to prune, and a workspace that wants the
current list can take it with `--replace`.

**A term may carry how it is said**: `Hrdle=ハードル`, or
`Tailscale=テイルスケール/テールスケール` for two ways. Whisper's prompt gets
the written form alone. The local engine needs the reading, since it listens for
the kana and writes the term in its place: without one `Hrdle` was written 0
times in 20, with one 20 in 20. The names in `SPELLINGS` (`shared/stt-vocabulary.ts`) bring their
readings from that table. Adding a term that is already there with a reading
gives it the reading, and where the local engine is installed `hrdle stt-prompt`
names the Latin terms added without one. The glossary is not sent to it: it
writes those words correctly by itself, and they cost the names accuracy.

**Writes add rather than replace** (`--replace` to swap the list). A vocabulary
is a list that grows, and a caller that meant to add one word and replaced the
list instead loses the rest with nothing in a transcription to show it. Nothing
is truncated to fit either: an add that would overflow 190 characters writes
nothing and says what it would have been, because a list cut down invisibly is
the failure this area keeps producing.
`HRDLE_STT_PROMPT=off` disables the bias entirely, and any other value replaces
the whole line (for A/B testing; the variable name is composed by `envVar()`
from `binaryName` in `identity.json`). A switch on the settings screen
(`sttBias`) disables it too, which is the same decision made by someone wearing
the glasses rather than someone with a shell.

There is no third group between the two, and adding one has no job to do: a word
that gets said belongs in the glossary, and a word about to be said is the
session's to write. A `glasses-settings.json` may still carry a free-text
vocabulary field of that shape - an `off` in it reads as the `sttBias` switch's
"disabled", and any other words in it are dropped.

The first group is per session: `?session=<workspace id>` on the STT
request names who is speaking, and `PUT /api/sessions/:id/stt-prompt` stores a
short phrase against that session in `SessionMetadataService`, beside its theme.
The glasses send it from `voiceTarget.sessionId`, which is the workspace the
reply is going to. **The agent in the session can write it itself** - `hrdle
stt-prompt "音声認識、ハルシネーション"` resolves which session it is running in
the same way `hrdle glasses` does (`commands/session-target.ts`) - which is the
point: what is about to be said is known in the session, and not anywhere else.

**Workspace names are not in the prompt, and do not put them back.** A label
looks like a coinage nothing else can supply (「2脚ロボ開発」), but it is not a
name: the naming convention appends a status suffix (`— 作業中`, `— 完了済`) and
agents write the reason for an interruption into parentheses, so a label is a
sentence written for a person reading a list. Thirteen of them spend 189 of the
190 characters, which leaves `タブ` as the only glossary term that fits while
`リリース`, `コミット`, `リベース` and `ペイン` - the words actually reported as
misheard - are all pushed out. The half-the-budget cap is what stops the
session's own group doing the same.

The key, the language, the model and that switch are settings, editable from the
glasses app's own web screens (the phone companion UI and the simulator) and
stored by `services/glasses-settings.ts` in `<dataDir>/glasses-settings.json`
(0600, since it can hold a key):

| | Precedence | Notes |
|---|---|---|
| Groq key | setting, then `GROQ_API_KEY` | Write-only through the API - `GET /api/glasses/settings` reports only whether one is set and where it came from. **Sent to Groq and to nothing else**: a custom endpoint has its own `sttEndpointKey`, because a key belongs to one destination and a URL somebody typed must not receive this one |
| Language | `?lang=` on the request, then the setting, then `ja` | `auto` sends no language at all and lets Whisper detect it. The glossary is Japanese, so a prompt of its own is what makes another language work properly |
| Order | setting (`sttOrder`, every transcriber once), else the custom endpoint first where one is set and Groq otherwise, then the local engine, then the other external one | One read, `sttOrderOf` in `glasses-settings.ts`, feeds `sttTargets()`. A transcriber that is not set up - Groq with no key, the custom endpoint with no URL, the local engine not installed - is passed over wherever it stands, and keeps its place for when it is; the first one left is the one Settings numbers first. The fallback switch (`sttFallback`, default on) is whether an utterance goes on down the order when that one fails (429, 5xx, 408, no answer); one that does not know the language is passed over only then. **With the fallback off and the local engine the one used, nothing falls back outward**, so speech kept on this machine fails here rather than leaving it - when the engine dies, when its files are gone (it was installed and not removed: `LocalSttInstall.kept`, written at start and on every read, reported as `localGone`), and in a language it does not know. "The one used" counts only what is set up ahead of it, as Settings numbers it. Removing it from Settings is the one way the next one takes over; one never installed is passed over. An utterance refused because the engine has gone answers 500 with `screen`, the lens's text in place of its stock failure (`SttFailure`), and Settings and the glasses panel say so while `localGone` holds. Each one that failed is passed over for a minute (`shouldSkipTarget`, per URL, the local engine included - a stuck worker is given up after 60s), unless every one is down. `sttProvider` in a PUT is a screen that chooses only the first (the glasses app up to v0.0.95, hrdle-setup): it moves that one to the front, and for the local engine switches the fallback off, because those screens show Haas first as speech that stays here; choosing another there turns back on only a fallback that did (`sttFallbackOffForLocal`). Both are in `firstOnlyScreen`, deleted once hrdle-setup and the ehpk send `sttOrder` |
| Model | setting, then `whisper-large-v3-turbo` | A closed set (`STT_MODELS` in `shared/types.ts`) - an unknown model is a 400 on every utterance and the wearer sees only "STT provider error" |
| Vocabulary bias | `HRDLE_STT_PROMPT=off` or the `sttBias` switch turns it off; `HRDLE_STT_PROMPT` set to anything else replaces the line; otherwise composed | The env var replaces and the switch disables, and nothing a screen saves does either: a field reachable from the device must not be able to silently disable everything else. The env var can switch the bias off but the screen cannot switch *that* back on, and says so |

**`GET /api/glasses/settings` reports what is stored, never what would be
sent.** It has no session, so it never could, and a field on it that looks like
the sent prompt only buys a per-session bug that does not exist.
`/stt-preview` is the endpoint that answers, and `hrdle stt-prompt` with no
arguments prints the same object in the terminal.

**Every transcription is written into the screen recording, with what produced
it.** `recordSttRequest` (`glasses-screen-recorder.ts`) appends an `stt` line -
model, language, the prompt as sent and where it came from, the session, the
audio length, the text, and the raw text when `stt-corrections` changed it -
just before the `[confirm]` frame that shows the result. This is the whole of
the measurement: the audio is not stored, so a model or a prompt can only be
judged by reading transcripts back, and until this a transcript did not say
which model wrote it. Comparing `whisper-large-v3` against turbo therefore
rested on remembering when the setting was last changed, which is not a
measurement. The line is off with the recording (`HRDLE_GLASSES_RECORD`), and
it is a fifth shape in `RecordedGlassesLine` - the replay player decides what
to paint by ruling the event shapes out, so a new one must be named in
`isFrame` or it gets painted as nonsense.

The settings screen ships in the ehpk, so **the phone companion UI only gains it
after `/glasses-upload`**. The simulator the server serves at `/glasses` updates
with the server itself.

Note that **silence and very short clips produce hallucinations** (a stock
sign-off phrase, typically). The prompt does not remove them, so a length and
volume floor is needed separately.

## The local engine

- [speech.cpp](https://github.com/nyosegawa/speech.cpp) with the Haas Japanese
  model, downloaded on request and checked against the digests in `catalog.ts`,
  which lists a platform only once the engine has been run on it
- It is a child process on JSON lines, not the engine's HTTP server: it exits
  when its stdin closes, so it cannot outlive hrdle under `KillMode=process`
- Its cost grows with the square of a recording's length, so one over 30 seconds
  is cut at a pause
- A name read like an ordinary word is written into ordinary phrases too, and
  `ORDINARY_PHRASES` puts those back. A person or animal called by such a name
  belongs to the workspace that says it, never to a shared list

## Usage

Groq has no usage endpoint, so consumption is recorded as each request passes,
before its status is acted on: a 429 still spends quota.
