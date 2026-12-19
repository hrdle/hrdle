import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";

/**
 * A button that is only an icon. Always 44 real pixels square, however small
 * the glyph: the visible part of a bar's button is the icon, the part a finger
 * has to find is this.
 */
export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
	/** Read aloud, and shown on hover. Required: an icon has no words of its own. */
	label: string;
	icon: ReactNode;
	/** A latched state (a toggle in a toolbar): drawn on a surface. */
	active?: boolean;
}

export const ICON_BUTTON_CLASS =
	"inline-flex h-tap w-tap shrink-0 select-none items-center justify-center rounded-control text-th-text-secondary transition-colors hover:bg-th-surface-hover hover:text-th-text active:bg-th-surface-active focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-th-text disabled:cursor-not-allowed disabled:opacity-45 [&_svg]:h-[18px] [&_svg]:w-[18px]";

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
	{ label, icon, active = false, className = "", type = "button", ...rest },
	ref,
) {
	return (
		<button
			ref={ref}
			type={type}
			aria-label={label}
			title={label}
			aria-pressed={active || undefined}
			className={`${ICON_BUTTON_CLASS}${active ? " bg-th-surface-active text-th-text" : ""} ${className}`}
			{...rest}
		>
			{icon}
		</button>
	);
});
