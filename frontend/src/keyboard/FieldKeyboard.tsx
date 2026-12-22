import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePhoneLandscape } from "../hooks/usePhoneLandscape";
import { isTouchDevice } from "../utils/touch-device";
import { useDockedKeyboardHost } from "./docked-host";
import { DockedSlot } from "./DockedSlot";
import type { Field } from "./field";
import { fieldTarget } from "./key-target";
import { KEYBOARD_BASE_HEIGHT, KEYBOARD_SIZES, setKeyboardSpot, useKeyboardSize, useKeyboardSpot } from "./placement";
import { useSoftKeyboard } from "./setting";
import { OwnKeyboardReturn, SoftKeyboard } from "./SoftKeyboard";

/** Input types whose caret can be read and moved, which typing into a field needs. */
const TEXT_TYPES = new Set(["text", "search", "url", "tel"]);

/**
 * A field this keyboard types into: a text field nothing else looks after.
 * Not a password, so the system's password manager can fill it, and not one
 * marked `data-own-keyboard` (a field with a keyboard of its own: the chat's
 * composer, a terminal) or `data-system-keyboard`.
 */
export function takesFieldKeyboard(el: Element | null): el is Field {
	if (el instanceof HTMLTextAreaElement) {
		// handled below
	} else if (el instanceof HTMLInputElement) {
		if (!TEXT_TYPES.has(el.type)) return false;
	} else {
		return false;
	}
	if (el.readOnly || el.disabled) return false;
	if (el.classList.contains("xterm-helper-textarea")) return false;
	if (/password|one-time-code/.test(el.autocomplete)) return false;
	return !el.closest("[data-own-keyboard], [data-system-keyboard]");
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

/** Its parent that the page lays out over the screen: a dialog's backdrop, a sheet, a page of its own. */
function fixedAncestor(el: Element): HTMLElement | null {
	for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
		if (getComputedStyle(p).position === "fixed") return p;
	}
	return null;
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
				setField(takesFieldKeyboard(now) ? now : null);
			}, 0);
		};
		const onFocusOut = (e: FocusEvent) => {
			if (!takesFieldKeyboard(e.target as Element | null)) return;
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
	return <FieldSession key={keyOf(field)} field={field} phone={phone} />;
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

function FieldSession({ field, phone }: { field: Field; phone: boolean }) {
	const ref = useRef<Field | null>(field);
	ref.current = field;
	const soft = useSoftKeyboard(ref, onSystem.has(field));
	const target = useMemo(() => fieldTarget(ref), []);
	const phoneLandscape = usePhoneLandscape();
	const docks = !phone || phoneLandscape;
	const host = useDockedKeyboardHost();
	const inPane = docks && !!host && !!field.closest("[data-block-id]");
	const spot = useKeyboardSpot();
	const size = useKeyboardSize();
	const keyboardRef = useRef<HTMLDivElement | null>(null);

	useLayoutEffect(() => {
		if (soft.active) quiet(field);
		else unquiet(field);
	}, [field, soft.active]);
	useEffect(() => () => unquiet(field), [field]);

	const claim = host?.claim;
	const claimId = useMemo(() => `field-${keyOf(field)}`, [field]);
	useEffect(() => {
		if (!inPane || !claim || !soft.active) return;
		claim(claimId, true);
		return () => claim(claimId, false);
	}, [inPane, claim, claimId, soft.active]);

	// Keeps the field in sight: the layer it is drawn on makes room above (or
	// below) the keyboard, the way the system keyboard shrinks the page.
	const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
	useEffect(() => {
		const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);
	useLayoutEffect(() => {
		const kb = keyboardRef.current;
		if (!soft.active || inPane || !kb) return;
		const layer = fixedAncestor(field);
		const k = kb.getBoundingClientRect();
		let undo: (() => void) | null = null;
		if (layer) {
			const l = layer.getBoundingClientRect();
			const below = k.top > l.top + l.height / 2;
			const prop = below ? "paddingBottom" : "paddingTop";
			const room = below ? Math.ceil(l.bottom - k.top) : Math.ceil(k.bottom - l.top);
			const f = field.getBoundingClientRect();
			const hidden = f.right > k.left && f.left < k.right && f.bottom > k.top && f.top < k.bottom;
			// Under a phone's full-width keyboard the room is always made, so a
			// page scrolls clear of it; elsewhere only for a field it would hide,
			// since the room shows whatever the layer lets through.
			if (room > 0 && (hidden || !docks)) {
				const was = layer.style[prop];
				const wasBackground = layer.style.backgroundColor;
				layer.style[prop] = `${room}px`;
				// A layer that draws nothing itself would show what is behind it there.
				if (getComputedStyle(layer).backgroundColor === "rgba(0, 0, 0, 0)") {
					layer.style.backgroundColor = "var(--color-th-bg)";
				}
				undo = () => {
					layer.style[prop] = was;
					layer.style.backgroundColor = wasBackground;
				};
			}
		}
		field.scrollIntoView({ block: "nearest" });
		return () => undo?.();
	}, [field, soft.active, inPane, docks, spot, size, viewport]);

	if (!soft.active) {
		// Only after the system key: a hardware keyboard needs no way back, and a
		// strip across the bottom would cover what the field's screen keeps there.
		return soft.chosen
			? createPortal(
					<div className="fixed inset-x-0 bottom-0 z-[10050]" data-field-keyboard="system">
						<OwnKeyboardReturn
							onReturn={() => {
								onSystem.delete(field);
								soft.toOwn();
							}}
						/>
					</div>,
					document.body,
				)
			: null;
	}

	const keyboard = (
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
				className="fixed inset-x-0 bottom-0 z-[10050] bg-th-bg border-t border-th-border px-2 pb-2 pt-1"
				// A tap between its keys does not take the focus from the field.
				onMouseDown={(e) => e.preventDefault()}
			>
				{keyboard}
			</div>,
			document.body,
		);
	}

	const scale = Math.min(KEYBOARD_SIZES[size], Math.max(0.5, viewport.height / 2 / KEYBOARD_BASE_HEIGHT));
	return createPortal(
		<div className="fixed inset-0 z-[10050] pointer-events-none" data-field-keyboard="over">
			<div className="pointer-events-auto">
				<DockedSlot
					spot={spot}
					scale={scale}
					region={viewport}
					containerRef={(el) => {
						keyboardRef.current = el;
					}}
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
	if (handled) return;
	if (el instanceof HTMLInputElement) {
		el.form?.requestSubmit();
		return;
	}
	if (document.execCommand?.("insertText", false, "\n")) return;
	el.setRangeText("\n", el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, "end");
	el.dispatchEvent(new Event("input", { bubbles: true }));
}
