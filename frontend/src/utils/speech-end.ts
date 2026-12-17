/**
 * When the person has finished speaking, from loudness alone.
 *
 * No fixed threshold tells a whisper in a quiet room from the hum of a train,
 * so the line between voice and background is drawn from what this recording
 * has held: the quietest recent moment is the room, the loudest sustained one
 * is the speaker, and voice is what stands clear of the first.
 */

/** Loudness is judged in pieces this long: shorter ones are all texture. */
const BLOCK_MS = 50;

/** How far back the room is looked for. Speech this long has gaps in it. */
export const ROOM_MS = 4000;
const ROOM_BLOCKS = ROOM_MS / BLOCK_MS;

/**
 * A muted microphone and a strong noise suppressor both hand over zeros, and
 * measured against those any breath would be speech.
 */
const ROOM_FLOOR_DB = -65;

/** Nothing under this is a voice, whatever the room (the same line `isSilent` draws). */
const VOICE_FLOOR_DB = -54;

/** How far voice must stand above the room. */
const ABOVE_ROOM_DB = 8;

/**
 * Where between the room and the speaker the line is drawn once the speaker
 * is known. Low, because sentences end far quieter than they begin.
 */
const TOWARDS_SPEAKER = 0.35;

/** The speaker is forgotten at this rate, so one shout does not deafen the rest. */
const SPEAKER_DECAY_DB_PER_S = 2;

/** Sound lasting less than this does not start an utterance: a door, a key, a cough. */
const START_MS = 200;

/** Nor, under this, does it start the count of silence over. */
const RESUME_MS = 150;

/**
 * Someone who speaks as the microphone opens, one short word without a dip in
 * it, is all the room there is until they stop. Looked back on, they have to
 * stand this far out: a noise suppressor settling in its first second falls
 * away in the same shape, only from nowhere near as loud.
 */
const LOOKING_BACK_DB = -35;
const LOOKING_BACK_ABOVE_ROOM_DB = 20;

/** `waiting` until the person has spoken at all, then `speaking` or `quiet`. */
export type SpeechPhase = "waiting" | "speaking" | "quiet";

export interface SpeechEndState {
	phase: SpeechPhase;
	/** How long it has been quiet since the last of the speech. */
	quietMs: number;
	/** How long the microphone has been listened to with nobody speaking yet. */
	waitedMs: number;
	/** The piece being filled. */
	energy: number;
	filledMs: number;
	/** The finished pieces, in dB: the recent ones while waiting, then the whole utterance. */
	blocks: readonly number[];
	/** How long sound has lasted, running down as fast as it ran up. */
	burstMs: number;
	speakerDb: number | null;
}

export const SPEECH_NOT_STARTED: SpeechEndState = {
	phase: "waiting",
	quietMs: 0,
	waitedMs: 0,
	energy: 0,
	filledMs: 0,
	blocks: [],
	burstMs: 0,
	speakerDb: null,
};

/** Whether the person stopped at least `silenceMs` ago. Never in the middle of a sound. */
export function hasEnded(state: SpeechEndState, silenceMs: number): boolean {
	return state.phase === "quiet" && state.quietMs >= silenceMs && state.burstMs === 0;
}

const decibels = (level: number) => (level > 0 ? 20 * Math.log10(level) : Number.NEGATIVE_INFINITY);

function roomOf(blocks: readonly number[]): number {
	let quietest = Number.POSITIVE_INFINITY;
	const from = Math.max(0, blocks.length - ROOM_BLOCKS);
	for (let i = from; i < blocks.length; i++) quietest = Math.min(quietest, blocks[i]);
	return Math.max(ROOM_FLOOR_DB, quietest);
}

/** The longest stretch, in ms, that stayed at or over `line`. */
function longestOver(blocks: readonly number[], line: number): number {
	let longest = 0;
	let run = 0;
	for (const db of blocks) {
		run = db >= line ? run + BLOCK_MS : 0;
		longest = Math.max(longest, run);
	}
	return longest;
}

/** Listen to `ms` more of the recording, `level` (RMS, 0 to 1) loud. */
export function hear(state: SpeechEndState, level: number, ms: number): SpeechEndState {
	let next = state;
	for (let left = ms; left > 0; ) {
		const taken = Math.min(left, BLOCK_MS - next.filledMs);
		const energy = next.energy + level * level * taken;
		left -= taken;
		next =
			next.filledMs + taken < BLOCK_MS
				? { ...next, energy, filledMs: next.filledMs + taken }
				: judge({ ...next, energy: 0, filledMs: 0 }, decibels(Math.sqrt(energy / BLOCK_MS)));
	}
	return next;
}

/** One more finished piece. */
function judge(state: SpeechEndState, db: number): SpeechEndState {
	// A microphone opens on a moment of nothing, which is not the room.
	if (db === Number.NEGATIVE_INFINITY && state.blocks.length === 0) {
		return { ...state, waitedMs: state.waitedMs + BLOCK_MS };
	}

	const blocks = [...state.blocks, db];
	const room = roomOf(blocks);
	// Sustained, so a slammed door does not become the speaker.
	const sustained = blocks.length < 3 ? null : Math.min(...blocks.slice(-3));
	const remembered =
		state.speakerDb === null
			? null
			: state.speakerDb - (SPEAKER_DECAY_DB_PER_S * BLOCK_MS) / 1000;
	const line = Math.max(
		VOICE_FLOOR_DB,
		room + ABOVE_ROOM_DB,
		remembered === null ? ROOM_FLOOR_DB : room + TOWARDS_SPEAKER * (remembered - room),
	);
	const loud = db >= line;
	const speakerDb =
		loud && sustained !== null ? Math.max(sustained, remembered ?? sustained) : remembered;

	const next: SpeechEndState = {
		...state,
		blocks,
		speakerDb,
		burstMs: loud
			? Math.min(START_MS, state.burstMs + BLOCK_MS)
			: Math.max(0, state.burstMs - BLOCK_MS),
	};
	if (state.phase === "waiting") {
		if (next.burstMs >= START_MS) return { ...next, phase: "speaking", quietMs: 0 };
		const clearly = Math.max(LOOKING_BACK_DB, room + LOOKING_BACK_ABOVE_ROOM_DB);
		if (db < clearly && longestOver(blocks.slice(-ROOM_BLOCKS), clearly) >= START_MS) {
			return { ...next, phase: "quiet", quietMs: BLOCK_MS };
		}
		// Hours can go by here, and nothing looks further back than this.
		return { ...next, blocks: blocks.slice(-ROOM_BLOCKS), waitedMs: state.waitedMs + BLOCK_MS };
	}
	if (loud && next.burstMs >= RESUME_MS) return { ...next, phase: "speaking", quietMs: 0 };

	// A fan that came on is loud until the window has only the fan in it. Seen
	// from there, what was taken for speech has to still stand out.
	const spokenMs =
		BLOCK_MS * blocks.filter((b) => b >= Math.max(VOICE_FLOOR_DB, room + ABOVE_ROOM_DB)).length;
	if (spokenMs < START_MS) return { ...next, phase: "waiting", quietMs: 0, speakerDb: null };

	return { ...next, phase: "quiet", quietMs: state.quietMs + BLOCK_MS };
}
