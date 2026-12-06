import { envVar } from '../../../../shared/identity';
import { herdrBackend } from './herdr';
import { rexBackend } from './rex';
import type { TerminalBackend } from './types';

export type * from './types';
export { BackendError, isAgentBlocked } from './types';

export const BACKEND_ENV = envVar('BACKEND');

/** The terminal backend this server runs on: herdr unless `<BINARY>_BACKEND=rex`. */
export const backend: TerminalBackend = process.env[BACKEND_ENV] === 'rex' ? rexBackend : herdrBackend;
