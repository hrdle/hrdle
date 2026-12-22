import { describe, expect, test } from "bun:test";
import { layerRoom, roomFor } from "./field-room";

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

describe("roomFor", () => {
	test("a keyboard in the lower half takes the rows from its top down", () => {
		expect(roomFor(box(0, 0, 1280, 800), box(880, 553, 1280, 800))).toEqual({ top: 0, bottom: 247 });
	});

	test("a keyboard beside the area takes nothing", () => {
		expect(roomFor(box(0, 0, 640, 800), box(880, 553, 1280, 800))).toEqual({ top: 0, bottom: 0 });
	});
});

describe("layerRoom", () => {
	const screen = box(0, 0, 1280, 800);

	test("a dialog the keyboard does not reach stays where it is", () => {
		expect(layerRoom(screen, box(209, 14, 601, 361), box(880, 553, 1280, 800))).toEqual({ top: 0, bottom: 0 });
	});

	test("a dialog it reaches goes above it when the rows left hold it", () => {
		expect(layerRoom(screen, box(400, 300, 900, 700), box(880, 553, 1280, 800))).toEqual({ top: 0, bottom: 247 });
	});

	test("on a short screen a dialog too tall for the rows above goes beside it", () => {
		const phone = box(0, 0, 863, 360);
		expect(layerRoom(phone, box(236, 14, 628, 266), box(611, 215, 857, 355))).toEqual({ top: 0, bottom: 0, right: 252 });
	});

	test("a dialog too wide to go beside it goes above it anyway", () => {
		const phone = box(0, 0, 863, 360);
		expect(layerRoom(phone, box(20, 14, 840, 266), box(611, 215, 857, 355))).toEqual({ top: 0, bottom: 145 });
	});
});
