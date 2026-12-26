import type { IndicatorState } from '../../../shared/types';

// Temporary indicatorState override driven by hook events
// ccSessionId -> { state, expiresAt }
const stateOverrides = new Map<string, { state: IndicatorState; expiresAt: number; toolName?: string }>();
// The TTL is a safety valve; Stop and PostToolUse/PreToolUse overwrite it explicitly.
const OVERRIDE_TTL = 24 * 60 * 60_000; // 24 hours
// `/api/notify` is intentionally unauthenticated (local hooks call into it),
// so a network attacker can flood the endpoint with arbitrary session_ids to
// blow up `stateOverrides`. Validate the id format and bound the Map size so a
// flood costs O(MAX) memory rather than O(requests).
const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_OVERRIDE_ENTRIES = 500;

function evictStateOverrides(): void {
  const now = Date.now();
  for (const [key, entry] of stateOverrides) {
    if (entry.expiresAt <= now) stateOverrides.delete(key);
  }
  while (stateOverrides.size > MAX_OVERRIDE_ENTRIES) {
    const oldest = stateOverrides.keys().next().value;
    if (oldest === undefined) break;
    stateOverrides.delete(oldest);
  }
}

/**
 * session_id must look like a real agent session id (Claude/Codex UUIDs,
 * herdr workspace labels); anything else is ignored.
 */
export function setIndicatorOverride(ccSessionId: string, state: IndicatorState, toolName?: string): void {
  if (!SESSION_ID_RE.test(ccSessionId)) return;
  evictStateOverrides();
  stateOverrides.set(ccSessionId, { state, expiresAt: Date.now() + OVERRIDE_TTL, toolName });
}

/** Applies the override when the session list is built */
export function getIndicatorOverride(ccSessionId: string): { state: IndicatorState; toolName?: string } | null {
  const override = stateOverrides.get(ccSessionId);
  if (!override) return null;
  if (Date.now() > override.expiresAt) {
    stateOverrides.delete(ccSessionId);
    return null;
  }
  return { state: override.state, toolName: override.toolName };
}
