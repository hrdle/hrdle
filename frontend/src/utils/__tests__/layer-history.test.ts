import { describe, expect, test } from "bun:test";
import { createLayerHistory } from "../layer-history";

function setup() {
	let pushed = 0;
	const layers = createLayerHistory(() => {
		pushed++;
	});
	return { layers, pushed: () => pushed };
}

describe("createLayerHistory", () => {
	test("back with nothing open is not ours", () => {
		const { layers, pushed } = setup();
		expect(layers.pop()).toBe(false);
		expect(pushed()).toBe(0);
	});

	test("each layer opened is one entry, and back closes them top first", () => {
		const { layers, pushed } = setup();
		layers.sync(1);
		layers.sync(2);
		expect(pushed()).toBe(2);

		expect(layers.pop()).toBe(true);
		layers.sync(1);
		expect(layers.pop()).toBe(true);
		layers.sync(0);
		expect(layers.pop()).toBe(false);
		expect(pushed()).toBe(2);
	});

	test("opening two layers at once pushes two entries", () => {
		const { layers, pushed } = setup();
		layers.sync(2);
		expect(pushed()).toBe(2);
	});

	test("a re-render with the same layers open pushes nothing", () => {
		const { layers, pushed } = setup();
		layers.sync(1);
		layers.sync(1);
		expect(pushed()).toBe(1);
	});

	test("a layer closed from its own button gives its entry up to the page underneath", () => {
		const { layers, pushed } = setup();
		layers.sync(1);
		layers.sync(0);
		expect(layers.pop()).toBe(false);

		layers.sync(1);
		expect(pushed()).toBe(2);
		expect(layers.pop()).toBe(true);
	});
});
