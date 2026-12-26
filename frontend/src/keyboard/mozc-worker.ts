/**
 * Mozc's converter off the page's thread. The page hands it the files, so what
 * is kept of them and how they arrive is the page's business.
 */

import type { MozcCall, MozcReply, MozcSegment } from "./mozc";

interface MozcModule {
	HEAPU8: Uint8Array;
	UTF8ToString(at: number): string;
	_malloc(size: number): number;
	_free(at: number): void;
	_mozc_web_alloc(size: number): number;
	_mozc_web_open(data: number, size: number): number;
	_mozc_web_convert(reading: number, lengths: number, count: number, before: number): number;
	_mozc_web_learn(reading: number, lengths: number, count: number, texts: number, before: number): number;
}

const scope = self as unknown as { onmessage: ((e: MessageEvent<MozcCall>) => void) | null; postMessage(reply: MozcReply): void };
const utf8 = new TextEncoder();
let mozc: MozcModule | null = null;

async function open({ script, wasm, data }: Extract<MozcCall, { type: "open" }>) {
	const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
	const { default: create } = (await import(/* @vite-ignore */ url)) as { default: (options: object) => Promise<MozcModule> };
	URL.revokeObjectURL(url);
	const next = await create({ wasmBinary: wasm, locateFile: (name: string) => name });
	const at = next._mozc_web_alloc(data.byteLength);
	next.HEAPU8.set(new Uint8Array(data), at);
	const failed = next._mozc_web_open(at, data.byteLength);
	if (failed) throw new Error(`mozc did not open (${failed})`);
	mozc = next;
}

/** Runs `call` with these in the module's memory, and takes them out again. */
function passing<T>(m: MozcModule, values: (string | readonly number[])[], call: (...at: number[]) => T): T {
	const places = values.map((value) => {
		const bytes = typeof value === "string" ? utf8.encode(`${value}\0`) : Uint8Array.from([...value, 0]);
		const at = m._malloc(bytes.length);
		m.HEAPU8.set(bytes, at);
		return at;
	});
	try {
		return call(...places);
	} finally {
		for (const at of places) m._free(at);
	}
}

function answer(call: Exclude<MozcCall, { type: "open" }>): MozcSegment[] | boolean {
	const m = mozc;
	if (!m) throw new Error("mozc is not open");
	if (call.type === "convert") {
		const { reading, before } = call;
		const json = passing(m, [reading, [], before], (r, l, b) => m.UTF8ToString(m._mozc_web_convert(r, l, 0, b)));
		const found = json ? (JSON.parse(json) as string[][]) : [];
		return found.map(([key, ...candidates]) => ({ reading: key, candidates: [...new Set(candidates)] }));
	}
	const { clauses, before } = call;
	const lengths = clauses.map((c) => [...c.reading].length);
	const texts = clauses.map((c) => c.text).join("\n");
	return passing(m, [clauses.map((c) => c.reading).join(""), lengths, texts, before], (r, l, t, b) => m._mozc_web_learn(r, l, lengths.length, t, b) === 1);
}

scope.onmessage = async ({ data: call }) => {
	try {
		if (call.type === "open") {
			await open(call);
			scope.postMessage({ id: call.id, ok: true });
		} else {
			scope.postMessage({ id: call.id, ok: true, result: answer(call) });
		}
	} catch (err) {
		// Never the call itself: it has what the person typed.
		scope.postMessage({ id: call.id, ok: false, error: err instanceof Error ? err.message : String(err) });
	}
};
