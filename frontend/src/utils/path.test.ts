import { describe, expect, test } from "bun:test";
import { workFolder } from "./path";

describe("workFolder", () => {
	test("keeps the last two levels", () => {
		expect(workFolder("/home/dev/repos/hrdle-wt/bun15-bench")).toBe("hrdle-wt/bun15-bench");
		expect(workFolder("/Users/dev/repos/hrdle")).toBe("repos/hrdle");
		expect(workFolder("/var/lib/thing/")).toBe("lib/thing");
	});

	test("shows a path that is already short whole", () => {
		expect(workFolder("/home/dev/main")).toBe("~/main");
		expect(workFolder("/home/dev/")).toBe("~");
		expect(workFolder("/etc/nginx")).toBe("/etc/nginx");
		expect(workFolder("/")).toBe("/");
		expect(workFolder(undefined)).toBe("");
	});

	test("is left out only when the title says all of it", () => {
		expect(workFolder("/home/dev/main", "main")).toBe("");
		// Two sessions can both be called "repo", and home is not its own name.
		expect(workFolder("/home/dev/work/repo", "repo")).toBe("work/repo");
		expect(workFolder("/home/m0a", "m0a")).toBe("~");
	});
});
