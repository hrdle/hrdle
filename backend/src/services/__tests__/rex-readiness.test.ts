import { describe, expect, test } from 'bun:test';
import {
  isRexReady,
  judgeRex,
  REX_DOWNLOAD_URL,
  REX_INSTALL_COMMAND,
  REX_SERVER_INSTALL_COMMAND,
  rexSocketPath,
} from '../rex-readiness';

const linux = { platform: 'linux' as const, appInstalled: false };
const onPath = { rexPath: '/home/a/.local/bin/rex', rexOnPath: true };
const offPath = { rexPath: '/home/a/.local/bin/rex', rexOnPath: false };
const noCli = { rexPath: null, rexOnPath: false };

describe('judgeRex', () => {
  test('Linux without rex is told the installer', () => {
    const r = judgeRex({ ...linux, ...noCli, socketExists: false });
    expect(r).toEqual({ installed: false, serverReady: false, command: REX_INSTALL_COMMAND });
    expect(isRexReady(r)).toBe(false);
  });

  test('Linux with rex but no server socket is told to install the server', () => {
    const r = judgeRex({ ...linux, ...onPath, socketExists: false });
    expect(r).toEqual({ installed: true, serverReady: false, command: REX_SERVER_INSTALL_COMMAND });
    expect(isRexReady(r)).toBe(false);
  });

  test('a CLI off the login PATH is named by its path, which is what would run', () => {
    const r = judgeRex({ ...linux, ...offPath, socketExists: false });
    expect(r).toEqual({ installed: true, serverReady: false, command: '/home/a/.local/bin/rex server install' });
  });

  test('Linux with rex and a server socket is ready', () => {
    const r = judgeRex({ ...linux, ...onPath, socketExists: true });
    expect(r).toEqual({ installed: true, serverReady: true });
    expect(isRexReady(r)).toBe(true);
  });

  test('a server socket is ready even where no CLI is found: the Rex build only dials it', () => {
    expect(judgeRex({ ...linux, ...noCli, socketExists: true })).toEqual({ installed: true, serverReady: true });
    expect(judgeRex({ platform: 'darwin', ...noCli, appInstalled: false, socketExists: true })).toEqual({
      installed: true,
      serverReady: true,
    });
  });

  test('macOS with the app and its server socket is ready', () => {
    const r = judgeRex({ platform: 'darwin', ...noCli, appInstalled: true, socketExists: true });
    expect(r).toEqual({ installed: true, serverReady: true });
    expect(isRexReady(r)).toBe(true);
  });

  test('macOS with the app but no server is told nothing to run: opening the app fixes it', () => {
    const r = judgeRex({ platform: 'darwin', ...noCli, appInstalled: true, socketExists: false });
    expect(r).toEqual({ installed: true, serverReady: false });
    expect(isRexReady(r)).toBe(false);
  });

  test('macOS without the app is pointed at the download page', () => {
    const r = judgeRex({ platform: 'darwin', ...noCli, appInstalled: false, socketExists: false });
    expect(r).toEqual({ installed: false, serverReady: false, url: REX_DOWNLOAD_URL });
  });
});

describe('rexSocketPath', () => {
  test('follows REX_SOCKET, then the runtime directory', () => {
    expect(rexSocketPath({ REX_SOCKET: '/x/s.sock' }, 1000)).toBe('/x/s.sock');
    expect(rexSocketPath({ XDG_RUNTIME_DIR: '/run/user/7' }, 1000)).toBe('/run/user/7/rex/server.sock');
    expect(rexSocketPath({}, 1000)).toBe('/run/user/1000/rex/server.sock');
    expect(rexSocketPath({}, 501, 'darwin', '/Users/a')).toBe('/Users/a/Library/Application Support/rex/server.sock');
  });
});
