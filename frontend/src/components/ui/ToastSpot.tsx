import { type ReactNode, useLayoutEffect, useRef } from "react";
import { keyboardBox, subscribeKeyboardBox } from "../../keyboard/on-screen";
import { placeToast } from "./toast-place";

/**
 * Where a toast stands: at the place `className` gives it, unless Hrdle's
 * keyboard is there (`placeToast`). Every toast goes through this one, so all
 * of them get out of the keyboard's way alike.
 */
export function ToastSpot({ className, children, ...attrs }: { className: string; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);

	const place = () => {
		const el = ref.current;
		if (!el) return;
		// Measured where it would stand by itself. Nothing is painted in between.
		el.removeAttribute("style");
		const spot = placeToast(el.getBoundingClientRect(), keyboardBox(), { width: window.innerWidth, height: window.innerHeight });
		if (!spot) return;
		if ("top" in spot) {
			Object.assign(el.style, { top: `${spot.top}px`, bottom: "auto" });
		} else {
			Object.assign(el.style, { left: `${spot.left}px`, width: `${spot.width}px`, right: "auto", translate: "none" });
		}
	};
	const placeRef = useRef(place);
	placeRef.current = place;

	useLayoutEffect(() => placeRef.current());
	useLayoutEffect(() => {
		const again = () => placeRef.current();
		const unsubscribe = subscribeKeyboardBox(again);
		window.addEventListener("resize", again);
		return () => {
			unsubscribe();
			window.removeEventListener("resize", again);
		};
	}, []);

	return (
		<div {...attrs} ref={ref} className={`pointer-events-none fixed ${className}`}>
			{children}
		</div>
	);
}
