import type { TFunction } from "i18next";
import {
	aimOnStage,
	areasOf,
	blockOf,
	judge,
	type MoveGoal,
	type MoveSession,
	type MoveSubject,
	previewOf,
	type Rect,
	refusal,
	type StageAim,
	subjectName,
	type Verdict,
	windowsOf,
} from "../utils/block-move";
import { sessionKeyOf } from "../utils/sessionKey";
import { commitMove } from "./block-moves";

/**
 * Dragging a block or a window to where it should go.
 *
 * The state lives here and not in the layout because it changes with every
 * movement of the pointer, and rendering the layout renders every terminal.
 * Nothing on the server changes until the drop: a window or a session held
 * over is pictured from the session list rather than switched to, so another
 * device sees nothing of a drag and a cancelled one leaves nothing behind.
 */

export interface DragView {
	sessionKey: string;
	windowId: string | undefined;
	/** Draw the window from the list: it is not the one on screen, or is zoomed. */
	pictured: boolean;
}

export interface DragState {
	subject: MoveSubject;
	name: string;
	view: DragView;
	/** What the pointer is over, as `data-move-over` names it. */
	over: string | null;
	/** Held over something that opens if it stays. */
	dwelling: boolean;
	goal: MoveGoal | null;
	verdict: Verdict;
	aim: StageAim;
	preview?: Rect;
	/** A swap also shows where the other block goes. */
	previewBack?: Rect;
	/** Where the lifted block is, while the window it is in is the one on the stage. */
	hole?: Rect;
	/** Held by a finger: Escape is out of reach, and a ghost under it would be covered. */
	touch: boolean;
	/** The window a dragged one would go before; `null` is after the last. */
	caret?: string | null;
}

export interface DragEnv {
	/** Takes the pointer for the whole drag, so it has to outlive it. */
	root: HTMLElement | null;
	/** The panes, whose own size does not change while it is drawn smaller. */
	stage: HTMLElement | null;
	session: MoveSession | null;
	sessions: MoveSession[];
	zoomed: boolean;
	t: TFunction;
}

const LIFT_PX = 6;
/** A touch on the window row scrolls it unless it is held first. */
const HOLD_MS = 350;
const HOLD_SLOP_PX = 9;
/** How long something held over takes to open. */
export const DWELL_MS = 700;
const SCROLL_EDGE_PX = 44;

export class MoveDrag {
	private state: DragState | null = null;
	private readonly listeners = new Set<() => void>();
	private ghost: HTMLElement | null = null;
	private point = { x: 0, y: 0 };
	private touch = false;
	private dwell: { key: string; timer: number } | null = null;
	private frame = 0;
	private stop: (() => void) | null = null;

	constructor(private readonly env: () => DragEnv) {}

	get = () => this.state;
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	/** The tag that follows the pointer, moved without rendering anything. */
	setGhost = (el: HTMLElement | null) => {
		this.ghost = el;
		this.placeGhost();
	};

	private set(next: DragState | null): void {
		this.state = next;
		for (const listener of this.listeners) listener();
	}

	/**
	 * A press that becomes a drag once it has moved, or once it has been held
	 * where a touch that moves means scrolling.
	 */
	press(e: React.PointerEvent, subject: MoveSubject, hold = false): void {
		if (this.state || e.button > 0 || !e.isPrimary) return;
		this.stop?.();
		const start = { x: e.clientX, y: e.clientY };
		const touch = e.pointerType !== "mouse";
		const held = hold && touch;
		const { pointerId } = e;
		const timer = held ? window.setTimeout(() => lift(start), HOLD_MS) : 0;

		const lift = (at: { x: number; y: number }) => {
			window.clearTimeout(timer);
			try {
				this.env().root?.setPointerCapture(pointerId);
			} catch {
				// The pointer is already up; its own event ends the drag.
			}
			this.start(subject, at, touch);
		};
		const move = (event: PointerEvent) => {
			if (event.pointerId !== pointerId) return;
			const at = { x: event.clientX, y: event.clientY };
			if (this.state) {
				this.over(at);
				return;
			}
			const distance = Math.hypot(at.x - start.x, at.y - start.y);
			if (held) {
				if (distance > HOLD_SLOP_PX) this.stop?.();
			} else if (distance > LIFT_PX) lift(at);
		};
		const up = (event: PointerEvent) => {
			if (event.pointerId !== pointerId) return;
			const dragging = !!this.state;
			this.stop?.();
			if (!dragging) return;
			swallowClick();
			this.finish(true);
		};
		const cancel = () => {
			this.stop?.();
			this.finish(false);
		};
		const key = (event: KeyboardEvent) => {
			if (!this.state) return;
			// Nothing typed in the middle of a drag is meant for a terminal.
			event.preventDefault();
			event.stopPropagation();
			if (event.key !== "Escape") return;
			swallowClick();
			cancel();
		};
		// Nothing pressed in the middle of a drag is meant either, whichever
		// finger it came from.
		const click = (event: Event) => {
			if (!this.state) return;
			event.preventDefault();
			event.stopPropagation();
		};
		const menu = (event: Event) => {
			if (this.state || held) event.preventDefault();
		};
		// A second finger is how a touch says never mind: it has no Escape. It
		// lands wherever it lands, so what it touches must not be pressed.
		const second = (event: PointerEvent) => {
			if (!this.state || event.pointerId === pointerId) return;
			event.preventDefault();
			event.stopPropagation();
			swallowClicksUntilLifted([pointerId, event.pointerId]);
			cancel();
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", cancel);
		window.addEventListener("blur", cancel);
		window.addEventListener("keydown", key, true);
		window.addEventListener("contextmenu", menu);
		window.addEventListener("pointerdown", second, true);
		window.addEventListener("click", click, true);
		this.stop = () => {
			this.stop = null;
			window.clearTimeout(timer);
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", cancel);
			window.removeEventListener("blur", cancel);
			window.removeEventListener("keydown", key, true);
			window.removeEventListener("contextmenu", menu);
			window.removeEventListener("pointerdown", second, true);
			window.removeEventListener("click", click, true);
		};
	}

	/** The layout is going away. */
	dispose(): void {
		this.stop?.();
		this.finish(false);
	}

	private start(subject: MoveSubject, at: { x: number; y: number }, touch: boolean): void {
		const { session, zoomed, t } = this.env();
		if (!session) return;
		this.touch = touch;
		this.point = at;
		navigator.vibrate?.(10);
		this.set({
			subject,
			name: subjectName(subject, t),
			view: { sessionKey: sessionKeyOf(session), windowId: session.activeWindowId, pictured: zoomed },
			over: null,
			dwelling: false,
			goal: null,
			verdict: { ok: false, text: t("move.drag.hint") },
			aim: null,
			touch,
		});
		const scroll = () => {
			this.scrollNearEdge();
			this.frame = requestAnimationFrame(scroll);
		};
		this.frame = requestAnimationFrame(scroll);
		this.over(at);
	}

	private finish(drop: boolean): void {
		const state = this.state;
		if (!state) return;
		cancelAnimationFrame(this.frame);
		this.endDwell();
		this.set(null);
		if (drop && state.verdict.ok && state.goal) void commitMove(state.subject, state.goal);
	}

	private placeGhost(): void {
		const el = this.ghost;
		if (!el) return;
		const { x, y } = this.point;
		const width = el.offsetWidth;
		// Above a finger, which would cover it, and beside a mouse pointer.
		const left = this.touch ? x - width / 2 : x + 14;
		const top = this.touch ? y - 78 : y + 16;
		el.style.transform = `translate(${Math.max(6, Math.min(window.innerWidth - width - 6, left))}px, ${Math.max(4, top)}px)`;
	}

	private over(at: { x: number; y: number }): void {
		this.point = at;
		this.placeGhost();
		this.look();
	}

	/** Read again what is under the pointer: it moved, or the page under it did. */
	look = (): void => {
		const state = this.state;
		if (!state) return;
		const { t, sessions } = this.env();
		const { x, y } = this.point;
		const under = document.elementFromPoint(x, y);
		const over = under?.closest<HTMLElement>("[data-move-over]")?.dataset.moveOver ?? null;
		const viewed = sessions.find((s) => sessionKeyOf(s) === state.view.sessionKey);
		const next: DragState = {
			...state,
			over,
			goal: null,
			aim: null,
			preview: undefined,
			previewBack: undefined,
			hole: undefined,
			caret: undefined,
			verdict: { ok: false, text: t("move.drag.hint") },
		};
		if (viewed) {
			this.aim(next, viewed, over, sessions);
			const { subject } = state;
			if (subject.kind === "block" && blockOf(viewed, subject.blockId)?.windowId === state.view.windowId) {
				next.hole = this.boxes(state.view, viewed)?.rects.get(subject.blockId);
			}
		}
		if (next.goal) next.verdict = judge(state.subject, next.goal, t);
		if (!next.verdict.ok) {
			next.preview = undefined;
			next.previewBack = undefined;
			next.caret = undefined;
		}
		next.dwelling = this.updateDwell(next, sessions);
		if (differs(state, next)) this.set(next);
	};

	private aim(next: DragState, viewed: MoveSession, over: string | null, sessions: MoveSession[]): void {
		const { t } = this.env();
		const { subject } = next;
		const [kind, id] = split(over);
		if (kind === "session") {
			const session = sessions.find((s) => sessionKeyOf(s) === id);
			if (session) next.goal = { kind: "window", session, beforeWindowId: null };
			return;
		}
		if (kind === "new-session") {
			next.goal = { kind: "new-session" };
			return;
		}
		if (kind === "window" || kind === "new-window") {
			if (subject.kind === "window") {
				const before = kind === "window" ? this.windowAfter(viewed) : null;
				next.goal = { kind: "window", session: viewed, beforeWindowId: before };
				next.caret = before;
				return;
			}
			if (kind === "new-window") {
				next.goal = { kind: "window", session: viewed, beforeWindowId: null };
			} else if (id === next.view.windowId && blockOf(viewed, subject.blockId)?.windowId === id) {
				next.verdict = { ok: false, text: t("move.drag.windowHere") };
			} else {
				next.goal = { kind: "edge", session: viewed, windowId: id, side: "right" };
			}
			return;
		}
		this.aimAtStage(next, viewed);
	}

	private aimAtStage(next: DragState, viewed: MoveSession): void {
		const { t } = this.env();
		const boxes = this.boxes(next.view, viewed);
		if (!boxes) return;
		const { rects, size, scale, origin } = boxes;
		const point = { x: (this.point.x - origin.x) / scale, y: (this.point.y - origin.y) / scale };
		const { subject } = next;
		const aim = aimOnStage(point, size, rects, subject.kind === "block" ? subject.blockId : "", scale);
		if (!aim) return;
		if (subject.kind === "window") {
			next.verdict = { ok: false, text: t("move.refuse.windowIntoWindow") };
			return;
		}
		next.aim = aim;
		next.preview = previewOf(aim, rects, size);
		if (aim.kind === "self") {
			next.verdict = { ok: false, text: t("move.drag.own") };
		} else if (aim.kind === "edge") {
			if (next.view.windowId) {
				next.goal = { kind: "edge", session: viewed, windowId: next.view.windowId, side: aim.side };
			}
		} else if (aim.kind === "swap") {
			next.goal = { kind: "swap", session: viewed, blockId: aim.blockId };
			next.previewBack = rects.get(subject.blockId);
		} else {
			next.goal = { kind: "beside", session: viewed, blockId: aim.blockId, side: aim.side };
		}
	}

	/** The blocks on the stage, in the stage's own pixels. */
	private boxes(view: DragView, viewed: MoveSession) {
		const { stage } = this.env();
		if (!stage) return null;
		const at = stage.getBoundingClientRect();
		const scale = at.width / stage.offsetWidth || 1;
		const size = { width: stage.offsetWidth, height: stage.offsetHeight };
		const rects = new Map<string, Rect>();
		if (view.pictured) {
			for (const [id, r] of areasOf(viewed, view.windowId)) {
				rects.set(id, {
					x: r.x * size.width,
					y: r.y * size.height,
					width: r.width * size.width,
					height: r.height * size.height,
				});
			}
		} else {
			for (const [id, r] of paneRects(stage)) rects.set(id, r);
		}
		return { rects, size, scale, origin: { x: at.left, y: at.top } };
	}

	/** The window a dragged one would go before, from where the pointer is in the row. */
	private windowAfter(viewed: MoveSession): string | null {
		for (const w of windowsOf(viewed)) {
			const el = this.env().root?.querySelector<HTMLElement>(`[data-move-over="window ${CSS.escape(w.id)}"]`);
			const r = el?.getBoundingClientRect();
			if (r && this.point.x < r.left + r.width / 2) return w.id;
		}
		return null;
	}

	private updateDwell(next: DragState, sessions: MoveSession[]): boolean {
		const { t } = this.env();
		const [kind, id] = split(next.over);
		const opens =
			kind === "window" && next.subject.kind === "block"
				? next.view.windowId !== id
				: kind === "session"
					? next.view.sessionKey !== id &&
						!refusal(next.subject.session, sessions.find((s) => sessionKeyOf(s) === id) ?? next.subject.session, t)
					: false;
		const key = opens ? (next.over ?? "") : "";
		if (key === (this.dwell?.key ?? "")) return opens;
		this.endDwell();
		if (opens) this.dwell = { key, timer: window.setTimeout(() => this.open(kind, id), DWELL_MS) };
		return opens;
	}

	private endDwell(): void {
		if (this.dwell) window.clearTimeout(this.dwell.timer);
		this.dwell = null;
	}

	private open(kind: string, id: string): void {
		const state = this.state;
		const { session, sessions, zoomed } = this.env();
		this.dwell = null;
		if (!state) return;
		const sessionKey = kind === "session" ? id : state.view.sessionKey;
		const viewed = sessions.find((s) => sessionKeyOf(s) === sessionKey);
		if (!viewed) return;
		const windowId = kind === "session" ? viewed.activeWindowId : id;
		const onScreen = !!session && sessionKeyOf(session) === sessionKey && session.activeWindowId === windowId;
		this.set({ ...state, view: { sessionKey, windowId, pictured: zoomed || !onScreen }, dwelling: false });
		// Once what was opened is drawn, the pointer is over something else.
		requestAnimationFrame(this.look);
	}

	private scrollNearEdge(): void {
		const { root } = this.env();
		const { x, y } = this.point;
		for (const el of root?.querySelectorAll<HTMLElement>("[data-move-scroll]") ?? []) {
			const r = el.getBoundingClientRect();
			if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
			const along = el.dataset.moveScroll === "x";
			const [from, to, at] = along ? [r.left, r.right, x] : [r.top, r.bottom, y];
			const by = at < from + SCROLL_EDGE_PX ? -8 : at > to - SCROLL_EDGE_PX ? 8 : 0;
			if (!by) continue;
			const was = along ? el.scrollLeft : el.scrollTop;
			el.scrollBy(along ? { left: by } : { top: by });
			if ((along ? el.scrollLeft : el.scrollTop) !== was) this.look();
		}
	}
}

/** `window <id>`, `session <key>`, `new-window`, `new-session`. */
function split(over: string | null): [string, string] {
	const at = over?.indexOf(" ") ?? -1;
	return at < 0 ? [over ?? "", ""] : [(over as string).slice(0, at), (over as string).slice(at + 1)];
}

function differs(a: DragState, b: DragState): boolean {
	const shown = (s: DragState) =>
		JSON.stringify([s.view, s.over, s.dwelling, s.verdict, s.aim, s.preview, s.previewBack, s.hole, s.caret]);
	return shown(a) !== shown(b);
}

/** Where each pane is on the stage, in the stage's own pixels. */
export function paneRects(stage: HTMLElement): Map<string, Rect> {
	const at = stage.getBoundingClientRect();
	const scale = at.width / stage.offsetWidth || 1;
	const out = new Map<string, Rect>();
	for (const el of stage.querySelectorAll<HTMLElement>("[data-block-id]")) {
		const r = el.getBoundingClientRect();
		out.set(el.dataset.blockId as string, {
			x: (r.left - at.left) / scale,
			y: (r.top - at.top) / scale,
			width: r.width / scale,
			height: r.height / scale,
		});
	}
	return out;
}

/**
 * Clicks are swallowed until every one of these pointers has lifted: a finger
 * can rest for seconds before the click it makes on lifting. Bounded, in case
 * a lift is never reported.
 */
function swallowClicksUntilLifted(ids: number[]): void {
	const down = new Set(ids);
	const swallow = (e: Event) => {
		e.preventDefault();
		e.stopPropagation();
	};
	const release = () => {
		window.clearTimeout(limit);
		window.removeEventListener("pointerup", lifted, true);
		window.removeEventListener("pointercancel", lifted, true);
		window.setTimeout(() => window.removeEventListener("click", swallow, true), 80);
	};
	const lifted = (e: PointerEvent) => {
		if (down.delete(e.pointerId) && down.size === 0) release();
	};
	const limit = window.setTimeout(release, 10_000);
	window.addEventListener("click", swallow, true);
	window.addEventListener("pointerup", lifted, true);
	window.addEventListener("pointercancel", lifted, true);
}

/** The click a pointer makes on lifting would press whatever it was dropped on. */
export function swallowClick(): void {
	const swallow = (e: Event) => {
		e.preventDefault();
		e.stopPropagation();
	};
	window.addEventListener("click", swallow, { capture: true, once: true });
	window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 80);
}
