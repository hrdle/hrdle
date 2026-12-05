import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SpaceSummary } from '../../../../shared/types';
import { IDENTITY } from '../../../../shared/identity';
import { atomicWriteFile, createMutationLock } from '../../utils/storage';

/**
 * How the person arranged their spaces: the order of the list and which ones
 * they took off it. Kept in the main's folder rather than hrdle's data
 * directory, because it belongs with the spaces and travels with them.
 */
export interface SpaceMenuState {
  order: string[];
  hidden: string[];
}

/** hrdle's own folder inside the main's, beside the spaces it arranges. */
export const SPACE_MENU_FILE = `.${IDENTITY.binaryName}/spaces.json`;

const withLock = createMutationLock();

function menuPath(folder: string): string {
  return join(folder, SPACE_MENU_FILE);
}

export async function readSpaceMenu(folder: string): Promise<SpaceMenuState> {
  try {
    const raw = JSON.parse(await readFile(menuPath(folder), 'utf-8'));
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    return { order: strings(raw.order), hidden: strings(raw.hidden) };
  } catch {
    return { order: [], hidden: [] };
  }
}

export function updateSpaceMenu(
  folder: string,
  fn: (state: SpaceMenuState) => SpaceMenuState,
): Promise<SpaceMenuState> {
  return withLock(async () => {
    const next = fn(await readSpaceMenu(folder));
    await mkdir(dirname(menuPath(folder)), { recursive: true });
    await atomicWriteFile(menuPath(folder), `${JSON.stringify(next, null, 2)}\n`);
    return next;
  });
}

/**
 * The list as the person sees it. `spaces` arrives newest first; one the
 * person has never placed goes on top, since a space just made is the one
 * about to be opened, and the rest keep the order they were put in.
 */
export function arrangeSpaces(
  spaces: SpaceSummary[],
  state: SpaceMenuState,
): { spaces: SpaceSummary[]; hidden: SpaceSummary[] } {
  const hiddenSet = new Set(state.hidden);
  const rank = new Map(state.order.map((name, i) => [name, i]));
  const shown = spaces.filter((s) => !hiddenSet.has(s.name));
  const unplaced = shown.filter((s) => !rank.has(s.name));
  const placed = shown
    .filter((s) => rank.has(s.name))
    .sort((a, b) => (rank.get(a.name) ?? 0) - (rank.get(b.name) ?? 0));
  return { spaces: [...unplaced, ...placed], hidden: spaces.filter((s) => hiddenSet.has(s.name)) };
}

/** Record the visible list's new order; hidden spaces keep their place in `order` out of view. */
export function withOrder(state: SpaceMenuState, names: string[]): SpaceMenuState {
  const rest = state.order.filter((n) => !names.includes(n));
  return { ...state, order: [...names, ...rest] };
}

export function withHidden(state: SpaceMenuState, name: string, hidden: boolean): SpaceMenuState {
  const others = state.hidden.filter((n) => n !== name);
  return { ...state, hidden: hidden ? [...others, name] : others };
}

/** Forget a deleted space, so a new one given its name starts unplaced and shown. */
export function withoutSpace(state: SpaceMenuState, name: string): SpaceMenuState {
  return { order: state.order.filter((n) => n !== name), hidden: state.hidden.filter((n) => n !== name) };
}
