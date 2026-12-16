/**
 * Which panes a person can see on this page, told to the server so that what
 * they finished stops being "done, unseen" on every device.
 *
 * Being drawn is not being seen. A page counts only while somebody has touched
 * it lately: a monitor that is off and a laptop that woke with its lid shut
 * both keep a page "visible" for hours. Whoever comes back touches it, and
 * that is when it counts again.
 */

/** How long after the last touch a page still has somebody at it. */
export const ATTENDED_MS = 5 * 60_000;

/**
 * How long a pane has to stay up before it counts. Opening a session draws the
 * pane it was left on for a moment before the one that was asked for.
 */
export const DWELL_MS = 1000;

interface Clock {
	setTimeout: (fn: () => void, ms: number) => number;
	clearTimeout: (id: number) => void;
}

export class ViewingReporter {
	private panes: string[] = [];
	/** The panes that have stood for `DWELL_MS`. */
	private settled: string[] = [];
	private covers = 0;
	private hidden = false;
	private touchedAt: number;
	/** What the server was last told; a new socket knows nothing. */
	private reported = "";
	private dwellTimer: number | null = null;
	private lapseTimer: number | null = null;

	/** `send` answers whether the message went out. */
	constructor(
		private readonly send: (blockIds: string[]) => boolean,
		private readonly clock: Clock,
	) {
		// Someone opened the page.
		this.touchedAt = Date.now();
		this.armLapse();
	}

	/** The panes drawn now. */
	show(blockIds: string[]): void {
		if (blockIds.join() === this.panes.join()) return;
		this.panes = blockIds;
		this.changed();
	}

	/** Something is drawn over the panes, until the returned function is called. */
	cover(): () => void {
		this.covers++;
		this.changed();
		let open = true;
		return () => {
			if (!open) return;
			open = false;
			this.covers--;
			this.changed();
		};
	}

	setHidden(hidden: boolean): void {
		this.hidden = hidden;
		if (!hidden) this.touchedAt = Date.now();
		this.changed();
	}

	touched(): void {
		this.touchedAt = Date.now();
		if (this.lapseTimer === null) this.armLapse();
		this.report();
	}

	connected(): void {
		this.reported = "";
		this.report();
	}

	/** What leaves the screen is gone at once; what comes onto it has to stay. */
	private changed(): void {
		const up = this.hidden || this.covers > 0 ? [] : this.panes;
		this.settled = this.settled.filter((id) => up.includes(id));
		if (this.dwellTimer !== null) this.clock.clearTimeout(this.dwellTimer);
		this.dwellTimer = null;
		if (up.length > this.settled.length) {
			this.dwellTimer = this.clock.setTimeout(() => {
				this.dwellTimer = null;
				this.settled = up;
				this.report();
			}, DWELL_MS);
		}
		this.report();
	}

	private attended(): boolean {
		return Date.now() - this.touchedAt < ATTENDED_MS;
	}

	private armLapse(): void {
		this.lapseTimer = this.clock.setTimeout(
			() => {
				this.lapseTimer = null;
				if (this.attended()) this.armLapse();
				else this.report();
			},
			Math.max(0, this.touchedAt + ATTENDED_MS - Date.now()),
		);
	}

	private report(): void {
		const blockIds = this.attended() ? this.settled : [];
		const key = blockIds.join();
		if (key !== this.reported && this.send(blockIds)) this.reported = key;
	}
}
