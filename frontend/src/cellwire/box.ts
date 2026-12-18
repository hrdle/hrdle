/**
 * Box drawing (U+2500-257F) and block elements (U+2580-259F) drawn as shapes
 * filling the cell, as xterm.js's customGlyphs does: from a font, `─` stops
 * short of the cell's edges and a frame of them is a dotted line.
 */

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

// Per code point from U+2500: up, right, down, left; 0 none, 1 light, 2 heavy, 3 double.
// `d` marks a dashed line (its weight in the next char, its dash count after),
// `a` a rounded corner, `x` a diagonal.
const BOX = [
	"0101", "0202", "1010", "2020", "d13h", "d23h", "d13v", "d23v", "d14h", "d24h", "d14v", "d24v",
	"0110", "0210", "0120", "0220", "0011", "0012", "0021", "0022", "1100", "1200", "2100", "2200",
	"1001", "1002", "2001", "2002", "1110", "1210", "2110", "1120", "2120", "2210", "1220", "2220",
	"1011", "1012", "2011", "1021", "2021", "2012", "1022", "2022", "0111", "0112", "0211", "0212",
	"0121", "0122", "0221", "0222", "1101", "1102", "1201", "1202", "2101", "2102", "2201", "2202",
	"1111", "1112", "1211", "1212", "2111", "1121", "2121", "2112", "2211", "1122", "1221", "2212",
	"1222", "2122", "2221", "2222", "d12h", "d22h", "d12v", "d22v", "0303", "3030", "0310", "0130",
	"0330", "0013", "0031", "0033", "1300", "3100", "3300", "1003", "3001", "3003", "1310", "3130",
	"3330", "1013", "3031", "3033", "0313", "0131", "0333", "1303", "3101", "3303", "1313", "3131",
	"3333", "a", "a", "a", "a", "x", "x", "x", "0001", "1000", "0100", "0010", "0002", "2000",
	"0200", "0020", "0201", "1020", "0102", "2010",
];
const ARC: Record<number, [number, number]> = { 0x256d: [1, 1], 0x256e: [-1, 1], 0x256f: [-1, -1], 0x2570: [1, -1] };

export function isCustomGlyph(cp: number): boolean {
	return cp >= 0x2500 && cp <= 0x259f;
}

/** Draws `cp` into the cell at (x, y) in the current fill style. Returns false for anything it does not draw. */
export function drawCustomGlyph(ctx: Ctx, cp: number, x: number, y: number, w: number, h: number): boolean {
	if (cp >= 0x2580 && cp <= 0x259f) return drawBlock(ctx, cp, x, y, w, h);
	if (cp < 0x2500 || cp >= 0x2580) return false;
	const spec = BOX[cp - 0x2500];
	if (!spec) return false;
	const light = Math.max(1, Math.round(w / 9));
	const heavy = light * 2;
	const cx = x + Math.floor(w / 2);
	const cy = y + Math.floor(h / 2);
	if (spec === "a") {
		const [sx, sy] = ARC[cp];
		const r = Math.min(w, h) / 2;
		ctx.save();
		ctx.lineWidth = light;
		ctx.strokeStyle = ctx.fillStyle;
		ctx.beginPath();
		const ox = cx + light / 2 - (light % 2) / 2;
		const oy = cy + light / 2 - (light % 2) / 2;
		const ex = sx > 0 ? x + w : x;
		const ey = sy > 0 ? y + h : y;
		ctx.moveTo(ex, oy);
		ctx.arcTo(ox, oy, ox, ey, r);
		ctx.lineTo(ox, ey);
		ctx.stroke();
		ctx.restore();
		return true;
	}
	if (spec === "x") {
		ctx.save();
		ctx.lineWidth = light;
		ctx.strokeStyle = ctx.fillStyle;
		ctx.beginPath();
		if (cp !== 0x2572) {
			ctx.moveTo(x + w, y);
			ctx.lineTo(x, y + h);
		}
		if (cp !== 0x2571) {
			ctx.moveTo(x, y);
			ctx.lineTo(x + w, y + h);
		}
		ctx.stroke();
		ctx.restore();
		return true;
	}
	if (spec[0] === "d") {
		const t = spec[1] === "2" ? heavy : light;
		const n = Number(spec[2]);
		if (spec[3] === "h") {
			const step = w / n;
			for (let i = 0; i < n; i++) ctx.fillRect(Math.round(x + i * step), cy - Math.floor(t / 2), Math.max(1, Math.round(step / 2)), t);
		} else {
			const step = h / n;
			for (let i = 0; i < n; i++) ctx.fillRect(cx - Math.floor(t / 2), Math.round(y + i * step), t, Math.max(1, Math.round(step / 2)));
		}
		return true;
	}
	const [u, r, d, l] = [...spec].map(Number);
	const gap = light;
	const vertical = (from: number, to: number, kind: number) => {
		if (!kind) return;
		if (kind === 3) {
			ctx.fillRect(cx - gap - Math.floor(light / 2), from, light, to - from);
			ctx.fillRect(cx + gap - Math.floor(light / 2), from, light, to - from);
			return;
		}
		const t = kind === 2 ? heavy : light;
		ctx.fillRect(cx - Math.floor(t / 2), from, t, to - from);
	};
	const horizontal = (from: number, to: number, kind: number) => {
		if (!kind) return;
		if (kind === 3) {
			ctx.fillRect(from, cy - gap - Math.floor(light / 2), to - from, light);
			ctx.fillRect(from, cy + gap - Math.floor(light / 2), to - from, light);
			return;
		}
		const t = kind === 2 ? heavy : light;
		ctx.fillRect(from, cy - Math.floor(t / 2), to - from, t);
	};
	// An arm meets the far edge of the line it joins, so a corner is closed and nothing sticks out.
	const span = (kind: number): [number, number] => {
		if (!kind) return [0, 0];
		if (kind === 3) return [-gap - Math.floor(light / 2), gap - Math.floor(light / 2) + light];
		const t = kind === 2 ? heavy : light;
		return [-Math.floor(t / 2), t - Math.floor(t / 2)];
	};
	const widest = (a: number, b: number): [number, number] => {
		const [a0, a1] = span(a);
		const [b0, b1] = span(b);
		return [Math.min(a0, b0), Math.max(a1, b1)];
	};
	const [h0, h1] = widest(l, r);
	const [v0, v1] = widest(u, d);
	const meetsH = l || r;
	const meetsV = u || d;
	vertical(y, cy + (meetsH ? h1 : 0), u);
	vertical(cy + (meetsH ? h0 : 0), y + h, d);
	horizontal(x, cx + (meetsV ? v1 : 0), l);
	horizontal(cx + (meetsV ? v0 : 0), x + w, r);
	return true;
}

function drawBlock(ctx: Ctx, cp: number, x: number, y: number, w: number, h: number): boolean {
	const rect = (fx: number, fy: number, fw: number, fh: number) => {
		const x0 = Math.round(x + fx * w);
		const y0 = Math.round(y + fy * h);
		ctx.fillRect(x0, y0, Math.round(x + (fx + fw) * w) - x0, Math.round(y + (fy + fh) * h) - y0);
	};
	if (cp === 0x2580) rect(0, 0, 1, 0.5);
	else if (cp >= 0x2581 && cp <= 0x2588) {
		const k = (cp - 0x2580) / 8;
		rect(0, 1 - k, 1, k);
	} else if (cp >= 0x2589 && cp <= 0x258f) {
		const k = (0x2590 - cp) / 8;
		rect(0, 0, k, 1);
	} else if (cp === 0x2590) rect(0.5, 0, 0.5, 1);
	else if (cp >= 0x2591 && cp <= 0x2593) {
		const alpha = ctx.globalAlpha;
		ctx.globalAlpha = alpha * ((cp - 0x2590) / 4);
		rect(0, 0, 1, 1);
		ctx.globalAlpha = alpha;
	} else if (cp === 0x2594) rect(0, 0, 1, 1 / 8);
	else if (cp === 0x2595) rect(7 / 8, 0, 1 / 8, 1);
	else {
		// Quadrants, as bits: upper left 1, upper right 2, lower left 4, lower right 8.
		const q = [4, 8, 1, 13, 9, 7, 11, 2, 6, 14][cp - 0x2596];
		if (q === undefined) return false;
		if (q & 1) rect(0, 0, 0.5, 0.5);
		if (q & 2) rect(0.5, 0, 0.5, 0.5);
		if (q & 4) rect(0, 0.5, 0.5, 0.5);
		if (q & 8) rect(0.5, 0.5, 0.5, 0.5);
	}
	return true;
}
