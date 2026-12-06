/**
 * A link tapped inside the installed app opens in the app's own in-app view,
 * never in the browser the person keeps tabs in, and nothing a page can do
 * changes that: the PWA *is* Chrome, so an `intent://` addressed to Chrome is
 * loaded by Chrome in place (measured: it replaced the Hrdle page itself).
 *
 * So a tap asks instead - open here, copy, or share - and the share sheet is
 * the one route out that the platform hands to the person rather than to us.
 * In a browser tab the ordinary link is already right and is left alone.
 */

import { SELF_PEER_URL } from "../../../shared/types";
import { remotePeerId, requestOpenSpaces, spaceNameFromUrl } from "./spaces";
import { requestOpenWorkspace, workspaceIdFromUrl } from "./workspace-link";

export const LINK_MENU_EVENT = "hrdle:link-menu";

/** Exported for the test; components call `handleExternalLinkClick`. */
export function shouldOfferLinkMenu(standalone: boolean, url: string): boolean {
	return standalone && /^https?:\/\//i.test(url);
}

function isStandalone(): boolean {
	return (
		window.matchMedia?.("(display-mode: standalone)").matches === true ||
		(navigator as { standalone?: boolean }).standalone === true
	);
}

/**
 * Whose server a link belongs to. A peer's chat is written on the peer, so a
 * link there like `/spaces/habits/` means the peer's, not this server's.
 */
export interface LinkOwner {
	peerId?: string;
	/** The peer's origin, once the peer list has it. */
	origin?: string;
}

/** A peer's origin from its registered URL; nothing for this server or a bad URL. */
export function peerOrigin(url: string | undefined): string | undefined {
	if (!url || url === SELF_PEER_URL) return undefined;
	try {
		return new URL(url).origin;
	} catch {
		return undefined;
	}
}

/**
 * The href to put on a link from `owner`'s chat: a root-relative one is moved
 * onto the peer's origin, so opening it in a new tab reaches the peer too.
 */
export function ownedHref(href: string | undefined, owner: LinkOwner | undefined): string | undefined {
	if (!href || !owner?.origin || !href.startsWith("/") || href.startsWith("//")) return href;
	return `${owner.origin}${href}`;
}

/**
 * `onClick` for an anchor that leaves the app. The `href` stays the plain URL,
 * so long-press keeps the platform's own copy / open-in-new-tab.
 */
export function handleExternalLinkClick(
	e: {
		currentTarget: HTMLAnchorElement;
		preventDefault(): void;
	},
	owner?: LinkOwner,
): void {
	const url = e.currentTarget.href;
	const peerId = remotePeerId(owner?.peerId);
	// A peer's link is on the peer's origin once `ownedHref` has moved it there;
	// before the peer list arrives it is still relative, so on this one.
	const origin = (peerId && owner?.origin) || window.location.origin;
	// A space the main made opens in the app's own space view, on any screen.
	const space = spaceNameFromUrl(url, origin);
	if (space) {
		e.preventDefault();
		requestOpenSpaces(space, peerId);
		return;
	}
	// A workspace the main mentions in a report opens in place.
	const workspace = workspaceIdFromUrl(url, origin);
	if (workspace) {
		e.preventDefault();
		requestOpenWorkspace(workspace, peerId);
		return;
	}
	if (!shouldOfferLinkMenu(isStandalone(), url)) return;
	e.preventDefault();
	window.dispatchEvent(new CustomEvent(LINK_MENU_EVENT, { detail: url }));
}
