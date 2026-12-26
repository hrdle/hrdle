import { describe, expect, test } from 'bun:test';
import { parseArgs } from '../../cli';
import { formatInfo, formatScan, lanExitCode, LanUsageError, parseLanArgs } from '../lan';

describe('hrdle lan', () => {
  test('keeps its flags apart from the server ones', () => {
    const options = parseArgs(['-p', '3999', 'lan', 'forward', '192.168.1.20:5555', '--port', '40000']);
    expect(options).toMatchObject({ command: 'lan', port: 3999 });
    expect(parseLanArgs(options.lanArgs ?? [])).toMatchObject({
      kind: 'forward',
      body: { host: '192.168.1.20', port: 5555, localPort: 40000 },
    });
  });

  test('reads an HTTP request', () => {
    expect(
      parseLanArgs(['http', 'post', 'http://a.local/', '-H', 'X-A: b:c', '-H', 'X-B: 2', '--data', '{"on":1}', '--timeout', '2.5']),
    ).toMatchObject({
      body: {
        method: 'POST',
        headers: [['X-A', 'b:c'], ['X-B', '2']],
        body: Buffer.from('{"on":1}').toString('base64'),
        timeoutMs: 2500,
        insecure: false,
      },
    });
  });

  test('refuses what it does not understand', () => {
    for (const bad of [
      ['nope'], ['info', 'x'], ['http', 'GET'], ['forward', '192.168.1.20'], ['scan', '--seconds'], ['scan', '--seconds', 'x'],
      ['http', 'GET', 'http://a.local/', '--port', '1'], ['http', 'POST', 'u', '--data', 'a', '--data-file', 'b'],
    ]) {
      expect(() => parseLanArgs(bad)).toThrow(LanUsageError);
    }
  });

  test('exit codes separate a refusal from an absent phone', () => {
    expect(['invalid', 'denied', 'approval-timeout', 'not-connected', 'timeout', undefined].map(lanExitCode)).toEqual([2, 3, 3, 4, 1, 1]);
  });

  test('a device cannot write lines or escapes of its own', () => {
    const lines = formatScan({ devices: [{ ip: '192.168.1.9', names: ['tv\n\x1b[2Jfake'], services: [], ssdp: [] }] });
    expect(lines).toEqual(['192.168.1.9  tv  [2Jfake']);
    expect(formatInfo({ wifi: null })).toEqual(['The phone is not on Wi-Fi.']);
  });
});
