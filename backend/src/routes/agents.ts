import { Hono } from 'hono';
import { getAgentAvailability } from '../services/agent-availability';

export const agents = new Hono();

agents.get('/availability', async (c) => c.json(await getAgentAvailability()));
