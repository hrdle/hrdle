import { Hono } from 'hono';
import { getJwtSecret } from '../middleware/auth';
import { enabledMainFolder } from '../services/main-settings';
import {
  checkViewerToken,
  staticType,
  VIEWER_NAME,
  viewerCsp,
  viewerHeaders,
  wrapperCsp,
  wrapperDocument,
} from '../services/viewers/viewer-frame';
import { listViewers, viewerDir, viewerFile } from '../services/viewers/viewer-list';

/**
 * A viewer's pages, framed by the app (`services/viewers/viewer-frame.ts`
 * says what the frame stops, and what it does not). Exempt from the password
 * (`middleware/api-auth.ts`): a frame cannot send the app's token, so the
 * signed token in the path is the credential.
 */
export function createViewerFrame(
  mainFolder: () => Promise<string | null> = enabledMainFolder,
  secret: () => string = getJwtSecret,
): Hono {
  const viewerFrame = new Hono();

  async function resolve(token: string, name: string): Promise<{ origin: string; dir: string; folder: string } | null> {
    if (!VIEWER_NAME.test(name)) return null;
    const origin = checkViewerToken(token, name, secret());
    if (!origin) return null;
    const folder = await mainFolder();
    const dir = folder ? await viewerDir(folder, name) : null;
    return folder && dir ? { origin, dir, folder } : null;
  }

  // The template's new-viewer skill asks for `x/x` and takes the 308 to mean
  // this server has viewers, so the redirect must not wait for a valid token.
  viewerFrame.get('/:token/:name', (c) =>
    VIEWER_NAME.test(c.req.param('name')) ? c.redirect(`${c.req.path}/`, 308) : c.text('Not found', 404),
  );

  viewerFrame.get('/:token/:name/', async (c) => {
    const { token, name } = c.req.param();
    const found = await resolve(token, name);
    if (!found) return c.text('Not found', 404);
    const title = (await listViewers(found.folder)).find((v) => v.name === name)?.title ?? name;
    return new Response(wrapperDocument(title), {
      headers: { 'Content-Type': 'text/html; charset=utf-8', ...viewerHeaders(wrapperCsp(found.origin, token, name)) },
    });
  });

  viewerFrame.get('/:token/:name/v/*', async (c) => {
    const { token, name } = c.req.param();
    const found = await resolve(token, name);
    if (!found) return c.text('Not found', 404);
    const marker = `/${token}/${name}/v/`;
    let rel: string;
    try {
      rel = decodeURIComponent(c.req.path.slice(c.req.path.indexOf(marker) + marker.length));
    } catch {
      return c.text('Not found', 404);
    }
    const type = staticType(rel);
    const file = type ? await viewerFile(found.dir, rel) : null;
    if (!type || !file) return c.text('Not found', 404);
    const headers = { 'Content-Type': type, ...viewerHeaders(viewerCsp(found.origin, token, name)) };
    return new Response(Bun.file(file), { headers });
  });

  return viewerFrame;
}

export const viewerFrame = createViewerFrame();
