import type { RexReadiness } from './types';

/**
 * The first release that runs on Rex and nothing else. There is no herdr
 * fallback in it, so a machine without Rex that takes it has a service that
 * does not start.
 */
export const REX_REQUIRED_FROM = '0.4.0';

export function isRexReady(readiness: RexReadiness): boolean {
  return readiness.installed && readiness.serverReady !== false;
}
