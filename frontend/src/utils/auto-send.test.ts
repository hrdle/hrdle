import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { AUTO_SEND_GRACE_MS, AUTO_SEND_STOPPED_MS, AutoSend, type Draft } from "./auto-send";

const DRAFT: Draft = { target: "local:a:1", text: "リリースして" };

function setup() {
	const seen = {
		sent: [] as Draft[],
		refused: 0,
		checks: 0,
		now: DRAFT as Draft | null,
		answer: (): Promise<boolean> => Promise.resolve(true),
	};
	const auto = new AutoSend({
		current: () => seen.now,
		takesPrompt: () => {
			seen.checks++;
			return seen.answer();
		},
		send: (draft) => seen.sent.push(draft),
		onRefused: () => seen.refused++,
	});
	return { auto, seen };
}

const settle = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
};

const graceOver = async () => {
	jest.advanceTimersByTime(AUTO_SEND_GRACE_MS);
	await settle();
};

describe("AutoSend", () => {
	beforeEach(() => {
		jest.useFakeTimers();
	});
	afterEach(() => {
		jest.useRealTimers();
	});

	test("sends once, after the grace and not before", async () => {
		const { auto, seen } = setup();
		auto.start(DRAFT);
		jest.advanceTimersByTime(AUTO_SEND_GRACE_MS - 1);
		await settle();
		expect(seen.sent).toEqual([]);
		jest.advanceTimersByTime(1);
		await settle();
		expect(seen.sent).toEqual([DRAFT]);
		await graceOver();
		await graceOver();
		expect(seen.sent).toHaveLength(1);
		expect(auto.getStatus()).toBe("idle");
	});

	test("a touch in the grace stops it, and the bar outlasts the tap", async () => {
		const { auto, seen } = setup();
		auto.start(DRAFT);
		jest.advanceTimersByTime(AUTO_SEND_GRACE_MS - 10);
		auto.stop();
		expect(auto.getStatus()).toBe("stopped");
		jest.advanceTimersByTime(AUTO_SEND_STOPPED_MS);
		expect(auto.getStatus()).toBe("idle");
		await graceOver();
		expect(seen.sent).toEqual([]);
		expect(seen.checks).toBe(0);
	});

	test("a touch while the agent is being asked about stops it too", async () => {
		const { auto, seen } = setup();
		let answer = (_: boolean) => {};
		seen.answer = () =>
			new Promise((resolve) => {
				answer = resolve;
			});
		auto.start(DRAFT);
		await graceOver();
		expect(auto.getStatus()).toBe("checking");
		auto.stop();
		answer(true);
		await settle();
		expect(seen.sent).toEqual([]);
	});

	test("another pane, another text, or nothing sendable: not sent", async () => {
		for (const now of [{ ...DRAFT, target: "local:b:1" }, { ...DRAFT, text: "直した" }, null]) {
			const { auto, seen } = setup();
			auto.start(DRAFT);
			seen.now = now;
			await graceOver();
			expect(seen.sent).toEqual([]);
			expect(seen.checks).toBe(0);
		}
	});

	test("the pane changing during the check: not sent", async () => {
		const { auto, seen } = setup();
		seen.answer = async () => {
			seen.now = { ...DRAFT, target: "local:b:1" };
			return true;
		};
		auto.start(DRAFT);
		await graceOver();
		expect(seen.checks).toBe(1);
		expect(seen.sent).toEqual([]);
	});

	test("an agent waiting on an answer, or one that cannot be asked: not sent, and said so", async () => {
		for (const answer of [() => Promise.resolve(false), () => Promise.reject(new Error("offline"))]) {
			const { auto, seen } = setup();
			seen.answer = answer;
			auto.start(DRAFT);
			await graceOver();
			expect(seen.sent).toEqual([]);
			expect(seen.refused).toBe(1);
			expect(auto.getStatus()).toBe("idle");
		}
	});

	test("a question that comes up in the grace refuses it once", async () => {
		const { auto, seen } = setup();
		auto.start(DRAFT);
		auto.refuse();
		auto.refuse();
		await graceOver();
		expect(seen.refused).toBe(1);
		expect(seen.sent).toEqual([]);
	});

	test("stopping or refusing with nothing under way does nothing", () => {
		const { auto, seen } = setup();
		auto.stop();
		auto.refuse();
		expect(auto.getStatus()).toBe("idle");
		expect(seen.refused).toBe(0);
	});
});
