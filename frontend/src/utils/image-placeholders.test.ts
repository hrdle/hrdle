import { describe, expect, it } from "bun:test";
import { withoutImagePlaceholders } from "./image-placeholders";

describe("withoutImagePlaceholders", () => {
	it("leaves the words of a turn that came with images", () => {
		expect(withoutImagePlaceholders("[Image #3] これって何？")).toBe("これって何？");
	});

	it("leaves nothing of a turn that was only images", () => {
		expect(withoutImagePlaceholders(" [Image #9] [Image #10]")).toBe("");
	});

	it("keeps line breaks between the words", () => {
		expect(withoutImagePlaceholders("first\n[Image #1] second")).toBe("first\nsecond");
	});
});
