import { rexBackend } from './rex';
import type { TerminalBackend } from './types';

export type * from './types';
export { BackendError, isAgentBlocked } from './types';

export const backend: TerminalBackend = rexBackend;
