import { chromium } from 'playwright-core';
const srv = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('<html><body>x</body></html>', { headers: { 'content-type': 'text/html' } }) });
for (const [channel, args] of [
  ['chromium', ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist']],
  ['chromium', ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']],
  ['chromium', ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader']],
]) {
  try {
  const b = await chromium.launch({ channel, headless: true, args });
  const p = await b.newPage();
  await p.goto(`http://127.0.0.1:${srv.port}/`);
  const r = await p.evaluate(async () => {
    const c = document.createElement('canvas'); const gl = c.getContext('webgl2');
    const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const webgl = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl ? 'webgl2' : 'none';
    if (!navigator.gpu) return { webgpu: 'no navigator.gpu', webgl };
    const a = await navigator.gpu.requestAdapter();
    if (!a) return { webgpu: 'no adapter', webgl };
    const info = a.info ?? {};
    return { vendor: info.vendor, arch: info.architecture, desc: info.description, fallback: a.isFallbackAdapter, webgl };
  });
  console.log(channel, args.join(' '), JSON.stringify(r));
  await b.close();
  } catch (e) { console.log(channel, 'ERR', String(e).slice(0,200)); }
}
srv.stop(); process.exit(0);
