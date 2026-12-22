import { expect, test } from "bun:test";
import { draftKey, getDraft, subscribeDrafts, updateDraft } from "./chat-drafts";

test("a draft is the block's, whichever session shows it", () => {
	const key = draftKey("block:a", undefined);
	updateDraft(key, () => ({ text: "half a thought" }));
	expect(getDraft(draftKey("block:a", "local")).text).toBe("half a thought");
	expect(getDraft(draftKey("block:a", "p_1")).text).toBe("");
	expect(getDraft(draftKey("block:b", undefined)).text).toBe("");
});

test("an upload that ends later is written to the draft it was made for", () => {
	const key = draftKey("block:c", undefined);
	updateDraft(key, () => ({ attachments: [{ key: "1", previewUrl: "blob:1", mediaType: "image/png" }] }));
	updateDraft(key, (d) => ({ attachments: d.attachments.map((a) => ({ ...a, path: "/tmp/1.png" })) }));
	expect(getDraft(key).attachments[0].path).toBe("/tmp/1.png");
});

test("an unchanged draft tells nobody, and an emptied one is the empty draft", () => {
	const key = draftKey("block:d", undefined);
	let told = 0;
	const stop = subscribeDrafts(() => told++);
	updateDraft(key, () => ({ text: "" }));
	expect(told).toBe(0);
	updateDraft(key, () => ({ text: "x" }));
	updateDraft(key, () => ({ text: "" }));
	expect(told).toBe(2);
	expect(getDraft(key)).toBe(getDraft("never written"));
	stop();
});

test("a prompt sent is kept with the draft, and goes from one to the other in one change", () => {
	const key = draftKey("block:e", undefined);
	const sent = [{ key: 1, text: "go", images: [], sending: true, at: 1, afterId: undefined, conversationId: null }];
	updateDraft(key, () => ({ text: "go" }));
	const seen: string[] = [];
	const stop = subscribeDrafts(() => seen.push(`${getDraft(key).text}|${getDraft(key).sent?.[0]?.text ?? ""}`));
	updateDraft(key, () => ({ text: "", sent }));
	updateDraft(key, () => ({ text: "go", sent: [] }));
	expect(seen).toEqual(["|go", "go|"]);
	updateDraft(key, () => ({ text: "" }));
	expect(getDraft(key)).toBe(getDraft("never written"));
	stop();
});
