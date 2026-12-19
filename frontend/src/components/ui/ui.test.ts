import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type FC, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dismissToast, getToasts, MAX_TOASTS, resetToasts, showToast } from "../../utils/toast";
import { Button, buttonClass } from "./Button";
import { Dialog } from "./Dialog";
import { ErrorBanner } from "./ErrorBanner";
import { ICON_BUTTON_CLASS, IconButton } from "./IconButton";
import { MenuItem } from "./MenuItem";
import { Segmented } from "./Segmented";
import { isTopModal, nextFocusStop, opensSoftKeyboard, pushModal, Sheet } from "./Sheet";
import { Spinner } from "./Spinner";
import { Switch } from "./Switch";

// Each component's own props are checked where it is used; here the markup is the subject.
const html = (type: unknown, props: Record<string, unknown>, ...children: ReactNode[]) =>
	renderToStaticMarkup(createElement(type as FC<Record<string, unknown>>, props, ...children));

const noop = () => {};

describe("tap targets", () => {
	it("defines tap as 44 real pixels that grows with the UI scale", () => {
		const css = readFileSync(join(import.meta.dir, "../../index.css"), "utf8");
		expect(css).toContain("--spacing-tap: max(44px, calc(44rem / 14));");
	});

	it("gives every button variant the full height", () => {
		for (const v of ["primary", "secondary", "danger", "quiet"] as const) {
			expect(buttonClass(v)).toContain("min-h-tap");
		}
		expect(ICON_BUTTON_CLASS).toContain("h-tap w-tap");
	});

	it("keeps the switch, a menu row and a segment at the full height", () => {
		expect(html(Switch, { checked: false, onChange: noop, label: "x" })).toContain("min-h-tap");
		expect(html(MenuItem, { onClick: noop }, "Rename")).toContain("min-h-tap");
		// 38 drawn, 3px of the well on each side belongs to the segment.
		const seg = html(Segmented, { label: "l", value: "a", options: [{ value: "a", label: "A" }], onChange: noop });
		expect(seg).toContain("min-h-[38px]");
		expect(seg).toContain("before:-inset-y-[3px]");
	});
});

describe("Button", () => {
	it("draws the primary as the lit key, never the old blue", () => {
		const out = html(Button, { variant: "primary" }, "Save");
		expect(out).toContain("bg-key");
		expect(out).toContain("text-key-text");
		expect(out).not.toContain("blue");
	});

	it("draws danger as red words, not a red face", () => {
		const cls = buttonClass("danger");
		expect(cls).toContain("text-danger");
		expect(cls).not.toMatch(/(^| )bg-(danger|lamp|red)/);
		// Mono and Phosphor: no hue, so the edge carries it.
		expect(cls).toContain("mono:border-2");
		expect(cls).toContain("phosphor:border-2");
	});

	it("is a plain button unless told otherwise", () => {
		expect(html(Button, {}, "Go")).toContain('type="button"');
		expect(html(Button, { type: "submit" }, "Go")).toContain('type="submit"');
	});
});

describe("MenuItem", () => {
	it("tells a danger row by weight where the theme gives it no hue", () => {
		const out = html(MenuItem, { onClick: noop, danger: true }, "Delete");
		expect(out).toContain("text-danger");
		expect(out).toContain("mono:font-semibold");
		expect(out).toContain("phosphor:font-semibold");
	});
});

describe("IconButton", () => {
	it("names itself, since an icon has no words", () => {
		const out = html(IconButton, { label: "Close", icon: createElement("svg") });
		expect(out).toContain('aria-label="Close"');
		expect(out).toContain('title="Close"');
	});
});

describe("Switch", () => {
	it("is a switch reporting its state", () => {
		const on = html(Switch, { checked: true, onChange: noop, label: "Auto send" });
		expect(on).toContain('role="switch"');
		expect(on).toContain('aria-checked="true"');
		expect(on).toContain("bg-key");
		expect(html(Switch, { checked: false, onChange: noop, label: "x" })).toContain('aria-checked="false"');
	});
});

describe("Segmented", () => {
	it("marks the chosen segment pressed", () => {
		const out = html(Segmented, {
			label: "Scale",
			value: 100,
			options: [
				{ value: 90, label: "90" },
				{ value: 100, label: "100" },
			],
			onChange: noop,
		});
		expect(out).toContain('aria-label="Scale"');
		expect(out.match(/aria-pressed="true"/g)?.length).toBe(1);
		expect(out).toMatch(/aria-pressed="true"[^>]*>100</);
	});
});

describe("Sheet", () => {
	it("rises from below on a phone, with a handle", () => {
		const out = html(Sheet, { label: "Move", phone: true, onClose: noop }, "body");
		expect(out).toContain("items-end");
		expect(out).toContain("rounded-t-sheet");
		expect(out).toContain('aria-modal="true"');
	});

	it("sits in the middle elsewhere", () => {
		const out = html(Sheet, { label: "Move", phone: false, onClose: noop }, "body");
		expect(out).toContain("items-center");
		expect(out).toContain("rounded-sheet");
		expect(out).not.toContain("rounded-t-sheet");
	});

	it("draws its label as the heading only when asked", () => {
		expect(html(Sheet, { label: "Filters", title: true, phone: false, onClose: noop })).toContain("<h2");
		expect(html(Sheet, { label: "Filters", phone: false, onClose: noop })).not.toContain("<h2");
	});
});

describe("Sheet's heading", () => {
	it("names the sheet by its heading and offers a close button", () => {
		const out = html(Sheet, { label: "Filters", title: true, phone: true, onClose: noop }, "body");
		const id = out.match(/<h2 id="([^"]+)"/)?.[1];
		expect(id).toBeTruthy();
		expect(out).toContain(`aria-labelledby="${id}"`);
		expect(out).not.toContain('aria-label="Filters"');
		expect(out).toContain("lucide-x");
	});

	it("caps a phone's sheet so the backdrop above it stays reachable", () => {
		expect(html(Sheet, { label: "x", phone: true, onClose: noop }, "body")).toContain("max-h-[85%]");
	});

	it("names an untitled sheet by its label", () => {
		expect(html(Sheet, { label: "Move", phone: false, onClose: noop }, "body")).toContain('aria-label="Move"');
	});
});

describe("opensSoftKeyboard", () => {
	const field = (tagName: string, more: { type?: string; inputMode?: string; isContentEditable?: boolean } = {}) => ({
		tagName,
		inputMode: "",
		isContentEditable: false,
		...more,
	});

	it("holds focus back from fields that raise the soft keyboard", () => {
		expect(opensSoftKeyboard(field("INPUT", { type: "text" }))).toBe(true);
		expect(opensSoftKeyboard(field("INPUT", { type: "search" }))).toBe(true);
		expect(opensSoftKeyboard(field("INPUT", { type: "password" }))).toBe(true);
		expect(opensSoftKeyboard(field("TEXTAREA"))).toBe(true);
		expect(opensSoftKeyboard(field("DIV", { isContentEditable: true }))).toBe(true);
	});

	it("hands focus back to the terminal's field, which raises no keyboard", () => {
		expect(opensSoftKeyboard(field("TEXTAREA", { inputMode: "none" }))).toBe(false);
	});

	it("hands focus back to controls that are not typed into", () => {
		expect(opensSoftKeyboard(field("INPUT", { type: "checkbox" }))).toBe(false);
		expect(opensSoftKeyboard(field("INPUT", { type: "radio" }))).toBe(false);
		expect(opensSoftKeyboard(field("INPUT", { type: "button" }))).toBe(false);
		expect(opensSoftKeyboard(field("BUTTON"))).toBe(false);
	});
});

describe("modal stack", () => {
	const loose = () => ({ contains: () => false });

	it("gives the keys to the newest overlay only, and back when it closes", () => {
		const outer = loose();
		const inner = loose();
		const popOuter = pushModal(outer);
		const popInner = pushModal(inner);
		expect(isTopModal(inner)).toBe(true);
		expect(isTopModal(outer)).toBe(false);
		popInner();
		expect(isTopModal(outer)).toBe(true);
		popOuter();
		expect(isTopModal(outer)).toBe(false);
	});

	it("puts an overlay held inside another above it, whichever registered first", () => {
		const inner = loose();
		const outer = { contains: (o: unknown) => o === inner };
		const popInner = pushModal(inner);
		const popOuter = pushModal(outer);
		expect(isTopModal(inner)).toBe(true);
		expect(isTopModal(outer)).toBe(false);
		popInner();
		expect(isTopModal(outer)).toBe(true);
		popOuter();
	});
});

describe("nextFocusStop", () => {
	it("wraps from the last stop to the first and back", () => {
		expect(nextFocusStop(3, 2, false)).toBe(0);
		expect(nextFocusStop(3, 0, true)).toBe(2);
	});

	it("leaves a move inside the sheet to the browser", () => {
		expect(nextFocusStop(3, 0, false)).toBeNull();
		expect(nextFocusStop(3, 2, true)).toBeNull();
	});

	it("pulls focus back in when it is outside", () => {
		expect(nextFocusStop(3, -1, false)).toBe(0);
	});
});

describe("Dialog", () => {
	it("asks with the verb, Cancel beside it", () => {
		const out = html(Dialog, {
			title: "Delete this session?",
			confirmLabel: "Delete",
			danger: true,
			phone: false,
			onConfirm: noop,
			onClose: noop,
		});
		expect(out).toContain('role="alertdialog"');
		expect(out).toContain("Delete this session?");
		expect(out).toMatch(/text-danger[^>]*>Delete</);
	});

	it("reads the message after the question, with no second close button", () => {
		const out = html(Dialog, {
			title: "Delete this session?",
			message: "Its panes close.",
			confirmLabel: "Delete",
			phone: false,
			onConfirm: noop,
			onClose: noop,
		});
		const id = out.match(/aria-describedby="([^"]+)"/)?.[1];
		expect(id).toBeTruthy();
		expect(out).toContain(`id="${id}"`);
		expect(out).not.toContain("lucide-x");
	});

	it("keeps both buttons focusable while busy", () => {
		const out = html(Dialog, { title: "Restart?", confirmLabel: "Restart", busy: true, phone: false, onConfirm: noop, onClose: noop });
		expect(out).not.toMatch(/ disabled=""/);
		expect(out.match(/aria-disabled="true"/g)?.length).toBe(2);
	});

	it("puts the verb above Cancel on a phone, under the thumb", () => {
		const out = html(Dialog, {
			title: "Restart?",
			confirmLabel: "Restart",
			cancelLabel: "Keep",
			phone: true,
			onConfirm: noop,
			onClose: noop,
		});
		expect(out.indexOf(">Restart<")).toBeGreaterThan(0);
		expect(out.indexOf(">Restart<")).toBeLessThan(out.indexOf(">Keep<"));
	});
});

describe("ErrorBanner", () => {
	it("is read out, and offers the next step", () => {
		const out = html(ErrorBanner, { title: "Could not load", action: { label: "Retry", onClick: noop } }, "Check the VPN");
		expect(out).toContain('role="alert"');
		expect(out).toContain("bg-lamp");
		expect(out).toContain(">Retry<");
		expect(out).not.toMatch(/bg-red|text-red/);
	});
});

describe("toast store", () => {
	afterEach(resetToasts);

	it("keeps at most a few, dropping the oldest", () => {
		for (let i = 0; i < MAX_TOASTS + 2; i++) showToast({ text: `t${i}` });
		const texts = getToasts().map((t) => t.text);
		expect(texts).toHaveLength(MAX_TOASTS);
		expect(texts.at(-1)).toBe(`t${MAX_TOASTS + 1}`);
	});

	it("stays longer when there is something to press, longer still for an error", () => {
		showToast({ text: "copied" });
		showToast({ text: "moved", actions: [{ label: "Undo", run: noop }] });
		showToast({ text: "failed", error: true });
		const [plain, withAction, error] = getToasts();
		expect(plain.ms).toBeLessThan(withAction.ms);
		expect(withAction.ms).toBeLessThan(error.ms);
	});

	it("dismisses by id", () => {
		const id = showToast({ text: "a" });
		showToast({ text: "b" });
		dismissToast(id);
		expect(getToasts().map((t) => t.text)).toEqual(["b"]);
	});
});

describe("Spinner", () => {
	it("is the lamp's grey sweep, never the agent's red", () => {
		const out = html(Spinner, { label: "Loading history" });
		// The waiting region announces; a spinner that appears with its words is not read.
		expect(out).not.toContain("role=");
		expect(out).toContain('data-lamp="working"');
		// Counting agents at work ([data-lamp=working][data-scan=lamp]) leaves it out.
		expect(out).toContain('data-scan="idle"');
		expect(out).toContain("var(--lamp-idle)");
		expect(out).not.toContain("var(--lamp)");
		expect(out).toContain(">Loading history<");
	});

	it("keeps the label for a screen reader when other words are shown", () => {
		const out = html(Spinner, { label: "Loading history" }, "12 / 214");
		expect(out).toContain(">12 / 214<");
		expect(out).toMatch(/sr-only[^>]*>Loading history</);
	});
});
