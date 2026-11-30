import { describe, expect, it } from "bun:test";
import { LOCAL_PEER_ID } from "../../../shared/types";
import { toolImageSrc } from "./tool-image-src";

describe("toolImageSrc", () => {
	const file = { mediaType: "image/png", filename: "tool-abc.png" };

	it("reads a local conversation's image from this server", () => {
		expect(toolImageSrc(file, undefined)).toBe("/api/images/tool-abc.png");
		expect(toolImageSrc(file, LOCAL_PEER_ID)).toBe("/api/images/tool-abc.png");
	});

	it("reads a peer's image through this server's relay", () => {
		expect(toolImageSrc(file, "p_1")).toBe("/api/images/peer/p_1/tool-abc.png");
	});

	it("inlines an image that still carries its bytes", () => {
		expect(toolImageSrc({ mediaType: "image/png", data: "AAA" }, "p_1")).toBe(
			"data:image/png;base64,AAA",
		);
	});

	it("has nothing to show for an image with neither", () => {
		expect(toolImageSrc({ mediaType: "image/png" }, undefined)).toBeNull();
	});
});
