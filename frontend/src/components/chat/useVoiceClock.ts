import { useEffect, useState } from "react";
import type { VoiceEnding, VoiceInput } from "../../utils/voice-input";

export const VOICE_TICK_MS = 100;

/** How long the words have lasted and what their end waits on, while recording. */
export function useVoiceClock(voice: VoiceInput, recording: boolean) {
	const [elapsed, setElapsed] = useState(0);
	const [ending, setEnding] = useState<VoiceEnding | null>(null);
	useEffect(() => {
		if (!recording) return;
		const read = () => {
			setElapsed(voice.elapsedMs());
			const now = voice.ending();
			// The same while nobody speaks, and then there is nothing to draw again.
			setEnding((was) => (was?.phase === now?.phase && was?.quietMs === now?.quietMs ? was : now));
		};
		read();
		const timer = setInterval(read, VOICE_TICK_MS);
		return () => clearInterval(timer);
	}, [recording, voice]);
	return { elapsed, ending };
}
