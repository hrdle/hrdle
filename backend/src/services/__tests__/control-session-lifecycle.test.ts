import { afterEach, describe, expect, test } from "bun:test";
import { ControlSession, controlSessions } from "../control-session";

afterEach(() => {
	for (const session of controlSessions.values()) session.destroy();
	controlSessions.clear();
});

describe("ControlSession lifecycle", () => {
	test("notifies every subscriber before a deleted session is destroyed", () => {
		const session = new ControlSession("same-name");
		controlSessions.set("same-name", session);
		const reasons: string[] = [];

		let unsubscribeFirst = () => {};
		unsubscribeFirst = session.onExit((reason) => {
			reasons.push(`first:${reason}`);
			unsubscribeFirst();
		});
		session.onExit((reason) => reasons.push(`second:${reason}`));

		session.terminate("workspace closed");

		expect(reasons).toEqual([
			"first:workspace closed",
			"second:workspace closed",
		]);
		expect(session.isDestroyed).toBe(true);
		expect(controlSessions.has("same-name")).toBe(false);
	});

	test("an old delayed cleanup cannot remove a same-name replacement", () => {
		const oldSession = new ControlSession("same-name");
		const replacement = new ControlSession("same-name");
		controlSessions.set("same-name", replacement);

		oldSession.destroy();

		expect(controlSessions.get("same-name")).toBe(replacement);
		expect(replacement.isDestroyed).toBe(false);
	});
});
