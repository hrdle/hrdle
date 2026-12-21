import { useCallback, useEffect, useRef, useState } from "react";
import type { PaneCover, PaneDemand, PaneViewport, TmuxLayoutNode } from "../../../shared/types";
import {
	declareClient,
	dropSessionSubscription,
	ensureConnection,
	redeclareClient,
	registerVisibilityListener,
	sendSessionMessage,
	setMuxCallbacks,
	subscribeWhenReady,
} from "../services/mux-connection";

interface UseMultiplexedTerminalOptions {
	sessionId: string;
	/** Immutable live-session identity (herdr workspace id). Session names can
	 * be reused after deletion, so this forces a fresh mux subscription. */
	sessionInstanceId?: string;
	token?: string | null;
	/** When false, suppress the live terminal subscription (remote-control mode,
	 * PC-only): Hrdle never opens a control stream, so the local herdr client
	 * keeps ownership of the terminal. Other operations are unaffected. */
	live?: boolean;
	// Multi-server: the WS base URL ("wss://host:port") of the active peer.
	// Defaults to the hub (window.location.host).
	peerWsBase?: string | null;
	onPaneViewport?: (blockId: string, viewport: PaneViewport) => void;
	/**
	 * `coverApplied`: the server sizes a pane's PTY by the cover a resize carries.
	 * `keyboardBeside`: it laid the panes out with the keyboard above or below
	 * them, the cover leaving a pane no usable part.
	 */
	onLayoutChange?: (
		layout: TmuxLayoutNode,
		zoomedPaneId: string | null,
		coverApplied: boolean,
		keyboardBeside: boolean,
	) => void;
	onHookEvent?: (
		event: string,
		cwd?: string,
		sessionId?: string,
		data?: Record<string, unknown>,
		message?: string,
		/** The G2 glasses are already showing this event; do not also notify. */
		deliveredToGlasses?: boolean,
	) => void;
	onConnect?: () => void;
	onDisconnect?: () => void;
	onSessionExit?: (reason: string, movedTo?: string) => void;
	onError?: (error: string, blockId?: string) => void;
}

interface UseMultiplexedTerminalReturn {
	isConnected: boolean;
	/**
	 * The session `isConnected` is true of, or null.
	 *
	 * `isConnected` alone lags a session switch by a render: it still reads
	 * true, from the session being left, in the commit that asks for the new
	 * one. Anything sent on the strength of it then is refused as "Not
	 * subscribed to session".
	 */
	connectedSessionId: string | null;
	/**
	 * This host is restarting herdr and every pane PTY with it. The socket
	 * stays up throughout, so without this the UI has no way to tell that the
	 * terminal it is showing has stopped being live.
	 */
	connect: () => void;
	disconnect: () => void;
	sendInput: (blockId: string, data: string) => void;
	/** `cover`: what the client draws over the window's bottom right. */
	resize: (cols: number, rows: number, active?: boolean, cover?: PaneCover) => void;
	claimActiveSize: () => void;
	splitPane: (blockId: string, direction: "h" | "v") => void;
	closePane: (blockId: string) => void;
	resizePane: (blockId: string, cols: number, rows: number) => void;
	selectPane: (blockId: string) => void;
	adjustPane: (
		blockId: string,
		direction: "L" | "R" | "U" | "D",
		amount: number,
	) => void;
	setSplitRatios: (
		entries: Array<{
			paneA: string;
			paneB: string;
			dir: "h" | "v";
			ratio: number;
		}>,
		cover?: PaneCover | null,
	) => void;
	equalizePanes: (direction: "horizontal" | "vertical") => void;
	sendClientInfo: (deviceType: "mobile" | "tablet") => void;
	// Report the sizes at which this client currently renders each pane it shows
	// (per-client sizing). Additive to `resize`; the server reconciles one PTY
	// size per pane across clients.
	sendPaneDemands: (demands: Record<string, PaneDemand>) => void;
	// Ask the server for the viewport `offset` rows above the live edge.
	// offset=0 == live mode; the server will keep pushing unsolicited
	// updates whenever output arrives. offset>0 silences unsolicited pushes
	// until the next request-viewport.
	requestViewport: (blockId: string, offset: number) => void;
	zoomPane: (blockId: string, zoomed?: boolean) => void;
}

export function useMultiplexedTerminal(
	options: UseMultiplexedTerminalOptions,
): UseMultiplexedTerminalReturn {
	const { sessionId, sessionInstanceId, token, peerWsBase } = options;
	const [isConnected, setIsConnected] = useState(false);
	const [connectedSessionId, setConnectedSessionId] = useState<string | null>(
		null,
	);
	/** True between this host's `herdr restarting` and `restored` broadcasts. */

	const onPaneViewportRef = useRef(options.onPaneViewport);
	const onLayoutChangeRef = useRef(options.onLayoutChange);
	const onHookEventRef = useRef(options.onHookEvent);
	const onConnectRef = useRef(options.onConnect);
	const onDisconnectRef = useRef(options.onDisconnect);
	const onSessionExitRef = useRef(options.onSessionExit);
	const onErrorRef = useRef(options.onError);

	onPaneViewportRef.current = options.onPaneViewport;
	onLayoutChangeRef.current = options.onLayoutChange;
	onHookEventRef.current = options.onHookEvent;
	onConnectRef.current = options.onConnect;
	onDisconnectRef.current = options.onDisconnect;
	onSessionExitRef.current = options.onSessionExit;
	onErrorRef.current = options.onError;

	useEffect(() => {
		setMuxCallbacks({
			onPaneViewport: (p, v) => onPaneViewportRef.current?.(p, v),
			onLayoutChange: (l, z, c, b) => onLayoutChangeRef.current?.(l, z, c, b),
			onHookEvent: (e, c, s, d, m, g) =>
				onHookEventRef.current?.(e, c, s, d, m, g),
			onConnect: () => onConnectRef.current?.(),
			onDisconnect: () => onDisconnectRef.current?.(),
			onSessionExit: (reason, movedTo) => onSessionExitRef.current?.(reason, movedTo),
			onError: (e, p) => onErrorRef.current?.(e, p),
			setIsConnected: (v) => {
				setIsConnected(v);
				setConnectedSessionId(v ? sessionId : null);
			},
			sessionId,
			sessionInstanceId,
			live: options.live ?? true,
		});
	});

	// Re-declare visibility whenever the page is shown or hidden. Putting a
	// device down must drop it out of the glasses focus election —
	// otherwise a tablet left on a session would keep stealing the glasses from
	// the phone in the user's hand.
	useEffect(() => {
		const onVisibilityChange = () => redeclareClient();
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () =>
			document.removeEventListener("visibilitychange", onVisibilityChange);
	}, []);

	useEffect(() => {
		// On a peer switch ensureConnection force closes and reconnects, so
		// subscribeToSession runs once the connection is back (onopen/ready)
		if (peerWsBase !== undefined) {
			ensureConnection(token, peerWsBase);
		}
		subscribeWhenReady(sessionId, sessionInstanceId);
	}, [sessionId, sessionInstanceId, token, peerWsBase]);

	const connect = useCallback(() => {
		registerVisibilityListener();
		ensureConnection(token, peerWsBase);
		subscribeWhenReady(sessionId, sessionInstanceId);
	}, [sessionId, sessionInstanceId, token, peerWsBase]);

	const disconnect = useCallback(() => {
		dropSessionSubscription();
		setIsConnected(false);
		setConnectedSessionId(null);
	}, []);

	const sendInput = useCallback((blockId: string, data: string) => {
		const bytes = new TextEncoder().encode(data);
		const base64 = uint8ArrayToBase64(bytes);
		sendSessionMessage({ type: "input", blockId, data: base64 });
	}, []);

	// Last size we sent, so a tap can re-claim ownership at the current size.
	const lastResizeRef = useRef<{ cols: number; rows: number; cover?: PaneCover } | null>(null);
	const resize = useCallback(
		(cols: number, rows: number, active?: boolean, cover?: PaneCover) => {
			lastResizeRef.current = { cols, rows, cover };
			sendSessionMessage({ type: "resize", cols, rows, active, cover });
		},
		[],
	);

	// Claim the session size for this client (tap-to-resize): re-send the last
	// size with `active`, so the device being tapped owns the shared size.
	const claimActiveSize = useCallback(() => {
		const last = lastResizeRef.current;
		if (!last) return;
		sendSessionMessage({ type: "resize", cols: last.cols, rows: last.rows, active: true, cover: last.cover });
	}, []);

	const splitPane = useCallback((blockId: string, direction: "h" | "v") => {
		sendSessionMessage({ type: "split", blockId, direction });
	}, []);

	const closePane = useCallback((blockId: string) => {
		sendSessionMessage({ type: "close-block", blockId });
	}, []);

	const resizePane = useCallback(
		(blockId: string, cols: number, rows: number) => {
			sendSessionMessage({ type: "resize-block", blockId, cols, rows });
		},
		[],
	);

	const selectPane = useCallback((blockId: string) => {
		sendSessionMessage({ type: "select-block", blockId });
	}, []);

	const adjustPane = useCallback(
		(blockId: string, direction: "L" | "R" | "U" | "D", amount: number) => {
			sendSessionMessage({ type: "adjust-block", blockId, direction, amount });
		},
		[],
	);

	// Set several split ratios atomically (one server relayout). Each entry
	// targets the split whose divider separates paneA from paneB; ratio =
	// paneA's side's share, 0..1.
	const setSplitRatios = useCallback(
		(
			entries: Array<{
				paneA: string;
				paneB: string;
				dir: "h" | "v";
				ratio: number;
			}>,
			cover?: PaneCover | null,
		) => {
			if (entries.length === 0) return;
			sendSessionMessage(
				cover === undefined ? { type: "set-split-ratios", entries } : { type: "set-split-ratios", entries, cover },
			);
		},
		[],
	);

	const equalizePanes = useCallback((direction: "horizontal" | "vertical") => {
		sendSessionMessage({ type: "equalize-blocks", direction });
	}, []);

	const sendClientInfo = useCallback(
		(deviceType: "mobile" | "tablet") => {
			declareClient(deviceType);
		},
		[],
	);

	const sendPaneDemands = useCallback(
		(demands: Record<string, PaneDemand>) => {
			sendSessionMessage({ type: "pane-demands", demands });
		},
		[],
	);

	const requestViewport = useCallback((blockId: string, offset: number) => {
		sendSessionMessage({ type: "request-viewport", blockId, offset });
	}, []);

	const zoomPane = useCallback((blockId: string, zoomed?: boolean) => {
		sendSessionMessage({ type: "zoom-block", blockId, zoomed });
	}, []);

	return {
		isConnected,
		connectedSessionId,
		connect,
		disconnect,
		sendInput,
		resize,
		claimActiveSize,
		splitPane,
		closePane,
		resizePane,
		selectPane,
		adjustPane,
		setSplitRatios,
		equalizePanes,
		sendClientInfo,
		sendPaneDemands,
		requestViewport,
		zoomPane,
	};
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
}
