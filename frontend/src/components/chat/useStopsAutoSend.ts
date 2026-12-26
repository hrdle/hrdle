import { useEffect } from "react";
import type { AutoSend } from "../../utils/auto-send";
import type { VoiceInput } from "../../utils/voice-input";

/** While `untouched`, anything the person does keeps the dictated words from going by themselves. */
export function useStopsAutoSend(voice: VoiceInput, autoSend: AutoSend, untouched: boolean) {
	useEffect(() => {
		if (!untouched) return;
		const stop = () => {
			voice.takeOver();
			autoSend.stop();
		};
		const onVisibility = () => {
			if (document.visibilityState === "hidden") stop();
		};
		// Capture, so nothing under the finger can keep it from being heard.
		const touches = ["pointerdown", "keydown", "beforeinput", "wheel"] as const;
		for (const type of touches) window.addEventListener(type, stop, { capture: true, passive: true });
		window.addEventListener("pagehide", stop);
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			for (const type of touches) window.removeEventListener(type, stop, { capture: true });
			window.removeEventListener("pagehide", stop);
			document.removeEventListener("visibilitychange", onVisibility);
		};
	}, [voice, autoSend, untouched]);
}
