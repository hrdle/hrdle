/** How long the words stand in the draft before they go. */
export const AUTO_SEND_GRACE_MS = 1500;

/**
 * How long the bar stays after a touch has stopped it. The finger is still
 * down then: taking the bar away at once would put the send button under it,
 * and the tap meant to stop the prompt would send it.
 */
export const AUTO_SEND_STOPPED_MS = 600;

export type AutoSendStatus = "idle" | "counting" | "checking" | "stopped";

/** What is about to be sent, and where. */
export interface Draft {
	target: string;
	text: string;
}

export interface AutoSendDeps {
	/** The draft as it is now, or null while nothing may be sent. */
	current: () => Draft | null;
	/** Whether the agent would take words as a prompt, and not as an answer to something. */
	takesPrompt: () => Promise<boolean>;
	send: (draft: Draft) => void;
	/** Not sent, because something else was done first. */
	onStopped?: () => void;
	/** Not sent, because the agent may be waiting on an answer. */
	onRefused: () => void;
}

/**
 * Sends a dictated draft by itself after a moment in which anything at all
 * stops it. A prompt sent by mistake cannot be taken back while one not sent
 * is a tap away, so every doubt here ends in not sending.
 */
export class AutoSend {
	private status: AutoSendStatus = "idle";
	private listeners = new Set<() => void>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	/** Replaced whenever the count starts or stops; a check begun under another is void. */
	private run = {};

	constructor(private deps: AutoSendDeps) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	getStatus = (): AutoSendStatus => this.status;

	start = (draft: Draft): void => {
		this.enter("counting");
		this.timer = setTimeout(() => void this.fire(draft), AUTO_SEND_GRACE_MS);
	};

	stop = (): void => {
		if (this.status !== "counting" && this.status !== "checking") return;
		this.enter("stopped");
		this.timer = setTimeout(() => this.enter("idle"), AUTO_SEND_STOPPED_MS);
		this.deps.onStopped?.();
	};

	/** The agent began to ask something, so there is more to say than "stopped". */
	refuse = (): void => {
		if (this.status !== "counting" && this.status !== "checking") return;
		this.enter("idle");
		this.deps.onRefused();
	};

	private async fire(draft: Draft): Promise<void> {
		if (!this.stillIs(draft)) return this.stop();
		this.enter("checking");
		const run = this.run;
		const clear = await this.deps.takesPrompt().catch(() => false);
		if (run !== this.run) return;
		if (!clear) return this.refuse();
		if (!this.stillIs(draft)) return this.stop();
		this.enter("idle");
		this.deps.send(draft);
	}

	private stillIs(draft: Draft): boolean {
		const now = this.deps.current();
		return now !== null && now.target === draft.target && now.text === draft.text;
	}

	private enter(status: AutoSendStatus): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.run = {};
		this.status = status;
		for (const listener of this.listeners) listener();
	}
}
