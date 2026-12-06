import { describe, expect, test } from 'bun:test';
import { rexSocketPath } from '../rex-client';

describe('rexSocketPath', () => {
  test('REX_SOCKET wins everywhere', () => {
    expect(rexSocketPath({ REX_SOCKET: '/x.sock' }, 'darwin', '/Users/a')).toBe('/x.sock');
  });
  test('the Mac app listens under Application Support', () => {
    expect(rexSocketPath({}, 'darwin', '/Users/a')).toBe('/Users/a/Library/Application Support/rex/server.sock');
  });
  test('Linux uses the runtime directory', () => {
    expect(rexSocketPath({ XDG_RUNTIME_DIR: '/run/user/7' }, 'linux', '/home/a')).toBe('/run/user/7/rex/server.sock');
  });
});

describe('rexWebSocket', () => {
  test('reaches a socket whose path has a space in it', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { createServer } = await import('node:net');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { rexWebSocket } = await import('../rex-client');
    const dir = mkdtempSync(path.join(tmpdir(), 'Application Support '));
    const sock = path.join(dir, 'server.sock');
    const request = new Promise<string>((resolve) => {
      const server = createServer((c) => {
        c.once('data', (d) => {
          resolve(d.toString().split('\r\n')[0]);
          c.destroy();
          server.close();
        });
      });
      server.listen(sock);
    });
    const ws = rexWebSocket('/api/control', ['rex.control.v1'], sock);
    ws.on('error', () => {});
    expect(await request).toBe('GET /api/control HTTP/1.1');
  });
});
