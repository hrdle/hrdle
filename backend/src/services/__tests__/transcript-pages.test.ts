import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readdirSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConversationMessage, ConversationPart } from '../../../../shared/types';
import type { AgentHistoryProvider } from '../agent-providers';
import { codexFormat } from '../codex-conversation';
import { conversationPart } from '../conversation-part';
import { grokFormat } from '../grok-history';
import { piFormat } from '../pi-history';
import { sakanaFormat } from '../sakana-history';
import { PAGE_MESSAGES, PAGE_MESSAGES_TO_TURN, type TranscriptFormat, TranscriptPages } from '../transcript-pages';

let dir: string;
let path: string;
let pages: TranscriptPages;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-pages-'));
  path = join(dir, 'rollout.jsonl');
  pages = new TranscriptPages(join(dir, 'images'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const lines = (records: object[]) => records.map((r) => `${JSON.stringify(r)}\n`).join('');
const item = (value: object) => ({ type: 'event_msg', payload: { type: 'item_completed', item: value } });
const user = (text: string) => item({ type: 'UserMessage', content: [{ type: 'text', text }] });
const agent = (text: string) => item({ type: 'AgentMessage', content: [{ text }] });
const command = (id: string) => item({ type: 'CommandExecution', id, command: 'ls', aggregated_output: `out ${id}`, status: 'completed' });
const turn = (n: number) => [user(`ask ${n}`), agent(`look ${n}`), command(`c${n}`), agent(`done ${n}`)];
const turns = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => turn(from + i)).flat();

const source = () => ({ path, format: codexFormat });
const bare = (messages: ConversationMessage[]) => messages.map(({ id: _, ...m }) => m);
const words = (messages: ConversationMessage[]) => messages.map((m) => m.content).filter(Boolean);

describe('a conversation read from its end', () => {
  test('opens on the end, at the start of a turn, and pages back to the whole of it', async () => {
    writeFileSync(path, lines(turns(0, 200)));
    const tail = await pages.open(source());
    expect(tail.messages.length).toBeGreaterThanOrEqual(PAGE_MESSAGES);
    expect(tail.messages.length).toBeLessThan(PAGE_MESSAGES * 2);
    expect(tail.messages[0]).toMatchObject({ role: 'user', content: expect.stringMatching(/^ask/) });

    let messages = tail.messages;
    let older = tail.older;
    while (older !== undefined) {
      const page = await pages.older(source(), tail.cursor, older);
      if ('stale' in page) throw new Error('stale');
      messages = [...page.messages, ...messages];
      older = page.older;
    }
    expect(bare(messages)).toEqual(await pages.all(source()));
    expect(new Set(messages.map((m) => m.id)).size).toBe(messages.length);
  });

  test('a short one is whole, with nothing above it', async () => {
    writeFileSync(path, lines(turns(0, 3)));
    const tail = await pages.open(source());
    expect(tail.older).toBeUndefined();
    expect(bare(tail.messages)).toEqual(await pages.all(source()));
  });

  test('a turn too long for a page is cut at a message, never at a result', async () => {
    const calls = Array.from({ length: PAGE_MESSAGES_TO_TURN }, (_, i) => [
      { type: 'response_item', payload: { type: 'function_call', call_id: `f${i}`, name: 'wait', arguments: '{}' } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: `f${i}`, output: 'ok' } },
    ]).flat();
    writeFileSync(path, lines([user('go'), ...calls]));
    const tail = await pages.open(source());
    expect(tail.older).toBeGreaterThan(0);
    expect(tail.messages[0]?.toolUse).toHaveLength(1);
  });

  test('a script and the images it ends with stay on one page, and so do calls made together', async () => {
    const image = (id: string) => ({ type: 'input_image', image_url: `data:image/png;base64,${Buffer.from(id).toString('base64')}` });
    const step = (n: number) => [
      { type: 'response_item', payload: { type: 'custom_tool_call', call_id: `s${n}` } },
      ...[0, 1, 2].map((i) => item({ type: 'ImageView', id: `v${n}-${i}`, path: '/a.png' })),
      { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: `s${n}`, output: [0, 1, 2].map((i) => image(`${n}-${i}`)) } },
      ...['a', 'b'].map((c) => ({ type: 'response_item', payload: { type: 'function_call', call_id: `${c}${n}`, name: c } })),
      ...['a', 'b'].map((c) => ({ type: 'response_item', payload: { type: 'function_call_output', call_id: `${c}${n}`, output: 'ok' } })),
    ];
    const steps = Array.from({ length: 200 }, (_, n) => step(n)).flat();
    // Every place the limit can fall within a step.
    for (let after = 0; after < 8; after++) {
      writeFileSync(path, lines([user('go'), ...steps, ...Array.from({ length: after }, (_, i) => command(`z${i}`))]));
      const { messages, older } = await new TranscriptPages(join(dir, 'images')).open(source());
      expect(older).toBeGreaterThan(0);
      const whole = await pages.all(source());
      const from = whole.length - messages.length;
      expect(bare(messages).slice(1)).toEqual(whole.slice(from + 1));
      const calls = new Set(messages.flatMap((m) => m.toolUse?.map((u) => u.id) ?? []));
      expect(messages.flatMap((m) => m.toolResult ?? []).every((r) => r.toolName && calls.has(r.toolUseId))).toBe(true);
    }
  });

  test("a page keeps the images of the person's words it opens with", async () => {
    const image = { type: 'input_image', image_url: `data:image/png;base64,${Buffer.from('png').toString('base64')}` };
    const withImage = [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [image] } },
      item({ type: 'UserMessage', content: [{ type: 'text', text: 'see' }, { type: 'local_image', path: '/gone.png' }] }),
    ];
    // One row fewer than a page, so the page opens on the turn with the image.
    const after = Array.from({ length: PAGE_MESSAGES - 1 }, (_, i) => command(`x${i}`));
    writeFileSync(path, lines([...turns(0, 5), ...withImage, ...after]));
    const tail = await pages.open(source());
    expect(tail.messages[0]).toMatchObject({ content: 'see', images: [{ mediaType: 'image/png', filename: expect.any(String) }] });
    expect(readdirSync(join(dir, 'images'))).toHaveLength(1);
  });

  test('an error that ended a Codex turn is there from the end, from a page above, and once when it arrives live', async () => {
    const failed = (text: string) => ({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: null, error: { message: text } } });
    writeFileSync(path, lines([...turns(0, 40), user('early'), failed('early error'), ...turns(40, 100), user('late')]));
    const tail = await pages.open(source());
    expect(words(tail.messages)).not.toContain('Error: early error');
    const page = await pages.older(source(), tail.cursor, tail.older as number);
    if ('stale' in page) throw new Error('stale');
    expect(words(page.messages).filter((w) => w === 'Error: early error')).toHaveLength(1);

    appendFileSync(path, lines([failed('late error')]));
    const change = await pages.changesSince(source(), tail.cursor);
    if (!('from' in change)) throw new Error('no change');
    expect(words(change.messages)).toEqual(['Error: late error']);
    expect(await pages.changesSince(source(), change.cursor)).toEqual({ cursor: change.cursor, unchanged: true });
    expect(words((await new TranscriptPages(join(dir, 'images')).open(source())).messages).at(-1)).toBe('Error: late error');
  });

  test('last reads as far back as the count asks', async () => {
    writeFileSync(path, lines(turns(0, 300)));
    const whole = await pages.all(source());
    expect(bare(await pages.last(source(), 10))).toEqual(whole.slice(-10));
    expect(bare(await pages.last(source(), 700))).toEqual(whole.slice(-700));
    expect(bare(await pages.last(source(), 5000))).toEqual(whole);
  });
});

describe('what changed since', () => {
  /** What a client holds after applying `part`, as the page does. */
  const apply = (held: ConversationMessage[], part: ConversationPart) =>
    'from' in part ? [...held.slice(0, part.from), ...part.messages] : 'messages' in part ? part.messages : held;

  test('nothing, when nothing was written', async () => {
    writeFileSync(path, lines(turns(0, 3)));
    const { cursor } = await pages.open(source());
    expect(await pages.changesSince(source(), cursor)).toEqual({ cursor, unchanged: true });
  });

  test('the messages added and the one they went on from, for clients at different places', async () => {
    writeFileSync(path, lines(turns(0, 3)));
    const first = await pages.open(source());
    appendFileSync(path, lines([agent('more')]));
    const a = await pages.changesSince(source(), first.cursor);
    expect(a).toMatchObject({ from: first.messages.length - 1, messages: [{ content: 'done 2\n\nmore' }] });
    appendFileSync(path, lines([user('next'), agent('fine')]));
    const whole = await pages.all(source());
    const b = await pages.changesSince(source(), a.cursor);
    expect(bare(apply(apply(first.messages, a), b))).toEqual(whole);
    // One that slept through the first change gets both.
    const both = await pages.changesSince(source(), first.cursor);
    expect(both.cursor).toBe(b.cursor);
    expect(bare(apply(first.messages, both))).toEqual(whole);
  });

  test('a line still being written waits for its end', async () => {
    writeFileSync(path, lines(turns(0, 1)));
    const { cursor } = await pages.open(source());
    const line = lines([user('half')]);
    appendFileSync(path, line.slice(0, 20));
    expect(await pages.changesSince(source(), cursor)).toEqual({ cursor, unchanged: true });
    appendFileSync(path, line.slice(20));
    expect(await pages.changesSince(source(), cursor)).toMatchObject({ messages: [{ content: 'half' }] });
  });

  test('a picture that arrives after its call goes to the call', async () => {
    writeFileSync(path, lines([user('look'), item({ type: 'ImageView', id: 'v', path: '/a.png' })]));
    const first = await pages.open(source());
    const output = [{ type: 'input_image', image_url: `data:image/png;base64,${Buffer.from('x').toString('base64')}` }];
    appendFileSync(path, lines([{ type: 'response_item', payload: { type: 'custom_tool_call_output', output } }]));
    const part = await pages.changesSince(source(), first.cursor);
    expect(part).toMatchObject({ from: 2, messages: [{ toolResult: [{ images: [{ filename: expect.any(String) }] }] }] });
  });

  test('a server that has forgotten it reads on from where the client is', async () => {
    writeFileSync(path, lines(turns(0, 200)));
    const first = await pages.open(source());
    appendFileSync(path, lines(turns(200, 260)));
    const part = await new TranscriptPages(join(dir, 'images')).changesSince(source(), first.cursor);
    expect(part).toMatchObject({ from: 0 });
    const whole = await pages.all(source());
    const held = apply(first.messages, part);
    expect(bare(held)).toEqual(whole.slice(-held.length));
    expect(held[0]?.id).toBe(first.messages[0]?.id);
  });

  test('a file replaced or cut short starts over', async () => {
    writeFileSync(path, lines(turns(0, 200)));
    const first = await pages.open(source());
    writeFileSync(`${path}.new`, lines(turns(500, 900)));
    renameSync(`${path}.new`, path);
    const replaced = await pages.changesSince(source(), first.cursor);
    expect(replaced).toMatchObject({ reset: true });
    expect(await pages.older(source(), first.cursor, first.older as number)).toEqual({ stale: true });
    truncateSync(path, lines(turns(500, 502)).length);
    const cut = await pages.changesSince(source(), replaced.cursor);
    expect(cut).toMatchObject({ reset: true });
    expect(words('messages' in cut ? cut.messages : [])).toContain('ask 501');
    expect(words('messages' in cut ? cut.messages : [])).not.toContain('ask 502');
  });

  test('a file written over in place, or made again, starts over however long it is', async () => {
    for (const again of [() => {}, () => rmSync(path)]) {
      writeFileSync(path, lines(turns(0, 200)));
      const first = await pages.open(source());
      again();
      writeFileSync(path, lines(turns(500, 900)));
      expect(await pages.older(source(), first.cursor, first.older as number)).toEqual({ stale: true });
      // Asked of a server that holds it, then of one that does not.
      for (const asked of [pages, new TranscriptPages(join(dir, 'images'))]) {
        const part = await asked.changesSince(source(), first.cursor);
        expect(part).toMatchObject({ reset: true });
        const messages = 'messages' in part ? part.messages : [];
        expect(messages.length).toBeGreaterThanOrEqual(PAGE_MESSAGES);
        expect(bare(messages)).toEqual((await pages.all(source())).slice(-messages.length));
      }
    }
  });

  test('one written over that begins as it did is sent whole', async () => {
    writeFileSync(path, lines(turns(0, 3)));
    const first = await pages.open(source());
    writeFileSync(path, lines([...turn(0), ...turns(20, 40)]));
    const part = await pages.changesSince(source(), first.cursor);
    expect(bare(apply(first.messages, part))).toEqual(await pages.all(source()));
  });

  test('a record that cannot be read leaves nothing counted twice', async () => {
    writeFileSync(path, lines(turns(0, 3)));
    let broken = true;
    const format = {
      ...codexFormat,
      read: (line: string) => {
        if (broken && line.includes('bad')) {
          broken = false;
          throw new Error('bad line');
        }
        return codexFormat.read(line);
      },
    };
    const provider = { getTranscript: async () => ({ path, format }) } as unknown as AgentHistoryProvider;
    const { cursor } = await conversationPart(provider, 'x', {}, pages);
    appendFileSync(path, lines([user('good'), user('bad')]));
    const part = await conversationPart(provider, 'x', { since: cursor }, pages);
    expect(broken).toBe(false);
    expect('messages' in part && words(part.messages).slice(-2)).toEqual(['good', 'bad']);
    expect('messages' in part && words(part.messages).filter((w) => w === 'good')).toHaveLength(1);
  });

  test('two askers at once do not read a line twice', async () => {
    writeFileSync(path, lines(turns(0, 3)));
    const { cursor } = await pages.open(source());
    appendFileSync(path, lines([user('once')]));
    const parts = await Promise.all([1, 2, 3].map(() => pages.changesSince(source(), cursor)));
    for (const part of parts) expect(part).toMatchObject({ messages: [{ content: 'once' }] });
  });

  test('holds no more conversations than its limit, and still answers for one let go', async () => {
    pages = new TranscriptPages(join(dir, 'images'), { tails: 2, weight: Number.POSITIVE_INFINITY, inUseMs: 0 });
    const paths = [0, 1, 2].map((n) => join(dir, `${n}.jsonl`));
    const cursors: string[] = [];
    for (const p of paths) {
      writeFileSync(p, lines(turns(0, 2)));
      cursors.push((await pages.open({ path: p, format: codexFormat })).cursor);
    }
    const at = (n: number) => pages.changesSince({ path: paths[n] as string, format: codexFormat }, cursors[n] as string);
    expect(await at(2)).toHaveProperty('unchanged');
    expect(await at(1)).toHaveProperty('unchanged');
    expect(await at(0)).toMatchObject({ from: 0 });
  });

  test('conversations being read are kept past the limit, however they are polled', async () => {
    pages = new TranscriptPages(join(dir, 'images'), { tails: 2, weight: 1, inUseMs: 60_000 });
    const sources = [0, 1, 2, 3].map((n) => ({ path: join(dir, `${n}.jsonl`), format: codexFormat }));
    const cursors: string[] = [];
    for (const s of sources) {
      writeFileSync(s.path, lines(turns(0, 2)));
      cursors.push((await pages.open(s)).cursor);
    }
    for (let round = 0; round < 3; round++) {
      for (const [n, s] of sources.entries()) expect(await pages.changesSince(s, cursors[n]!)).toHaveProperty('unchanged');
    }
  });

  test('a message that grows counts for what it is', async () => {
    writeFileSync(path, lines([user('go')]));
    let { cursor } = await pages.open(source());
    for (let i = 0; i < 20; i++) {
      appendFileSync(path, lines([agent('x'.repeat(100))]));
      ({ cursor } = await pages.changesSince(source(), cursor));
    }
    // biome-ignore lint/suspicious/noExplicitAny: what it counts is not otherwise seen
    const [tail] = [...(pages as any).tails.values()];
    expect(tail.weight).toBe(tail.feed.messages.reduce((n: number, m: object) => n + JSON.stringify(m).length, 0));
  });

  test('opened again long after, what was written meanwhile is not read', async () => {
    let read = 0;
    const format = {
      ...codexFormat,
      read: (line: string) => {
        read++;
        return codexFormat.read(line);
      },
    };
    writeFileSync(path, lines(turns(0, 100)));
    await pages.open({ path, format });
    const filler = { type: 'world_state', payload: 'x'.repeat(1024 * 1024) };
    appendFileSync(path, lines([...turns(100, 400), ...Array(9).fill(filler), ...turns(400, 500)]));
    read = 0;
    const tail = await pages.open({ path, format });
    expect(read).toBeLessThan(600);
    expect(bare(tail.messages)).toEqual((await pages.all(source())).slice(-tail.messages.length));
  });
});

describe('every format read in pieces comes to what it is read whole', () => {
  const pi = (id: string, message: object) => ({ type: 'message', id, message });
  // biome-ignore lint/suspicious/noExplicitAny: a table of formats, each with its own records
  const cases: [string, TranscriptFormat<any>, (n: number) => object[]][] = [
    ['codex', codexFormat, turn],
    [
      'grok',
      grokFormat,
      (n) => [
        { type: 'user', content: `ask ${n}`, prompt_index: n },
        { type: 'user', content: 'context', synthetic_reason: 'x' },
        { type: 'assistant', content: 'a', tool_calls: [{ id: `t${n}`, name: 'read', arguments: '{}' }] },
        { type: 'tool_result', tool_call_id: `t${n}`, content: 'r' },
        { type: 'assistant', content: 'b' },
      ],
    ],
    [
      'pi',
      piFormat,
      (n) => [
        pi(`u${n}`, { role: 'user', content: `ask ${n}` }),
        pi(`a${n}`, { role: 'assistant', content: [{ type: 'toolCall', id: `t${n}`, name: 'read', arguments: {} }] }),
        pi(`r${n}`, { role: 'toolResult', toolCallId: `t${n}`, toolName: 'read', content: 'r' }),
      ],
    ],
    [
      'sakana',
      sakanaFormat((p) => ({ mediaType: 'image/png', filename: p })),
      (n) => [
        { type: 'message', role: 'user', content: `ask ${n}` },
        { type: 'message', role: 'assistant', content: '', tool_calls: [{ id: `t${n}`, function: { name: 'view', arguments: '{"path":"a.png"}' } }] },
        { type: 'message', role: 'tool', tool_call_id: `t${n}`, content: 'r' },
        { type: 'message', role: 'user', tool_output_attachments: [{ call_id: `t${n}` }] },
      ],
    ],
  ];
  test.each(cases)('%s', async (_, format, make) => {
    const src = { path, format };
    const records = Array.from({ length: 150 }, (_, n) => make(n)).flat();
    writeFileSync(path, lines(records.slice(0, 400)));
    const tail = await pages.open(src);
    let held = tail.messages;
    let cursor = tail.cursor;
    for (let i = 400; i < records.length; i += 7) {
      appendFileSync(path, lines(records.slice(i, i + 7)));
      const part = await pages.changesSince(src, cursor);
      if (!('from' in part)) throw new Error(JSON.stringify(part));
      held = [...held.slice(0, part.from), ...part.messages];
      cursor = part.cursor;
    }
    for (let older = tail.older; older !== undefined; ) {
      const page = await pages.older(src, cursor, older);
      if ('stale' in page) throw new Error('stale');
      held = [...page.messages, ...held];
      older = page.older;
    }
    const strip = (messages: ConversationMessage[]) => (format === piFormat ? messages : bare(messages));
    expect(strip(held)).toEqual(await pages.all(src));
  });
});

describe('an agent whose conversation is not a file', () => {
  test('is sent whole, and not again until it changes', async () => {
    let messages: ConversationMessage[] = [{ role: 'user', content: 'a' }];
    const provider = { getConversation: async () => messages, getConversationCwd: async () => '/w' } as unknown as AgentHistoryProvider;
    const first = await conversationPart(provider, 'x', {});
    expect(first).toMatchObject({ reset: true, messages, cwd: '/w' });
    expect(await conversationPart(provider, 'x', { since: first.cursor })).toEqual({ cursor: first.cursor, unchanged: true });
    messages = [...messages, { role: 'assistant', content: 'b' }];
    expect(await conversationPart(provider, 'x', { since: first.cursor })).toMatchObject({ reset: true, messages });
  });
});
