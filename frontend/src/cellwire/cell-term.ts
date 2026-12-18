import type { CellGrid } from "../../../shared/cell-grid";
import type { CellMetrics } from "./atlas";
import { Canvas2DView } from "./canvas2d";
import { CellwireGl, GlView } from "./gl";
import { CellwireGpu, GpuView } from "./gpu";
import type { CursorMode, Selection, ViewState } from "./instances";
import { encodeKey } from "./keys";
import { gridFor, watchGrid } from "./registry";
import { ColorResolver, type TerminalTheme } from "./theme";

type Disposable = { dispose(): void };
type Listener<T> = (v: T) => void;

export interface CellTermOptions {
	fontSize: number;
	fontFamily: string;
	theme: { background: string; foreground: string; selectionBackground?: string } & Record<string, string | undefined>;
	minimumContrastRatio?: number;
}

let measureCtx: OffscreenCanvasRenderingContext2D | null = null;
type Engine = { kind: "webgpu"; gpu: CellwireGpu } | { kind: "webgl"; gl: CellwireGl } | { kind: "canvas2d" };
type EngineKind = Engine["kind"];

let engineProbe: Promise<Engine> | null = null;
let engine: Engine | undefined;

/** Which engines to try, in order. `?cellgl=` names one for measuring. */
function engineOrder(): EngineKind[] {
	const forced = new URLSearchParams(window.location.search).get("cellgl");
	if (forced === "webgpu" || forced === "webgl" || forced === "canvas2d") return [forced];
	return ["webgpu", "webgl"];
}

/** One probe for the page: a device per terminal would run the self-test once per pane. */
function probeEngine(): Promise<Engine> {
	engineProbe ??= (async (): Promise<Engine> => {
		for (const kind of engineOrder()) {
			if (kind === "webgpu") {
				const gpu = await CellwireGpu.create();
				if (gpu) return { kind, gpu };
			} else if (kind === "webgl") {
				const gl = CellwireGl.create();
				if (gl) return { kind, gl };
			}
		}
		return { kind: "canvas2d" };
	})().then((e) => {
		engine = e;
		console.log(`[cellwire] renderer: ${e.kind}`);
		return e;
	});
	return engineProbe;
}

function live(e: Engine | undefined): Engine {
	if (e?.kind === "webgpu" && !e.gpu.lost) return e;
	if (e?.kind === "webgl" && !e.gl.lost) return e;
	return { kind: "canvas2d" };
}

/** Which renderer cell terminals draw with on this page, once known. */
export function cellRendererKind(): EngineKind | null {
	return engine === undefined ? null : live(engine).kind;
}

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
	readonly unicode = { activeVersion: "11" };
	readonly parser = { registerOscHandler: () => ({ dispose() {} }) };
	readonly _core = { _renderService: { dimensions: { css: { cell: { width: 0, height: 0 } } }, clear() {} } };
	readonly options: CellTermOptions & { scrollback: number };
	/** Called when the cell size changes on its own (a font arriving, another screen's DPR), so the owner refits. */
	onMetricsChange: (() => void) | null = null;

	private blockId: string | null = null;
	private screen: HTMLDivElement | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private view: GpuView | GlView | Canvas2DView | null = null;
	private metrics: CellMetrics | null = null;
	private colors: ColorResolver;
	private selectionColor: [number, number, number, number];
	private selection: Selection | null = null;
	private focused = false;
	private unwatch: (() => void) | null = null;
	private keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
	private dataListeners = new Set<Listener<string>>();
	private selectionListeners = new Set<Listener<void>>();
	private cleanups: Array<() => void> = [];
	private disposed = false;
	private composing = false;
	private renderScheduled = false;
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
		return new ColorResolver({
			background: t.background,
			foreground: t.foreground,
			ansi,
			light: (this.options.minimumContrastRatio ?? 1) > 1,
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
		el.style.cssText = "position:relative;width:100%;height:100%;overflow:hidden;";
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
			const e = live(engine);
			if (this.view instanceof GpuView && e.kind === "webgpu") e.gpu.redrawProvisional();
			else if (this.view instanceof GlView && e.kind === "webgl") e.gl.redrawProvisional();
			else this.invalidate();
		};
		document.fonts?.addEventListener?.("loadingdone", pieceLoaded);
		this.cleanups.push(() => document.fonts?.removeEventListener?.("loadingdone", pieceLoaded));
		this.watchDpr();
		void probeEngine().then(() => this.mountView());
	}

	/** Draws the cells of this block from now on. */
	attach(blockId: string): void {
		if (this.blockId === blockId) return;
		this.unwatch?.();
		this.blockId = blockId;
		this.selection = null;
		this.unwatch = watchGrid(blockId, () => this.requestRender());
		this.invalidate();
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
		if (this.disposed || !this.screen || !this.metrics || engine === undefined) return;
		this.view?.destroy();
		this.canvas?.remove();
		const canvas = document.createElement("canvas");
		canvas.style.cssText = "position:absolute;left:0;top:0;display:block;";
		this.screen.prepend(canvas);
		this.canvas = canvas;
		const e = live(engine);
		this.view =
			e.kind === "webgpu"
				? new GpuView(e.gpu, canvas, this.metrics, this.state)
				: e.kind === "webgl"
					? new GlView(e.gl, canvas, this.metrics, this.state)
					: new Canvas2DView(canvas, this.metrics, this.state);
		this.layoutScreen();
		this.invalidate();
	}

	private invalidate(): void {
		if (this.view) this.view.invalid = true;
		this.requestRender();
	}

	private requestRender(): void {
		if (!this.view || !this.blockId) return;
		if (this.view instanceof GpuView || this.view instanceof GlView) {
			const e = live(engine);
			if (e.kind === "canvas2d") {
				this.mountView();
				return;
			}
			if (e.kind === "webgpu") e.gpu.requestRender();
			else e.gl.requestRender();
			this.afterFrame();
			return;
		}
		if (this.renderScheduled) return;
		this.renderScheduled = true;
		requestAnimationFrame(() => {
			this.renderScheduled = false;
			(this.view as Canvas2DView | null)?.render();
			this.afterFrame();
		});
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
	}

	// --- input -----------------------------------------------------------

	attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean): void {
		this.keyHandler = fn;
	}

	onData(fn: Listener<string>): Disposable {
		this.dataListeners.add(fn);
		return { dispose: () => this.dataListeners.delete(fn) };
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
		});
		on("compositionend", (e) => {
			this.composing = false;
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

	private bindMouse(screen: HTMLElement): void {
		let anchor: number | null = null;
		const move = (e: MouseEvent) => {
			if (anchor === null) return;
			const at = this.cellAt(e.clientX, e.clientY);
			if (at === null) return;
			this.setSelection(Math.min(anchor, at), Math.max(anchor, at) + 1);
		};
		const up = () => {
			anchor = null;
			window.removeEventListener("mousemove", move);
			window.removeEventListener("mouseup", up);
		};
		const down = (e: MouseEvent) => {
			if (e.button !== 0) return;
			this.focus();
			const at = this.cellAt(e.clientX, e.clientY);
			if (at === null) return;
			anchor = at;
			if (this.selection) this.clearSelection();
			window.addEventListener("mousemove", move);
			window.addEventListener("mouseup", up);
		};
		screen.addEventListener("mousedown", down);
		this.cleanups.push(() => {
			screen.removeEventListener("mousedown", down);
			up();
		});
	}

	private setSelection(start: number, end: number): void {
		const s = this.selection;
		if (s && s.start === start && s.end === end) return;
		this.selection = end > start ? { start, end } : null;
		this.requestRender();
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

	/** The page draws cells, never escape sequences; viewports arrive through the registry. */
	write(_data: string, cb?: () => void): void {
		cb?.();
	}

	refresh(): void {
		this.invalidate();
	}

	clearTextureAtlas(): void {
		const e = live(engine);
		if (e.kind === "webgpu") e.gpu.clearAtlases();
		else if (e.kind === "webgl") e.gl.clearAtlases();
		this.invalidate();
	}

	scrollToBottom(): void {}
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
	}
}
