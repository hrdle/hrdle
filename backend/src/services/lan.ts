/** This server's one companion app, and the forwards open through it. */

import { hostname } from 'node:os';
import { LanForwards } from './lan-forward';
import { LanRelay } from './lan-relay';

export const lanRelay = new LanRelay(hostname());
export const lanForwards = new LanForwards(lanRelay);
lanRelay.setForwards(lanForwards);
