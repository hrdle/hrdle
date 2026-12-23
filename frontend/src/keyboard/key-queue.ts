import type { ComposerState, FieldContext, Step } from "./composer";

/** The longest a commit, or a space among the candidates, waits for the conversion of its reading before taking what there is. */
export const COMMIT_WAIT_MS = 800;

/** One key press, as it is to be carried out when its turn comes. */
export interface Keystroke {
	step?: (state: ComposerState, field: FieldContext) => Step;
	/** What it does besides, after its step. */
	after?: () => void;
	/** Enter, or a send button beside the keyboard: pressed again while it waits, it is the same press. */
	once?: "enter" | "send";
}

export interface KeyQueueHost {
	state(): ComposerState;
	beforeCaret(): string;
	/** `waited`: the step had to wait, so nobody has seen what it was run on. */
	run(step: Step, waited: boolean): void;
	/** The conversion of the current reading, while what is offered for it is only the kana. */
	pending(): Promise<unknown> | null;
	/** What the state will be once every waiting key has had its turn, or null with none waiting. */
	onAhead(ahead: ComposerState | null): void;
}

/**
 * A key that commits a reading takes its first candidate. Pressed before the
 * conversion is back, that would be the kana, or the kanji, depending on how
 * busy the phone was; so it waits a moment, and every key after it waits
 * behind it, to keep the order they were pressed in. Space waits too, so that
 * it goes through the same candidates however fast it is pressed.
 */
export class KeyQueue {
	private keys: Keystroke[] = [];
	/** The wait under way; an older one's answer finds another here. */
	private wait: object | null = null;
	/** Waited for in vain: the keys that follow do not wait for it again. */
	private lapsed: Promise<unknown> | null = null;
	private waited = false;

	constructor(
		private readonly host: KeyQueueHost,
		private readonly waitMs = COMMIT_WAIT_MS,
	) {}

	press(key: Keystroke): void {
		// Pressed again because nothing seemed to happen, Enter must not go on to
		// send, nor a send button send twice. Sending after an Enter is meant.
		const last = this.keys.at(-1)?.once;
		if (key.once && last && (last === "send" || key.once === "enter")) return;
		this.keys.push(key);
		if (this.wait) this.tellAhead();
		else this.drain();
	}

	/** A candidate picked by hand: it answers for the conversion waited on, and the keys behind follow it. */
	pick(step: Step): void {
		if (this.wait) {
			// The spaces and the Enter that waited were for this word: without it
			// they would type a space, and send.
			while (this.keys[0] && this.goesThrough(this.keys[0])) this.keys.shift();
			if (this.keys[0]?.once === "enter") this.keys.shift();
		}
		this.wait = null;
		this.host.run(step, false);
		this.drain();
	}

	/** Carries out what waits at once, with the candidates there are: where it goes is about to change. */
	finish(): void {
		this.wait = null;
		this.waited = false;
		while (this.keys.length > 0) this.next();
		this.host.onAhead(null);
	}

	/** Forgets what waits: the place it was typed for is gone. */
	drop(): void {
		this.wait = null;
		this.keys = [];
		this.host.onAhead(null);
	}

	private next(): void {
		const key = this.keys.shift();
		if (!key) return;
		// The keys behind one that fails still have their turn.
		try {
			if (key.step) this.host.run(this.take(key.step), this.waited);
			key.after?.();
		} catch (err) {
			console.error("keyboard: a key failed", err);
		}
	}

	private drain(): void {
		while (this.keys.length > 0) {
			const done = this.mustWait(this.keys[0]);
			if (done) {
				this.waitFor(done);
				this.tellAhead();
				return;
			}
			this.next();
		}
		this.waited = false;
		this.host.onAhead(null);
	}

	private take(step: NonNullable<Keystroke["step"]>): Step {
		return step(this.host.state(), { beforeCaret: this.host.beforeCaret() });
	}

	/** Whether the key goes on to the next candidate. */
	private goesThrough(key: Keystroke): boolean {
		return !!key.step && this.take(key.step).state.spaces > this.host.state().spaces;
	}

	private mustWait(key: Keystroke): Promise<unknown> | null {
		const done = this.host.pending();
		if (!done || done === this.lapsed || !key.step) return null;
		return this.goesThrough(key) || this.take(key.step).effects.some((e) => e.type === "committed") ? done : null;
	}

	private waitFor(done: Promise<unknown>): void {
		const wait = {};
		this.wait = wait;
		const over = () => {
			clearTimeout(timer);
			if (this.wait !== wait) return;
			this.wait = null;
			this.waited = true;
			this.next();
			this.drain();
		};
		const timer = setTimeout(() => {
			if (this.wait === wait) this.lapsed = done;
			over();
		}, this.waitMs);
		void done.then(over, over);
	}

	/** The keys show the mode the next press will be typed in, not the one the wait began in. */
	private tellAhead(): void {
		let state = this.host.state();
		let before = this.host.beforeCaret();
		for (const key of this.keys) {
			if (!key.step) continue;
			const step = key.step(state, { beforeCaret: before });
			state = step.state;
			for (const e of step.effects) {
				if (e.type === "insert") before += e.text;
				else if (e.type === "delete") before = [...before].slice(0, -1).join("");
			}
		}
		this.host.onAhead(state);
	}
}
