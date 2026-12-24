import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePhoneLandscape } from "../hooks/usePhoneLandscape";
import { useDashboardSide } from "../utils/dashboard-side";
import { isTouchDevice } from "../utils/touch-device";
import { useDockedKeyboardHost } from "./docked-host";
import { DockedSlot } from "./DockedSlot";
import type { Field } from "./field";
import { acceptsFieldKeyboard, enterAction } from "./field-choice";
import { besideRoom, clearRootRoom, layerRoom, padBy, revealCaret, roomFor, setRootRoom } from "./field-room";
import { fieldTarget } from "./key-target";
import { isKeyboardHandle, notifyKeyboardBox } from "./on-screen";
import { KEYBOARD_BASE_WIDTH, PHONE_KEYBOARD_HEIGHT, KEYBOARD_SIZES, setKeyboardSpot, useKeyboardSize, useKeyboardSpot } from "./placement";
import { useSwipeAway } from "./put-away";
import { useSoftKeyboard } from "./setting";
import { OwnKeyboardReturn, SoftKeyboard } from "./SoftKeyboard";

export function takesFieldKeyboard(el: Element | null): el is Field {
	const tag = el instanceof HTMLTextAreaElement ? "textarea" : el instanceof HTMLInputElement ? "input" : "other";
	if (tag === "other" || !el) return false;
	const field = el as Field;
	return acceptsFieldKeyboard({
		tag,
		type: field.type,
		readOnly: field.readOnly,
		disabled: field.disabled,
		terminal: field.classList.contains("xterm-helper-textarea"),
		autocomplete: field.autocomplete,
		optedOut: !!field.closest("[data-own-keyboard], [data-system-keyboard]"),
	});
}

/** Fields switched to the system keyboard by its key, for this visit. */
const onSystem = new WeakSet<Field>();
/** What a field's `inputmode` was before it was quieted, to put back. */
const ownMode = new WeakMap<Field, string | null>();

function quiet(el: Field) {
	if (!ownMode.has(el)) ownMode.set(el, el.getAttribute("inputmode"));
	el.setAttribute("inputmode", "none");
}

function unquiet(el: Field) {
	if (!ownMode.has(el)) return;
	const was = ownMode.get(el) ?? null;
	ownMode.delete(el);
	if (was === null) el.removeAttribute("inputmode");
	else el.setAttribute("inputmode", was);
}

function visibleViewport() {
	const vv = window.visualViewport;
	return { width: vv?.width ?? window.innerWidth, height: vv?.height ?? window.innerHeight, top: vv?.offsetTop ?? 0 };
}

/** The nearest layer drawn over the screen (`position: fixed`) holding `el`. */
function fixedLayer(el: Element): HTMLElement | null {
	for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
		if (getComputedStyle(p).position === "fixed") return p;
	}
	return null;
}

/** The keyboard with its handle and frame, at full size. */
const KEYBOARD_BOX_HEIGHT = PHONE_KEYBOARD_HEIGHT + 40;
/** What a sheet beside the keyboard keeps of the screen's width. */
const BESIDE_MIN_WIDTH = 360;

/** The part of `layer` that holds `el`: a dialog's box rather than its backdrop. */
function partOf(layer: HTMLElement, el: Element): Element {
	let p = el;
	while (p.parentElement && p.parentElement !== layer) p = p.parentElement;
	return p;
}

/**
 * Hrdle's flick keyboard for every text field in the app, so a touch screen
 * never raises the system's (the terminal and the chat have their own). One
 * instance for the page: it follows the focus rather than each field asking.
 * It sits where the pane keyboard does, at the same spot and size, and in the
 * panes' slot itself for a field inside a pane; on a phone held upright, under
 * everything at full width. A field it would hide is lifted above it.
 */
export function FieldKeyboard({ phone }: { phone: boolean }) {
	const [field, setField] = useState<Field | null>(null);
	const touch = isTouchDevice();

	useEffect(() => {
		if (!touch) return;
		// Before the focus lands, or the system keyboard is already on its way up.
		const onPointerDown = (e: PointerEvent) => {
			const el = e.target as Element | null;
			if (takesFieldKeyboard(el) && !onSystem.has(el)) quiet(el);
		};
		const onFocusIn = (e: FocusEvent) => {
			const el = e.target as Element | null;
			if (!takesFieldKeyboard(el)) return;
			// A field focused by code (a search opened by its button) had no press first.
			if (!onSystem.has(el)) quiet(el);
			setField(el);
		};
		// A tap elsewhere takes the focus before its click: closing the keyboard
		// then would move what was tapped out from under the finger. So a blur
		// is settled after that click, or shortly after when there was none.
		let timer = 0;
		const settle = () => {
			document.removeEventListener("click", settle, true);
			window.clearTimeout(timer);
			window.setTimeout(() => {
				const now = document.activeElement;
				if (isKeyboardHandle(now)) return;
				setField(takesFieldKeyboard(now) ? now : null);
			}, 0);
		};
		const onFocusOut = (e: FocusEvent) => {
			if (!takesFieldKeyboard(e.target as Element | null) && !isKeyboardHandle(e.target)) return;
			document.addEventListener("click", settle, true);
			window.clearTimeout(timer);
			timer = window.setTimeout(settle, 400);
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("focusin", onFocusIn);
		document.addEventListener("focusout", onFocusOut);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("focusin", onFocusIn);
			document.removeEventListener("focusout", onFocusOut);
			document.removeEventListener("click", settle, true);
			window.clearTimeout(timer);
		};
	}, [touch]);

	// A field taken out of the page while it had the focus leaves no blur behind.
	useEffect(() => {
		if (!field) return;
		const check = window.setInterval(() => {
			if (!field.isConnected) setField(null);
		}, 500);
		return () => window.clearInterval(check);
	}, [field]);

	if (!touch || !field) return null;
	return (
		<FieldSession
			key={keyOf(field)}
			field={field}
			phone={phone}
			onAway={() => {
				field.blur();
				setField(null);
			}}
		/>
	);
}

const keys = new WeakMap<Field, number>();
let nextKey = 0;
function keyOf(el: Field): number {
	let k = keys.get(el);
	if (k === undefined) {
		k = nextKey++;
		keys.set(el, k);
	}
	return k;
}

function FieldSession({ field, phone, onAway }: { field: Field; phone: boolean; onAway: () => void }) {
	const ref = useRef<Field | null>(field);
	ref.current = field;
	const soft = useSoftKeyboard(ref, onSystem.has(field));
	useSwipeAway(soft.active, () => field, onAway);
	const target = useMemo(() => fieldTarget(ref), []);
	const phoneLandscape = usePhoneLandscape();
	const docks = !phone || phoneLandscape;
	// A phone held sideways has no height for both a sheet and keys of a size
	// to hit. A field marked this way has its sheet stand beside the keyboard
	// whatever the sheet's height, and the keyboard takes the screen's height.
	const beside = phoneLandscape && !!field.closest("[data-kb-beside]");
	const host = useDockedKeyboardHost();
	const inPane = docks && !!host && !!field.closest("[data-block-id]");
	// Where the keyboard sits beside the panes, only what is over it makes room,
	// as a pane does for the terminal's: a layer over the screen (a dialog, a
	// sheet, a page drawn over the app) when the part holding the field would
	// be under it, and a part marked as a region of its own (the files beside
	// the panes), which also holds the keyboard, so it never covers the panes.
	// Under everything at full width, the whole app makes room.
	const layer = useMemo(() => fixedLayer(field), [field]);
	const region = useMemo(
		() => (docks && !inPane && !layer ? field.closest<HTMLElement>("[data-kb-region]") : null),
		[field, docks, inPane, layer],
	);
	const dashboardSide = useDashboardSide();
	const [regionBox, setRegionBox] = useState(() => region?.getBoundingClientRect() ?? null);
	useLayoutEffect(() => {
		if (!region) {
			setRegionBox(null);
			return;
		}
		const measure = () => {
			const r = region.getBoundingClientRect();
			setRegionBox((prev) =>
				prev && prev.top === r.top && prev.left === r.left && prev.width === r.width && prev.height === r.height
					? prev
					: r,
			);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(region);
		window.addEventListener("resize", measure);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", measure);
		};
		// The dashboard changing sides moves the files without resizing them.
	}, [region, dashboardSide]);
	const spot = useKeyboardSpot();
	const size = useKeyboardSize();
	const keyboardRef = useRef<HTMLDivElement | null>(null);

	useLayoutEffect(() => {
		if (soft.active) quiet(field);
		else unquiet(field);
	}, [field, soft.active]);
	useEffect(() => () => unquiet(field), [field]);

	// The way back to this keyboard, once the system's was chosen, stands where
	// the keyboard stood, as the terminal's does. Not after a hardware key: it
	// needs no way back, and the strip would cover what the screen keeps there.
	const shows = soft.active || soft.chosen;
	const claim = host?.claim;
	const claimId = useMemo(() => `field-${keyOf(field)}`, [field]);
	useEffect(() => {
		if (!inPane || !claim || !shows) return;
		claim(claimId, true);
		return () => claim(claimId, false);
	}, [inPane, claim, claimId, shows]);

	// Keeps the field in sight: the app is laid out clear of the keyboard, as
	// the system keyboard does, and the caret is scrolled into what is left.
	// The visible part of the page: with the system's keyboard up (the way
	// back to this one is then on screen) it is the part above that keyboard.
	const [viewport, setViewport] = useState(visibleViewport);
	useEffect(() => {
		const onResize = () => setViewport(visibleViewport());
		window.addEventListener("resize", onResize);
		window.visualViewport?.addEventListener("resize", onResize);
		return () => {
			window.removeEventListener("resize", onResize);
			window.visualViewport?.removeEventListener("resize", onResize);
		};
	}, []);
	useLayoutEffect(() => {
		const kb = keyboardRef.current;
		if (!soft.active || inPane || !kb) return;
		// Under everything, the keyboard is at the bottom whatever spot was chosen.
		const edge = docks ? spot.edge : "bottom";
		const screen = { top: viewport.top, left: 0, right: viewport.width, bottom: viewport.top + viewport.height };
		const part = layer ? partOf(layer, field) : null;
		const apply = (): (() => void) => {
			const k = kb.getBoundingClientRect();
			// Stepped aside for the system's keyboard, it covers nothing.
			if (k.height === 0) return () => {};
			if (region) return padBy(region, roomFor(region.getBoundingClientRect(), k, edge));
			if (layer && part && (docks || !document.getElementById("root")?.contains(layer))) {
				const box = layer.getBoundingClientRect();
				const room = beside ? besideRoom(screen, box, k) : layerRoom(screen, box, part.getBoundingClientRect(), k, edge);
				const undoRoom = padBy(layer, room);
				// A page that lays itself out by its width can drop the field itself
				// once narrowed (the session list's search), which would take the
				// focus and with it the keyboard: then the rows, however few.
				if ((room.left || room.right) && !field.getClientRects().length) {
					undoRoom();
					return padBy(layer, roomFor(box, k, edge));
				}
				return undoRoom;
			}
			const root = document.getElementById("root");
			if (root) setRootRoom(roomFor(root.getBoundingClientRect(), k, edge));
			return clearRootRoom;
		};
		let undo = apply();
		notifyKeyboardBox();
		// Measured again when what holds the field grows (a list of matches
		// opening under it), and once it has finished coming in: measured
		// mid-animation, a dialog is smaller than it will be.
		const again = () => {
			undo();
			undo = apply();
			notifyKeyboardBox();
		};
		let live = true;
		const observer = new ResizeObserver(again);
		observer.observe(kb);
		if (part) {
			observer.observe(part);
			Promise.all(part.getAnimations({ subtree: true }).map((a) => a.finished))
				.then(() => live && again())
				.catch(() => {});
		}
		// Once what holds the field has been laid out in the room left.
		const frame = requestAnimationFrame(() => revealCaret(field));
		const onInput = () => revealCaret(field);
		field.addEventListener("input", onInput);
		return () => {
			live = false;
			observer.disconnect();
			cancelAnimationFrame(frame);
			field.removeEventListener("input", onInput);
			undo();
		};
	}, [field, soft.active, inPane, spot, size, viewport, docks, layer, region, regionBox, beside]);

	if (!shows) return null;

	const keyboard = !soft.active ? (
		<OwnKeyboardReturn
			onReturn={() => {
				onSystem.delete(field);
				soft.toOwn();
			}}
		/>
	) : (
		<SoftKeyboard
			target={target}
			onSubmit={() => submit(field)}
			onSystemKeyboard={() => {
				onSystem.add(field);
				unquiet(field);
				soft.toSystem();
			}}
		/>
	);

	if (inPane) return host?.el ? createPortal(keyboard, host.el) : null;

	if (!docks) {
		return createPortal(
			<div
				ref={keyboardRef}
				data-field-keyboard="under"
				className="fixed inset-x-0 z-[10050] has-data-aside:hidden"
				style={{ top: viewport.top + viewport.height, transform: "translateY(-100%)" }}
				// A tap between its keys does not take the focus from the field.
				onMouseDown={(e) => e.preventDefault()}
			>
				<div data-keyboard-slides className="bg-th-bg border-t border-th-border px-2 pt-1">
					{keyboard}
				</div>
			</div>,
			document.body,
		);
	}

	// Half the screen at most on a phone. By the phone's height on a tablet too:
	// its taller keys take a little more rather than narrowing the keyboard,
	// which would then be another width than the panes' one.
	const scale = beside
		? Math.min(KEYBOARD_SIZES[size], viewport.height / KEYBOARD_BOX_HEIGHT, (viewport.width - BESIDE_MIN_WIDTH) / KEYBOARD_BASE_WIDTH)
		: Math.min(KEYBOARD_SIZES[size], Math.max(0.5, viewport.height / 2 / PHONE_KEYBOARD_HEIGHT));
	const box = regionBox
		? { top: regionBox.top, left: regionBox.left, width: regionBox.width, height: regionBox.height }
		: { top: viewport.top, left: 0, width: viewport.width, height: viewport.height };
	return createPortal(
		<div className="fixed z-[10050] pointer-events-none" style={box} data-field-keyboard="over">
			<div className="pointer-events-auto">
				<DockedSlot
					spot={spot}
					scale={scale}
					region={box}
					containerRef={(el) => {
						keyboardRef.current = el;
					}}
					// A region is little wider than the keyboard, so where it was let go
					// across it says nothing: only its edge is kept, which the panes'
					// keyboard shares.
					edgeOnly={!!regionBox}
					onSpot={setKeyboardSpot}
				>
					{keyboard}
				</DockedSlot>
			</div>
		</div>,
		document.body,
	);
}

/**
 * Enter with nothing being composed: what Enter does in that field (a search
 * run, a dialog's OK), else a form's submit, else a new line in a text area.
 */
function submit(el: Field) {
	const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
	const handled = !el.dispatchEvent(event);
	const action = enterAction(el instanceof HTMLInputElement ? "input" : "textarea", handled);
	if (action === "submit") (el as HTMLInputElement).form?.requestSubmit();
	if (action !== "newline") return;
	if (document.execCommand?.("insertText", false, "\n")) return;
	el.setRangeText("\n", el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, "end");
	el.dispatchEvent(new Event("input", { bubbles: true }));
}
