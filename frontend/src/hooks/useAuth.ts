import { useCallback, useEffect, useState } from "react";
import * as api from "../services/api";
import { storageKey } from "../utils/app-storage";
import { clearSpaceOrigins } from "../utils/space-origins";
import { ensurePushSubscription } from "../utils/webPush";

interface AuthState {
	token: string | null;
	isLoading: boolean;
	error: string | null;
	authRequired: boolean | null; // null = checking
}

const TOKEN_KEY = storageKey("token");
const RECHECK_MS = 3000;

export function useAuth() {
	const [state, setState] = useState<AuthState>({
		token: null,
		isLoading: true,
		error: null,
		authRequired: null,
	});

	const [checks, setChecks] = useState(0);

	// Check if auth is required and validate existing token
	// biome-ignore lint/correctness/useExhaustiveDependencies: `checks` asks for another check
	useEffect(() => {
		let timer: number | undefined;
		let gone = false;
		const checkAuth = async () => {
			try {
				const required = await api.isAuthRequired();
				if (gone) return;

				if (!required) {
					// No auth required
					setState({
						token: null,
						isLoading: false,
						error: null,
						authRequired: false,
					});
					return;
				}

				// Auth is required, check for existing token
				const token = localStorage.getItem(TOKEN_KEY);
				if (token) {
					// One refused stays where it is until the next login replaces it:
					// taking it out is how a logout tells the other tabs.
					const accepted = await api.isTokenAccepted(token);
					if (gone) return;
					setState({
						token: accepted ? token : null,
						isLoading: false,
						error: null,
						authRequired: true,
					});
				} else {
					// What a logout made offline could not reach.
					void clearSpaceOrigins();
					setState({
						token: null,
						isLoading: false,
						error: null,
						authRequired: true,
					});
				}
			} catch {
				// Not known until the server answers: taken as "no password", the
				// app would open without its login once the server is back.
				if (!gone) timer = window.setTimeout(checkAuth, RECHECK_MS);
			}
		};

		checkAuth();
		return () => {
			gone = true;
			window.clearTimeout(timer);
		};
	}, [checks]);

	/** Asks again, for a request refused with the token held here: it may have run out since. */
	const recheck = useCallback(() => setChecks((n) => n + 1), []);

	const login = useCallback(async (password: string) => {
		setState((s) => ({ ...s, isLoading: true, error: null }));
		try {
			const data = await api.login(password);
			localStorage.setItem(TOKEN_KEY, data.token);
			// The one at load was refused for want of the token.
			void ensurePushSubscription();
			setState((s) => ({
				...s,
				token: data.token,
				isLoading: false,
				error: null,
			}));
		} catch (error) {
			setState((s) => ({
				...s,
				isLoading: false,
				error: error instanceof Error ? error.message : "Login failed",
			}));
			throw error;
		}
	}, []);

	// Authenticated if: auth not required, or have valid token
	const isAuthenticated = state.authRequired === false || !!state.token;

	return {
		token: state.token,
		isLoading: state.isLoading,
		error: state.error,
		authRequired: state.authRequired,
		isAuthenticated,
		login,
		recheck,
	};
}
