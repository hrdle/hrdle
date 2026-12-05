import { herdrBackend } from './herdr';
import type { TerminalBackend } from './types';

export type * from './types';
export { BackendError, isAgentBlocked } from './types';

/** The terminal backend this server runs on. */
export const backend: TerminalBackend = herdrBackend;
