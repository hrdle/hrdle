export interface ToastAction {
	label: string;
	run: () => void;
}

export interface ToastItem {
	id: number;
	text: string;
	/** An error stays until dismissed and is read out at once. */
	error: boolean;
	actions: ToastAction[];
	/** How long it stays, with no pointer or focus on it. */
	ms: number;
}

export interface ToastInput {
	text: string;
	error?: boolean;
	actions?: ToastAction[];
	ms?: number;
}

/** More than this and the oldest goes: a stack of notes is a page, not a note. */
export const MAX_TOASTS = 3;
const DEFAULT_MS = 4000;
const WITH_ACTION_MS = 8000;
const ERROR_MS = 10_000;

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
	for (const l of listeners) l();
}

export function showToast(input: ToastInput): number {
	const id = nextId++;
	const actions = input.actions ?? [];
	const error = input.error ?? false;
	const ms = input.ms ?? (error ? ERROR_MS : actions.length > 0 ? WITH_ACTION_MS : DEFAULT_MS);
	items = [...items, { id, text: input.text, error, actions, ms }].slice(-MAX_TOASTS);
	emit();
	return id;
}

export function dismissToast(id: number): void {
	const next = items.filter((t) => t.id !== id);
	if (next.length === items.length) return;
	items = next;
	emit();
}

export function subscribeToasts(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function getToasts(): readonly ToastItem[] {
	return items;
}

/** For tests. */
export function resetToasts(): void {
	items = [];
	nextId = 1;
	emit();
}
