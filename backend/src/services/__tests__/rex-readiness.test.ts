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

describe('judgeRex', () => {
  test('Linux without rex is told the installer', () => {
    const r = judgeRex({ ...linux, rexOnPath: false, socketExists: false });
    expect(r).toEqual({ installed: false, serverReady: false, command: REX_INSTALL_COMMAND });
    expect(isRexReady(r)).toBe(false);
  });

  test('Linux with rex but no server socket is told to install the server', () => {
    const r = judgeRex({ ...linux, rexOnPath: true, socketExists: false });
    expect(r).toEqual({ installed: true, serverReady: false, command: REX_SERVER_INSTALL_COMMAND });
    expect(isRexReady(r)).toBe(false);
  });

  test('Linux with rex and a server socket is ready', () => {
    const r = judgeRex({ ...linux, rexOnPath: true, socketExists: true });
    expect(r).toEqual({ installed: true, serverReady: true });
    expect(isRexReady(r)).toBe(true);
  });

  test('macOS with the app and its server socket is ready', () => {
    const r = judgeRex({ platform: 'darwin', rexOnPath: false, appInstalled: true, socketExists: true });
    expect(r).toEqual({ installed: true, serverReady: true });
    expect(isRexReady(r)).toBe(true);
  });

  test('macOS with the app but no server is told nothing to run: opening the app fixes it', () => {
    const r = judgeRex({ platform: 'darwin', rexOnPath: false, appInstalled: true, socketExists: false });
    expect(r).toEqual({ installed: true, serverReady: false });
    expect(isRexReady(r)).toBe(false);
  });

  test('macOS without the app is pointed at the download page', () => {
    const r = judgeRex({ platform: 'darwin', rexOnPath: false, appInstalled: false, socketExists: false });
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
