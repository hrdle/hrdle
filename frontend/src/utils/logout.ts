import * as api from "../services/api";
import { storageKey } from "./app-storage";
import { leaveUnasked } from "./leave-page";
import { clearSpaceOrigins, SPACE_ORIGINS_KEY } from "./space-origins";

/**
 * What stays in this browser after logging out: how the app looks and behaves.
 * Everything else goes, so a key added later is removed until it is listed
 * here. Not listed on purpose: anything naming a session, a path or a file, or
 * holding what was typed.
 */
export const KEPT_SETTINGS = [
	"theme",
	"noise",
	"language",
	"ui-scale",
	"device-id",
	"first-view",
	"dashboard-side",
	"workspace-board",
	"main-spaces-panel",
	"main-opened-at",
	"history-sidebar-width",
	"server-charts-expanded",
	"changes-source",
	"changes-display",
	"wordwrap",
	"fontsize",
	"conversation-font-size",
	"terminal-new-session-font-size",
	"voice-auto-send",
	"floating-keyboard-visible",
	"tablet-keyboard-size",
	"tablet-keyboard-spot",
	"keyboard-put-away-swipe",
	"keyboard-put-away-button",
	"keyboard-eight-way",
	"keyboard-layer-flick",
	"keyboard-mozc-on",
	"keyboard-vibration",
	"keyboard-predict-keys",
	"keyboard-predict-strongly",
	"keyboard-measure-taps",
	"keyboard-pc-layout",
	"keyboard-engine-not-kept",
	"keyboard-engine-broken",
	"cell-renderer-failures",
	"notices-dismissed",
	"longpress-hint-seen",
	"onboarding-completed",
	"onboarding-sessionlist-completed",
	"onboarding-main-card-completed",
	"onboarding-main-chat-completed",
	"onboarding-lamps-completed",
] as const;

// The list of origins still to be cleared outlives the logout that could not reach them.
const KEPT_KEYS = new Set<string>([...KEPT_SETTINGS.map(storageKey), SPACE_ORIGINS_KEY]);

/** The app's own files and the keyboard's model, which are the same for everyone. */
const isKeptCache = (name: string) =>
	name.includes("-precache-") || name === "katex-cache" || name === storageKey("keyboard-model");

export function clearStoredData(): void {
	try {
		for (const key of Object.keys(localStorage)) if (!KEPT_KEYS.has(key)) localStorage.removeItem(key);
		sessionStorage.clear();
	} catch {
		// No storage in this browser, so nothing in it.
	}
}

async function clearCaches(): Promise<void> {
	if (typeof caches === "undefined") return;
	const names = await caches.keys();
	await Promise.all(names.filter((n) => !isKeptCache(n)).map((n) => caches.delete(n)));
}

/**
 * Stops pushes to this browser and takes down the notifications it still
 * shows. The server is not told: its next push to the dead endpoint is refused
 * and it drops the subscription then.
 */
async function stopPush(): Promise<void> {
	const registration = await navigator.serviceWorker?.getRegistration();
	if (!registration) return;
	try {
		for (const n of await registration.getNotifications()) n.close();
		const subscription = await registration.pushManager?.getSubscription();
		if (subscription && !(await subscription.unsubscribe())) throw new Error("not unsubscribed");
	} catch {
		// The subscription goes with its worker; the next load registers a new one.
		await registration.unregister();
	}
}

/** The longest logging out waits for what a dead connection could hold up. */
const WAIT_MS = 3000;

function leave() {
	leaveUnasked();
	// Rendering goes on until the page is gone, and some of it saves what is on screen.
	window.addEventListener("pagehide", clearStoredData);
	// A page kept for the back button would come back with everything on it.
	window.addEventListener("pageshow", (e) => e.persisted && window.location.replace("/"));
	window.location.replace("/");
}

/**
 * Logs this browser out and loads the page again, which is what closes the
 * sockets and drops the drafts and transcripts held in memory. The token goes
 * first, and nothing after it can fail the rest.
 */
export async function logOutThisDevice(): Promise<void> {
	const token = api.getAuthToken();
	clearStoredData();
	await Promise.race([
		Promise.allSettled([token ? api.logout(token) : null, clearSpaceOrigins(), stopPush(), clearCaches()]),
		new Promise((resolve) => setTimeout(resolve, WAIT_MS)),
	]);
	clearStoredData();
	leave();
}

/** Leaves this tab too when another one logs out, which is all that removes the token. */
export function followLogout(): void {
	window.addEventListener("storage", (e) => {
		if (e.key !== storageKey("token") || e.newValue !== null) return;
		// A frozen tab hears of it late, when someone may have logged in again.
		if (api.getAuthToken()) {
			leaveUnasked();
			window.location.reload();
		} else {
			clearStoredData();
			leave();
		}
	});
}
