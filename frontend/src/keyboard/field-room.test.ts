import { describe, expect, test } from "bun:test";
import { layerRoom, roomFor } from "./field-room";

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

describe("roomFor", () => {
	test("a keyboard at the bottom takes the rows from its top down", () => {
		expect(roomFor(box(0, 0, 1280, 800), box(880, 553, 1280, 800), "bottom")).toEqual({ top: 0, bottom: 247 });
	});

	test("a keyboard at the top takes the rows from its bottom up", () => {
		expect(roomFor(box(0, 56, 1280, 800), box(880, 56, 1280, 302), "top")).toEqual({ top: 246, bottom: 0 });
	});

	test("a keyboard beside the area takes nothing", () => {
		expect(roomFor(box(0, 0, 640, 800), box(880, 553, 1280, 800), "bottom")).toEqual({ top: 0, bottom: 0 });
	});
});

describe("layerRoom", () => {
	const tablet = box(0, 0, 1280, 800);
	const tabletKeyboard = box(880, 553, 1280, 800);
	const phone = box(0, 0, 863, 360);
	const phoneKeyboard = box(611, 215, 857, 355);

	test("a dialog the keyboard does not reach stays where it is", () => {
		expect(layerRoom(tablet, tablet, box(209, 14, 601, 361), tabletKeyboard, "bottom")).toEqual({ top: 0, bottom: 0 });
	});

	test("a dialog it reaches goes above it when the rows left hold it", () => {
		expect(layerRoom(tablet, tablet, box(400, 300, 900, 700), tabletKeyboard, "bottom")).toEqual({ top: 0, bottom: 247 });
	});

	test("a band along the bottom is lifted above a keyboard at the bottom", () => {
		// The comment field under a file's code: the band is the layer itself.
		const band = box(0, 889, 810, 1080);
		const keyboard = box(408, 833, 810, 1080);
		expect(layerRoom(box(0, 0, 810, 1080), band, box(181, 901, 629, 1068), keyboard, "bottom")).toEqual({
			top: 0,
			bottom: 247,
		});
	});

	test("on a short screen a dialog too tall for the rows above goes beside it", () => {
		expect(layerRoom(phone, phone, box(236, 14, 628, 266), phoneKeyboard, "bottom")).toEqual({
			top: 0,
			bottom: 0,
			right: 252,
		});
	});

	test("on a short screen a page goes beside it, where above it would keep no line", () => {
		expect(layerRoom(phone, phone, box(0, 0, 863, 360), phoneKeyboard, "bottom")).toEqual({
			top: 0,
			bottom: 0,
			right: 252,
		});
	});

	test("a page on a tall screen goes above it", () => {
		expect(layerRoom(tablet, tablet, box(0, 0, 1280, 800), tabletKeyboard, "bottom")).toEqual({ top: 0, bottom: 247 });
	});

	test("with room neither above nor beside, the larger of the two", () => {
		const middle = box(291, 215, 571, 355);
		expect(layerRoom(phone, phone, box(236, 14, 628, 266), middle, "bottom")).toEqual({ top: 0, bottom: 145 });
	});
});
