import { describe, expect, test } from 'bun:test';
import { readClaudePermission } from '../claude-permission';
import { readClaudeTrust } from '../claude-trust';

const fixture = async (name: string) =>
  (await Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).text()).split('\n');

const BODY = [
  "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.",
  "Claude Code'll be able to read, edit, and execute files here.",
];

describe('readClaudeTrust', () => {
  test('reads the prompt on a wide pane, with the shell line above it', async () => {
    const t = readClaudeTrust(await fixture('claude-trust-wide.txt'));
    expect(t).toEqual({
      title: 'Accessing workspace:',
      folder: '/var/tmp/hrdle-trust-test',
      body: BODY,
      options: ['No, exit', 'Yes, I trust this folder'],
      cursor: 0,
    });
  });

  test('rejoins the paragraphs a narrow pane wrapped', async () => {
    const t = readClaudeTrust(await fixture('claude-trust-narrow.txt'));
    expect(t?.folder).toBe('/Users/m0a/main');
    expect(t?.body).toEqual(BODY);
    expect(t?.options).toEqual(['No, exit', 'Yes, I trust this folder']);
  });

  test('follows the cursor', () => {
    const t = readClaudeTrust([
      '─'.repeat(40),
      ' Accessing workspace:',
      '',
      ' /work',
      '',
      '   No, exit',
      ' ❯ Yes, I trust this folder',
      '',
      ' Enter to confirm · Esc to cancel',
    ]);
    expect(t?.cursor).toBe(1);
  });

  test('a path wider than the dialog is put back together without a space', () => {
    const t = readClaudeTrust([
      '─'.repeat(20),
      ' Accessing workspace:',
      '',
      ' /home/someone/proj',
      ' ects/a-long-name',
      '',
      ' ❯ No, exit',
      '   Yes, I trust this folder',
      '',
      ' Enter to confirm ·',
      ' Esc to cancel',
    ]);
    expect(t?.folder).toBe('/home/someone/projects/a-long-name');
  });

  test('is not read as a permission prompt, and the permission prompt is not read as this', async () => {
    expect(readClaudePermission(await fixture('claude-trust-narrow.txt'))).toBeUndefined();
    expect(readClaudeTrust(await fixture('claude-permission-bash.txt'))).toBeUndefined();
  });

  test('takes nothing from a screen that says the same words without the frame', () => {
    const transcript = [
      '● The trust prompt reads:',
      '  Accessing workspace:',
      '  ❯ No, exit',
      '    Yes, I trust this folder',
      '─'.repeat(40),
      '❯ ',
      '─'.repeat(40),
      '  ⏸ manual mode on',
    ];
    expect(readClaudeTrust(transcript)).toBeUndefined();
  });

  test('another dialog ending in Enter to confirm is left alone', () => {
    const other = [
      '─'.repeat(40),
      ' New MCP server found in .mcp.json: tools',
      '',
      ' ❯ 1. Use this and all future MCP servers in this project',
      '   2. Use this MCP server',
      '   3. Continue without using this MCP server',
      '',
      ' Enter to confirm · Esc to cancel',
    ];
    expect(readClaudeTrust(other)).toBeUndefined();
  });
});
