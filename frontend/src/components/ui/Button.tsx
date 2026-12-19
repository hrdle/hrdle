import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";

/**
 * primary: the lit key - the one thing a screen asks for. At most one per view.
 * secondary: everything else that is a button.
 * danger: a secondary whose verb cannot be taken back. Red text, never a red
 *   face: red light is the lamp's.
 * quiet: no edge, for a row of options or a Cancel beside a primary.
 */
export type ButtonVariant = "primary" | "secondary" | "danger" | "quiet";

const BASE =
	"relative inline-flex min-h-tap min-w-tap shrink-0 select-none items-center justify-center gap-2 rounded-control px-4 text-body font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-th-text disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-45";

const VARIANTS: Record<ButtonVariant, string> = {
	primary: "border border-key bg-key text-key-text hover:opacity-90 active:opacity-80",
	secondary:
		"border border-th-border bg-transparent text-th-text hover:bg-th-surface-hover active:bg-th-surface-active",
	// Mono and Phosphor have no hue to spare, so danger is the body's colour
	// there and is told by its heavier edge instead.
	danger:
		"border border-danger/40 bg-transparent text-danger hover:bg-danger/10 active:bg-danger/15 mono:border-2 mono:border-danger phosphor:border-2 phosphor:border-danger",
	quiet: "border border-transparent bg-transparent text-th-text-soft hover:bg-th-surface-hover hover:text-th-text active:bg-th-surface-active",
};

export function buttonClass(variant: ButtonVariant = "secondary", block = false): string {
	return `${BASE} ${VARIANTS[variant]}${block ? " w-full" : ""}`;
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: ButtonVariant;
	/** Full width, as in a sheet's footer. */
	block?: boolean;
	icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
	{ variant = "secondary", block = false, icon, className = "", type = "button", children, ...rest },
	ref,
) {
	return (
		<button
			ref={ref}
			type={type}
			className={`${buttonClass(variant, block)} ${className}`}
			{...rest}
		>
			{icon}
			{children}
		</button>
	);
});
