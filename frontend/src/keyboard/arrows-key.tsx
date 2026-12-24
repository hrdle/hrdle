import type { RowFlick, RowKey } from "./SoftKeyboard";

/** Where each arrow is on the key's face: at the side it is flicked to. Left, up, right, down. */
const FACE = [
	["←", "left-[18%] top-1/2"],
	["↑", "left-1/2 top-[27%]"],
	["→", "left-[82%] top-1/2"],
	["↓", "left-1/2 top-[73%]"],
] as const;

type Arrow = Omit<RowFlick, "face">;

/**
 * The four arrows as one key, flicked to the side it is to go. Its guide keeps
 * off what the arrows move: seen through, and above `above` where there is one.
 */
export function arrowsKey(
	name: string,
	arrows: { left: Arrow; up: Arrow; right: Arrow; down: Arrow },
	above?: () => Element | null,
): RowKey {
	const { left, up, right, down } = arrows;
	return {
		id: "arrows",
		name,
		span: 1.5,
		label: FACE.map(([face, at]) => (
			<span key={face} className={`absolute -translate-x-1/2 -translate-y-1/2 text-[14px] leading-none ${at}`}>
				{face}
			</span>
		)),
		repeats: true,
		guide: { clear: true, above },
		flicks: [left, up, right, down].map((a, i) => ({ ...a, face: FACE[i][0] })),
	};
}
