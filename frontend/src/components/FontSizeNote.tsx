import { useEffect, useRef, useState } from "react";

const SHOWN_MS = 1200;

/** The text size, for a moment after it changes, over the middle of what it changes. */
export function FontSizeNote({ size }: { size: number }) {
	const [shown, setShown] = useState(false);
	const last = useRef(size);
	useEffect(() => {
		if (last.current === size) return;
		last.current = size;
		setShown(true);
		const timer = window.setTimeout(() => setShown(false), SHOWN_MS);
		return () => clearTimeout(timer);
	}, [size]);
	if (!shown) return null;
	return (
		<div
			data-testid="font-size-note"
			className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-30 bg-[var(--color-overlay)] light:bg-th-surface-active light:shadow-md px-4 py-2 rounded-lg pointer-events-none"
		>
			<span className="text-th-text text-lg font-medium">{size}px</span>
		</div>
	);
}
