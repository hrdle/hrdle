import { Hono } from 'hono';
import { z } from 'zod';
import type { MainSettingsResponse, SpacesResponse, ViewerOpenResponse, ViewersResponse } from '../../../shared/types';
import { ensureMain } from '../services/main-workspace';
import {
  DEFAULT_MAIN_FOLDER,
  enabledMainFolder,
  loadMainSettings,
  mainAvailable,
  resolveMainFolder,
  updateMainSettings,
} from '../services/main-settings';
import { pushSessionsNow } from './mux/sessions-push';
import { getJwtSecret, isAuthRequired } from '../middleware/auth';
import { isOrigin, issueViewerToken, VIEWER_NAME, viewerFramePath } from '../services/viewers/viewer-frame';
import { listViewers, viewerDir } from '../services/viewers/viewer-list';
import { getSpaceOrigin, issueTicket } from '../services/spaces/space-auth';
import { SPACE_NAME, spaceHost } from '../services/spaces/space-host';
import { join } from 'node:path';
import { deleteSpaceFolder, listSpaces, SPACE_SCREENSHOT } from '../services/spaces/space-list';
import { arrangeSpaces, readSpaceMenu, updateSpaceMenu, withHidden, withOrder, withoutSpace } from '../services/spaces/space-menu';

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

async function spacesView(folder: string | null): Promise<SpacesResponse> {
  if (!folder) return { spaces: [], hidden: [] };
  return arrangeSpaces(await listSpaces(folder), await readSpaceMenu(folder));
}

main.get('/spaces', async (c) => {
  if (!mainAvailable()) return c.json({ error: 'Not available' }, 404);
  return c.json(await spacesView(await enabledMainFolder()));
});

const OrderSchema = z.object({ names: z.array(z.string().regex(SPACE_NAME)).max(500) });

main.put('/spaces/order', async (c) => {
  const folder = await enabledMainFolder();
  if (!folder) return c.json({ error: 'Not available' }, 404);
  const parsed = OrderSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
  await updateSpaceMenu(folder, (s) => withOrder(s, parsed.data.names));
  return c.json(await spacesView(folder));
});

const HiddenSchema = z.object({ hidden: z.boolean() });

main.put('/spaces/:name/hidden', async (c) => {
  const folder = await enabledMainFolder();
  const name = c.req.param('name');
  if (!folder) return c.json({ error: 'Not available' }, 404);
  if (!SPACE_NAME.test(name)) return c.json({ error: 'Invalid space' }, 400);
  const parsed = HiddenSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
  await updateSpaceMenu(folder, (s) => withHidden(s, name, parsed.data.hidden));
  return c.json(await spacesView(folder));
});

// Not undoable: the folder goes, `data.db` with it.
main.delete('/spaces/:name', async (c) => {
  const folder = await enabledMainFolder();
  const name = c.req.param('name');
  if (!folder) return c.json({ error: 'Not available' }, 404);
  if (!SPACE_NAME.test(name)) return c.json({ error: 'Invalid space' }, 400);
  spaceHost.stop(name);
  const removed = await deleteSpaceFolder(folder, name);
  await updateSpaceMenu(folder, (s) => withoutSpace(s, name));
  if (!removed) return c.json({ error: 'No such space' }, 404);
  return c.json(await spacesView(folder));
});

main.get('/spaces/:name/screenshot', async (c) => {
  const folder = await enabledMainFolder();
  const name = c.req.param('name');
  if (!folder) return c.json({ error: 'Not available' }, 404);
  if (!SPACE_NAME.test(name)) return c.json({ error: 'Invalid space' }, 400);
  const file = Bun.file(join(folder, 'spaces', name, SPACE_SCREENSHOT));
  if (!(await file.exists())) return c.json({ error: 'No screenshot' }, 404);
  // Asked for with its timestamp in the query, so a new picture is a new URL.
  return new Response(file, {
    headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=86400' },
  });
});

/**
 * Where the app frames a space: its page on the spaces port, by way of a
 * one-minute ticket when the server asks for a password. Asked for each time a
 * space is opened, since a ticket is good once.
 */
main.get('/spaces/:name/open', async (c) => {
  const name = c.req.param('name');
  if (!SPACE_NAME.test(name)) return c.json({ error: 'Invalid space' }, 400);
  if (!(await enabledMainFolder())) return c.json({ error: 'Not available' }, 404);
  const origin = getSpaceOrigin();
  if (!origin) return c.json({ error: 'Spaces are not being served' }, 503);
  const page = `/spaces/${name}/`;
  const url = isAuthRequired()
    ? `${origin}/_auth?t=${encodeURIComponent(issueTicket())}&next=${encodeURIComponent(page)}`
    : `${origin}${page}`;
  return c.json({ url, page: `${origin}${page}` });
});

main.get('/viewers', async (c) => {
  if (!mainAvailable()) return c.json({ error: 'Not available' }, 404);
  const folder = await enabledMainFolder();
  const body: ViewersResponse = { viewers: folder ? await listViewers(folder) : [] };
  return c.json(body);
});

/**
 * Where the app frames a viewer. `origin` is the app's own, as its page sees
 * it: the frame's CSP has to name it, and the Host header a proxy forwards is
 * not it.
 */
main.get('/viewers/:name/open', async (c) => {
  const name = c.req.param('name');
  const origin = c.req.query('origin');
  if (!VIEWER_NAME.test(name) || !isOrigin(origin)) return c.json({ error: 'Invalid request' }, 400);
  const folder = await enabledMainFolder();
  if (!folder) return c.json({ error: 'Not available' }, 404);
  if (!(await viewerDir(folder, name))) return c.json({ error: 'No such viewer' }, 404);
  const body: ViewerOpenResponse = { url: viewerFramePath(issueViewerToken(name, origin, getJwtSecret()), name) };
  return c.json(body);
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
