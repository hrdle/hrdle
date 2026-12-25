import { storageKey } from "../utils/app-storage";
export const API_BASE = import.meta.env.VITE_API_URL || "";
const TOKEN_KEY = storageKey("token");

// Get auth token from localStorage
export function getAuthToken(): string | null {
	return localStorage.getItem(TOKEN_KEY);
}

/**
 * What `fetch` itself rejected with. Marked where it is caught, because the
 * error does not say so: each engine words it its own way, and Safari's may be
 * the system's text in the person's language.
 */
const failedFetches = new WeakSet<TypeError>();

/** Whether a request got no answer: it timed out, or the server was not reached. */
export function isTransientNetworkError(err: unknown): boolean {
	// AbortError from fetchWithTimeout
	if (err instanceof DOMException && err.name === "AbortError") return true;
	return err instanceof TypeError && failedFetches.has(err);
}

// Fetch with timeout using AbortController
export async function fetchWithTimeout(
	url: string,
	options: RequestInit = {},
	timeoutMs = 10000,
): Promise<Response> {
	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
	const abort = () => controller.abort();
	if (options.signal?.aborted) abort();
	options.signal?.addEventListener("abort", abort);

	try {
		return await fetch(url, {
			...options,
			signal: controller.signal,
		});
	} catch (err) {
		if (err instanceof TypeError) failedFetches.add(err);
		throw err;
	} finally {
		clearTimeout(timeoutId);
		options.signal?.removeEventListener("abort", abort);
	}
}

// Authenticated fetch - automatically adds auth header if token exists
export async function authFetch(
	url: string,
	options: RequestInit = {},
	timeoutMs = 10000,
): Promise<Response> {
	const token = getAuthToken();
	const headers = new Headers(options.headers);

	if (token) {
		headers.set("Authorization", `Bearer ${token}`);
	}

	return fetchWithTimeout(url, { ...options, headers }, timeoutMs);
}

// Auth API helpers

/** Whether the server asks for a password. Throws where it did not say: an error is not a "no". */
export async function isAuthRequired(): Promise<boolean> {
	const res = await fetchWithTimeout(`${API_BASE}/api/auth/required`);
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const data = await res.json();
	if (typeof data?.required !== "boolean") throw new Error("Unexpected answer");
	return data.required;
}

// Login with password
export async function login(password: string): Promise<{ token: string }> {
	const res = await fetchWithTimeout(`${API_BASE}/api/auth/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ password }),
	});

	if (!res.ok) {
		const error = await res.json().catch(() => ({ error: "Login failed" }));
		throw new Error(error.error || "Login failed");
	}

	return res.json();
}

export async function logout(token: string) {
	const res = await fetchWithTimeout(`${API_BASE}/api/auth/logout`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
	});

	if (!res.ok) {
		throw new Error("Logout failed");
	}

	return res.json();
}

/** Whether the server takes this token. Throws where it did not say. */
export async function isTokenAccepted(token: string): Promise<boolean> {
	const res = await fetchWithTimeout(`${API_BASE}/api/auth/me`, {
		headers: {
			Authorization: `Bearer ${token}`,
		},
	});

	if (res.status === 401) return false;
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return true;
}
