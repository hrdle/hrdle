import { Hono } from 'hono';
import { z } from 'zod';
import type { MainSettingsResponse } from '../../../shared/types';
import { ensureMain } from '../services/main-workspace';
import {
  DEFAULT_MAIN_FOLDER,
  loadMainSettings,
  mainAvailable,
  resolveMainFolder,
  updateMainSettings,
} from '../services/main-settings';
import { pushSessionsNow } from './mux/sessions-push';
import { listSpaces } from '../services/spaces/space-list';

export const main = new Hono();

async function view(): Promise<MainSettingsResponse> {
  if (!mainAvailable()) return { available: false };
  const s = await loadMainSettings();
  return {
    available: true,
    enabled: s.enabled,
    folder: s.folder,
    defaultFolder: DEFAULT_MAIN_FOLDER,
    agent: 'claude',
    enabledAt: s.enabledAt,
    workspaceId: s.enabled ? s.workspaceId : undefined,
  };
}

main.get('/', async (c) => c.json(await view()));

main.get('/spaces', async (c) => {
  if (!mainAvailable()) return c.json({ error: 'Not available' }, 404);
  const settings = await loadMainSettings();
  const folder = settings.enabled ? resolveMainFolder(settings.folder) : null;
  return c.json({ spaces: folder ? await listSpaces(folder) : [] });
});

const UpdateSchema = z.object({
  enabled: z.boolean(),
  folder: z.string().min(1).max(4096).optional(),
});

main.put('/', async (c) => {
  if (!mainAvailable()) return c.json({ error: 'Not available' }, 404);
  const parsed = UpdateSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);

  if (!parsed.data.enabled) {
    // Off leaves the workspace and the folder exactly as they are: it is an
    // ordinary workspace again, and switching back on finds it.
    await updateMainSettings((s) => ({ ...s, enabled: false }));
    pushSessionsNow();
    return c.json(await view());
  }

  const previous = await loadMainSettings();
  const folder = parsed.data.folder ?? previous.folder;
  if (!resolveMainFolder(folder)) return c.json({ error: 'invalid_folder' }, 400);

  await updateMainSettings((s) => ({ ...s, enabled: true, folder, enabledAt: new Date().toISOString() }));
  try {
    await ensureMain({ startIfIdle: true, prepareFolder: true });
  } catch (err) {
    await updateMainSettings(() => previous);
    return c.json({ error: err instanceof Error ? err.message : 'Failed to prepare the main' }, 500);
  }
  pushSessionsNow();
  return c.json(await view());
});
