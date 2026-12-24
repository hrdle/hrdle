import type { CursorText } from "../components/pane-term";
import type { CellGrid } from "../../../shared/cell-grid";
import type { CellMetrics } from "./atlas";
import { GlView, onGlRevived, reportGlFailure, sharedGl } from "./gl";
import type { CursorMode, Selection, ViewState } from "./instances";
import { encodeKey } from "./keys";
import { gridFor, watchGrid } from "./registry";
import { currentTone } from "../utils/terminal-tone";
import { ColorResolver, type TerminalTheme } from "./theme";
import { wordAt } from "./words";

type Disposable = { dispose(): void };
type Listener<T> = (v: T) => void;
/** What one step of a mouse selection takes. */
type Unit = "cell" | "word" | "row";

/** The field under the pointer while the browser's menu is open, in pixels a side. */
const MENU_FIELD = 20;
const ENDS_MENU = ["keydown", "mousedown", "mousemove"] as const;

export interface CellTermOptions {
	fontSize: number;
	fontFamily: string;
	theme: { background: string; foreground: string; selectionBackground?: string } & Record<string, string | undefined>;
	minimumContrastRatio?: number;
}

let measureCtx: OffscreenCanvasRenderingContext2D | null = null;
const ANSI_KEYS = [
	"black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
	"brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

/** `rgba(r, g, b, a)` or `#rrggbb` as the shader's [r, g, b, a], each 0..1. */
function parseSelection(css: string | undefined): [number, number, number, number] {
	const m = css?.match(/rgba?\(([^)]+)\)/);
	if (m) {
		const [r, g, b, a] = m[1].split(",").map((v) => Number.parseFloat(v));
		return [r / 255, g / 255, b / 255, Number.isFinite(a) ? a : 1];
	}
	return [0.23, 0.51, 0.96, 0.4];
}

/**
 * The part of xterm.js's API that Terminal.tsx uses, drawn from the page's
 * cell grid for one block instead of from an escape-sequence parser. The DOM
 * keeps xterm's class names (`.xterm-screen`, `.xterm-helper-textarea`) and
 * the private `_core` cell dimensions, because the touch, selection and fit
 * code reads them.
 */
export class CellTerm {
	cols = 80;
	rows = 24;
	element: HTMLElement | null = null;
	textarea: HTMLTextAreaElement | null = null;
	readonly buffer = { active: { viewportY: 0 } };
	readonly _core = { _renderService: { dimensions: { css: { cell: { width: 0, height: 0 } } }, clear() {} } };
	readonly options: CellTermOptions & { scrollback: number };
	/** Called when the cell size changes on its own (a font arriving, another screen's DPR), so the owner refits. */
	onMetricsChange: (() => void) | null = null;

	private blockId: string | null = null;
	private screen: HTMLDivElement | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private view: GlView | null = null;
	private metrics: CellMetrics | null = null;
	private colors: ColorResolver;
	private selectionColor: [number, number, number, number];
	private selection: Selection | null = null;
	/** What the selection grows from: where the mouse was pressed. */
	private anchor: Selection | null = null;
	private focused = false;
	private unwatch: (() => void) | null = null;
	private keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
	private dataListeners = new Set<Listener<string>>();
	private compositionListeners = new Set<Listener<string>>();
	private selectionListeners = new Set<Listener<void>>();
	private resizeListeners = new Set<Listener<{ cols: number; rows: number }>>();
	private cleanups: Array<() => void> = [];
	private disposed = false;
	private composing = false;
	private readonly isMac = /Mac|iPhone|iPad/.test(navigator.platform);

	constructor(options: CellTermOptions) {
		const self = this;
		const opts = { ...options, scrollback: 0 };
		// Assigning fontSize, theme or the contrast ratio redraws, as it does in xterm.js.
		this.options = new Proxy(opts, {
			set(target, prop, value) {
				(target as Record<string | symbol, unknown>)[prop] = value;
				if (prop === "fontSize") self.remeasure();
				if (prop === "theme" || prop === "minimumContrastRatio") self.retheme();
				return true;
			},
		});
		this.colors = this.makeColors();
		this.selectionColor = parseSelection(options.theme.selectionBackground);
	}

	private makeColors(): ColorResolver {
		const t = this.options.theme;
		const ansi: TerminalTheme["ansi"] = {};
		for (const k of ANSI_KEYS) if (t[k]) ansi[k] = t[k];
		const tone = currentTone();
		return new ColorResolver({
			background: t.background,
			foreground: t.foreground,
			ansi,
			// The toned looks hold contrast too, without light mode's turning.
			light: !tone && (this.options.minimumContrastRatio ?? 1) > 1,
			tone,
		});
	}

	private retheme(): void {
		this.colors = this.makeColors();
		this.selectionColor = parseSelection(this.options.theme.selectionBackground);
		if (this.screen) this.screen.style.backgroundColor = this.options.theme.background;
		this.invalidate();
	}

	loadAddon(addon: { activate(term: unknown): void }): void {
		addon.activate(this);
	}

	open(container: HTMLElement): void {
		const el = document.createElement("div");
		el.className = "xterm cellwire";
		// No size of its own, as xterm.js: the pane puts it at the end away from the keyboard.
		el.style.cssText = "position:relative;overflow:hidden;";
		const screen = document.createElement("div");
		screen.className = "xterm-screen";
		screen.style.cssText = `position:relative;background:${this.options.theme.background};`;
		const ta = document.createElement("textarea");
		ta.className = "xterm-helper-textarea";
		ta.setAttribute("aria-label", "Terminal input");
		ta.setAttribute("autocorrect", "off");
		ta.setAttribute("autocapitalize", "off");
		ta.setAttribute("spellcheck", "false");
		ta.tabIndex = 0;
		ta.style.cssText = "position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;padding:0;border:0;resize:none;overflow:hidden;white-space:nowrap;z-index:-5;";
		el.append(screen, ta);
		container.appendChild(el);
		this.element = el;
		this.screen = screen;
		this.textarea = ta;
		this.bindInput(ta);
		this.bindMouse(screen);
		this.remeasure();
		// A canvas never asks for a web font, so until something does, text is
		// drawn and measured in a fallback; once it arrives, both are redone.
		const family = this.options.fontFamily;
		void Promise.all(
			["", "bold ", "italic ", "italic bold "].map((v) => document.fonts?.load(`${v}${this.options.fontSize}px ${family}`, "W")),
		).then(() => {
			if (this.disposed) return;
			this.remeasure();
			this.clearTextureAtlas();
		}, () => {});
		// Later loads are pieces of a font split by unicode-range: only the
		// glyphs drawn while their piece was missing need drawing again.
		const pieceLoaded = () => {
			this.remeasure();
			sharedGl()?.redrawProvisional();
		};
		document.fonts?.addEventListener?.("loadingdone", pieceLoaded);
		this.cleanups.push(() => document.fonts?.removeEventListener?.("loadingdone", pieceLoaded));
		this.watchDpr();
		this.cleanups.push(onGlRevived(() => this.mountView()));
		this.mountView();
	}

	/** Draws the cells of this block from now on. */
	attach(blockId: string): void {
		if (this.blockId === blockId) return;
		this.unwatch?.();
		this.blockId = blockId;
		this.selection = null;
		this.anchor = null;
		this.unwatch = watchGrid(blockId, () => this.requestRender());
		this.invalidate();
	}

	/** The cursor's row, either side of it. Null while the pane is scrolled away from it. */
	cursorText(): CursorText | null {
		const g = this.grid();
		if (!g || g.offset > 0 || g.cursor.y >= g.rows) return null;
		const row = g.cursor.y * g.cols;
		const text = (from: number, to: number) => {
			let s = "";
			for (let x = from; x < to; x++) s += g.cellText(row + x);
			return s;
		};
		return { before: text(0, g.cursor.x), after: text(g.cursor.x, g.cols) };
	}

	/**
	 * The cursor's cell in client pixels, for drawing over it (a word being
	 * composed). Measured from the canvas, which is what the cells are drawn on.
	 */
	cursorBox(): { left: number; top: number; width: number; height: number; right: number } | null {
		const g = this.grid();
		if (!g || !this.canvas || g.cols <= 0 || g.rows <= 0) return null;
		const r = this.canvas.getBoundingClientRect();
		const w = r.width / g.cols;
		const h = r.height / g.rows;
		return { left: r.left + g.cursor.x * w, top: r.top + g.cursor.y * h, width: w, height: h, right: r.right };
	}

	/** Calls back on each frame of this block's cells. */
	onFrame(fn: () => void): { dispose(): void } {
		const id = this.blockId;
		if (!id) return { dispose() {} };
		const unwatch = watchGrid(id, fn);
		return { dispose: unwatch };
	}

	private grid(): CellGrid | null {
		return this.blockId ? gridFor(this.blockId) : null;
	}

	private state = (): ViewState => {
		const grid = this.grid() as CellGrid;
		const cursor: CursorMode = this.focused ? "block" : "outline";
		return { grid, colors: this.colors, selection: this.selection, selectionColor: this.selectionColor, cursor };
	};

	private watchDpr(): void {
		let mq: MediaQueryList | null = null;
		const listen = () => {
			mq?.removeEventListener("change", onChange);
			mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
			mq.addEventListener("change", onChange);
		};
		const onChange = () => {
			listen();
			this.remeasure();
		};
		listen();
		this.cleanups.push(() => mq?.removeEventListener("change", onChange));
	}

	/** Cell size the way xterm.js measures it, so a pane gets the same cols and rows under either renderer. */
	private remeasure(): void {
		if (!this.element) return;
		measureCtx ??= new OffscreenCanvas(1, 1).getContext("2d") as OffscreenCanvasRenderingContext2D;
		measureCtx.font = `${this.options.fontSize}px ${this.options.fontFamily}`;
		const t = measureCtx.measureText("W");
		const w = t.width;
		const h = t.fontBoundingBoxAscent + t.fontBoundingBoxDescent;
		const dpr = window.devicePixelRatio || 1;
		const cellW = Math.max(1, Math.floor(w * dpr));
		const cellH = Math.max(1, Math.ceil(h * dpr));
		const family = this.options.fontFamily;
		const next: CellMetrics = { cellW, cellH, fontPx: this.options.fontSize * dpr, family };
		const m = this.metrics;
		if (m && m.cellW === next.cellW && m.cellH === next.cellH && m.fontPx === next.fontPx) return;
		this.metrics = next;
		this._core._renderService.dimensions.css.cell.width = cellW / dpr;
		this._core._renderService.dimensions.css.cell.height = cellH / dpr;
		this.layoutScreen();
		this.mountView();
		if (m) this.onMetricsChange?.();
	}

	private layoutScreen(): void {
		if (!this.screen || !this.metrics) return;
		const { width, height } = this._core._renderService.dimensions.css.cell;
		this.screen.style.width = `${this.cols * width}px`;
		this.screen.style.height = `${this.rows * height}px`;
		if (this.canvas) {
			// The canvas follows the grid's size, not the requested one, until a frame of the new size arrives.
			const g = this.grid();
			const cols = g && g.cols > 0 ? g.cols : this.cols;
			const rows = g && g.rows > 0 ? g.rows : this.rows;
			this.canvas.style.width = `${cols * width}px`;
			this.canvas.style.height = `${rows * height}px`;
		}
	}

	private mountView(): void {
		const gl = sharedGl();
		if (this.disposed || !this.screen || !this.metrics || !gl) return;
		this.view?.destroy();
		// One canvas throughout: a pinch changes the font size with its fingers on
		// it, and a touch whose element leaves the page is not heard from again.
		if (!this.canvas) {
			this.canvas = document.createElement("canvas");
			this.canvas.style.cssText = "position:absolute;left:0;top:0;display:block;";
			this.screen.prepend(this.canvas);
		}
		try {
			this.view = new GlView(gl, this.canvas, this.metrics, this.state);
		} catch (err) {
			this.view = null;
			reportGlFailure("a terminal could not be set up", err);
			return;
		}
		this.layoutScreen();
		this.invalidate();
	}

	private invalidate(): void {
		if (this.view) this.view.invalid = true;
		this.requestRender();
	}

	private requestRender(): void {
		if (!this.view || !this.blockId) return;
		sharedGl()?.requestRender();
		this.afterFrame();
	}

	/** The canvas's CSS size follows the grid it was drawn from. */
	private afterFrame(): void {
		const g = this.grid();
		if (!g || !this.canvas || !this.metrics) return;
		const { width, height } = this._core._renderService.dimensions.css.cell;
		const w = `${g.cols * width}px`;
		const h = `${g.rows * height}px`;
		if (this.canvas.style.width !== w) this.canvas.style.width = w;
		if (this.canvas.style.height !== h) this.canvas.style.height = h;
	}

	resize(cols: number, rows: number): void {
		if (cols === this.cols && rows === this.rows) return;
		this.cols = cols;
		this.rows = rows;
		this.layoutScreen();
		for (const fn of this.resizeListeners) fn({ cols, rows });
	}

	onResize(fn: Listener<{ cols: number; rows: number }>): Disposable {
		this.resizeListeners.add(fn);
		return { dispose: () => this.resizeListeners.delete(fn) };
	}

	// --- input -----------------------------------------------------------

	attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean): void {
		this.keyHandler = fn;
	}

	onData(fn: Listener<string>): Disposable {
		this.dataListeners.add(fn);
		return { dispose: () => this.dataListeners.delete(fn) };
	}

	/** The word the field's own IME is composing, and an empty one once it is done. */
	onComposition(fn: Listener<string>): Disposable {
		this.compositionListeners.add(fn);
		return { dispose: () => this.compositionListeners.delete(fn) };
	}

	/** The system puts the IME's candidates beside the field. */
	private fieldToCursor(): void {
		const g = this.grid();
		if (!g || !this.textarea) return;
		const { width, height } = this._core._renderService.dimensions.css.cell;
		this.textarea.style.left = `${g.cursor.x * width}px`;
		this.textarea.style.top = `${g.cursor.y * height}px`;
		this.textarea.style.height = `${height}px`;
	}

	private emit(data: string): void {
		if (!data) return;
		this.clearSelection();
		for (const fn of this.dataListeners) fn(data);
	}

	private bindInput(ta: HTMLTextAreaElement): void {
		const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
			ta.addEventListener(type, fn);
			this.cleanups.push(() => ta.removeEventListener(type, fn));
		};
		on("keydown", (e) => {
			if (this.keyHandler && this.keyHandler(e) === false) return;
			if (e.isComposing || e.keyCode === 229 || this.composing) return;
			const encoded = encodeKey(e, this.isMac);
			let data = encoded;
			if (data === null && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !(e.altKey && this.isMac)) data = e.key;
			if (data === null) return;
			e.preventDefault();
			e.stopPropagation();
			this.emit(data);
		});
		on("compositionstart", () => {
			this.composing = true;
			this.fieldToCursor();
		});
		on("compositionupdate", (e) => {
			for (const fn of this.compositionListeners) fn(e.data);
		});
		on("compositionend", (e) => {
			this.composing = false;
			for (const fn of this.compositionListeners) fn("");
			this.emit(e.data);
			ta.value = "";
		});
		on("input", (e) => {
			const ev = e as InputEvent;
			if (this.composing || ev.isComposing) return;
			// Soft keyboards report a key as 229 and deliver the text here.
			if (ev.inputType === "insertText" && ev.data) this.emit(ev.data);
			else if (ev.inputType === "insertLineBreak") this.emit("\r");
			else if (ev.inputType === "deleteContentBackward") this.emit("\x7f");
			ta.value = "";
		});
		on("paste", (e) => {
			const text = e.clipboardData?.getData("text/plain");
			e.preventDefault();
			e.stopPropagation();
			if (text) this.paste(text);
		});
		on("focus", () => {
			this.focused = true;
			this.requestRender();
		});
		on("blur", () => {
			this.focused = false;
			this.requestRender();
		});
	}

	/** As xterm.js pastes: line ends as CR, wrapped in bracketed-paste markers when the pane asked for them. */
	paste(text: string): void {
		const body = text.replace(/\r?\n/g, "\r");
		this.emit(this.grid()?.bracketedPaste ? `\x1b[200~${body}\x1b[201~` : body);
	}

	focus(): void {
		this.textarea?.focus({ preventScroll: true });
	}

	// --- selection -------------------------------------------------------

	private cellAt(clientX: number, clientY: number): number | null {
		const g = this.grid();
		if (!g || !this.screen || g.cols === 0) return null;
		const { width, height } = this._core._renderService.dimensions.css.cell;
		const rect = this.screen.getBoundingClientRect();
		const x = Math.max(0, Math.min(g.cols - 1, Math.floor((clientX - rect.left) / width)));
		const y = Math.max(0, Math.min(g.rows - 1, Math.floor((clientY - rect.top) / height)));
		return y * g.cols + x;
	}

	/** The cells a press at `at` takes: the cell, the word around it, or its row. */
	private unitAt(at: number, unit: Unit): Selection {
		const g = this.grid();
		if (!g || unit === "cell") return { start: at, end: at + 1 };
		const row = at - (at % g.cols);
		if (unit === "row") return { start: row, end: row + g.cols };
		const word = wordAt(g.cols, at - row, (x) => g.cellText(row + x));
		return { start: row + word.start, end: row + word.end };
	}

	private bindMouse(screen: HTMLElement): void {
		let unit: Unit = "cell";
		let held = false;
		let changed = false;
		const reach = (to: Selection) => {
			const from = this.anchor;
			if (from && this.moveSelection(Math.min(from.start, to.start), Math.max(from.end, to.end))) changed = true;
		};
		const move = (e: MouseEvent) => {
			if (!held) return;
			// Let go outside the window, where nothing says so.
			if ((e.buttons & 1) === 0) {
				up();
				return;
			}
			const at = this.cellAt(e.clientX, e.clientY);
			if (at !== null) reach(this.unitAt(at, unit));
		};
		const up = () => {
			held = false;
			window.removeEventListener("mousemove", move);
			window.removeEventListener("mouseup", up);
			// Told once, on release, as xterm.js does: the listener copies.
			if (changed) for (const fn of this.selectionListeners) fn();
			changed = false;
		};
		const down = (e: MouseEvent) => {
			if (e.button !== 0) return;
			// The press's own default comes after this and would take the focus to
			// the page, a canvas holding none.
			e.preventDefault();
			this.focus();
			const at = this.cellAt(e.clientX, e.clientY);
			if (at === null) return;
			held = true;
			window.addEventListener("mousemove", move);
			window.addEventListener("mouseup", up);
			if (e.shiftKey && this.anchor) {
				unit = "cell";
				reach(this.unitAt(at, unit));
				return;
			}
			if (this.selection) this.clearSelection();
			unit = e.detail === 2 ? "word" : e.detail === 3 ? "row" : "cell";
			this.anchor = this.unitAt(at, unit);
			// A press alone selects nothing; a second and a third one do.
			if (unit !== "cell") reach(this.anchor);
		};
		const menu = (e: MouseEvent) => {
			if ((e as PointerEvent).pointerType === "touch") return;
			const at = this.cellAt(e.clientX, e.clientY);
			const s = this.selection;
			// On a Mac a right click takes the word under it, as elsewhere there.
			if (this.isMac && at !== null && !(s && at >= s.start && at < s.end) && this.grid()?.cellText(at) !== " ") {
				const word = this.unitAt(at, "word");
				this.anchor = word;
				this.setSelection(word.start, word.end);
			}
			this.offerCopy(e);
		};
		screen.addEventListener("mousedown", down);
		screen.addEventListener("contextmenu", menu);
		this.cleanups.push(() => {
			screen.removeEventListener("mousedown", down);
			screen.removeEventListener("contextmenu", menu);
			changed = false;
			up();
		});
	}

	/**
	 * Puts the field, holding the selection, under the pointer, so that the
	 * browser's own menu offers Copy and Paste as over any text. It goes back
	 * at the next key or press, or once the pointer has left it.
	 */
	private offerCopy(e: MouseEvent): void {
		const ta = this.textarea;
		const el = this.element;
		if (!ta || !el) return;
		const box = el.getBoundingClientRect();
		const { left, top, width, height, zIndex } = ta.style;
		const half = MENU_FIELD / 2;
		Object.assign(ta.style, {
			left: `${e.clientX - box.left - half}px`,
			top: `${e.clientY - box.top - half}px`,
			width: `${MENU_FIELD}px`,
			height: `${MENU_FIELD}px`,
			zIndex: "1000",
		});
		this.focus();
		ta.value = this.getSelection();
		ta.select();
		const back = (ev: Event) => {
			// A hand is never quite still between the press and the menu.
			if (ev.type === "mousemove" && Math.hypot((ev as MouseEvent).clientX - e.clientX, (ev as MouseEvent).clientY - e.clientY) < half) return;
			for (const t of ENDS_MENU) window.removeEventListener(t, back, true);
			Object.assign(ta.style, { left, top, width, height, zIndex });
			ta.value = "";
			// The press that ends it was aimed at the cells the field lay over.
			if (ev.type === "mousedown" && ev.target === ta && (ev as MouseEvent).button === 0) {
				ev.preventDefault();
				ev.stopPropagation();
				this.screen?.dispatchEvent(new MouseEvent("mousedown", ev as MouseEvent));
			}
		};
		for (const t of ENDS_MENU) window.addEventListener(t, back, true);
	}

	private moveSelection(start: number, end: number): boolean {
		const s = this.selection;
		if (s && s.start === start && s.end === end) return false;
		this.selection = end > start ? { start, end } : null;
		this.requestRender();
		return true;
	}

	private setSelection(start: number, end: number): void {
		if (!this.moveSelection(start, end)) return;
		for (const fn of this.selectionListeners) fn();
	}

	/** xterm.js's `select(column, row, length)`; a negative length is not used here. */
	select(column: number, row: number, length: number): void {
		const g = this.grid();
		if (!g || g.cols === 0) return;
		const start = row * g.cols + column;
		this.setSelection(start, Math.min(g.cols * g.rows, start + Math.max(0, length)));
	}

	clearSelection(): void {
		if (!this.selection) return;
		this.selection = null;
		this.anchor = null;
		this.requestRender();
		for (const fn of this.selectionListeners) fn();
	}

	getSelection(): string {
		const g = this.grid();
		const s = this.selection;
		if (!g || !s || g.cols === 0) return "";
		const from = { x: s.start % g.cols, y: Math.floor(s.start / g.cols) };
		const last = s.end - 1;
		return g.textRange(from, { x: last % g.cols, y: Math.floor(last / g.cols) });
	}

	getSelectionPosition(): { start: { x: number; y: number }; end: { x: number; y: number } } | undefined {
		const g = this.grid();
		const s = this.selection;
		if (!g || !s || g.cols === 0) return undefined;
		const last = s.end - 1;
		return { start: { x: s.start % g.cols, y: Math.floor(s.start / g.cols) }, end: { x: last % g.cols, y: Math.floor(last / g.cols) } };
	}

	onSelectionChange(fn: Listener<void>): Disposable {
		this.selectionListeners.add(fn);
		return { dispose: () => this.selectionListeners.delete(fn) };
	}

	// --- xterm.js calls that have nothing to do here ----------------------

	refresh(): void {
		this.invalidate();
	}

	clearTextureAtlas(): void {
		sharedGl()?.clearAtlases();
		this.invalidate();
	}

	clear(): void {}
	reset(): void {
		this.clearSelection();
	}

	dispose(): void {
		this.disposed = true;
		this.unwatch?.();
		this.view?.destroy();
		for (const c of this.cleanups) c();
		this.element?.remove();
		this.dataListeners.clear();
		this.selectionListeners.clear();
		this.resizeListeners.clear();
	}
}
