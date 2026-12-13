import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexConversationService } from '../codex-conversation';

const dir = mkdtempSync(join(tmpdir(), 'codex-conv-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PNG = 'iVBORw0KGgo=';
const JPG = '/9j/4AAQ';

function rollout(name: string, records: object[]): string {
  const path = join(dir, name);
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join('\n'));
  return path;
}

const service = new CodexConversationService(join(dir, 'none.sqlite'));

// Record shapes written by Codex 0.177.4: an image pasted into the composer
// and a `view_image` the model ran through its `exec` script tool.
describe('Codex rollout images and thinking', () => {
  test('a pasted image rides on the person turn, from the message that carries its bytes', () => {
    const messages = service.parseRollout(
      rollout('user-image.jsonl', [
        { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context/>' }] } },
        {
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_text', text: '<image name=[Image #1] path="/tmp/codex-clipboard-x.png">' },
              { type: 'input_image', image_url: `data:image/png;base64,${PNG}`, detail: 'original' },
              { type: 'input_text', text: '</image>' },
              { type: 'input_text', text: '[Image #1] what is this' },
            ],
          },
        },
        {
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', id: 'u1', content: [{ type: 'local_image', path: '/tmp/codex-clipboard-x.png' }, { type: 'text', text: '[Image #1] what is this' }] },
          },
        },
        { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u2', content: [{ type: 'text', text: 'and now?' }] } } },
      ]),
    );
    expect(messages).toEqual([
      { role: 'user', content: '[Image #1] what is this', timestamp: undefined, images: [{ mediaType: 'image/png', data: PNG }] },
      { role: 'user', content: 'and now?', timestamp: undefined },
    ]);
  });

  test('the older user_message event takes its images the same way', () => {
    const messages = service.parseRollout(
      rollout('user-image-old.jsonl', [
        { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/jpeg;base64,${JPG}` }] } },
        { type: 'event_msg', payload: { type: 'user_message', message: '[Image #1] look', images: [], local_images: ['/tmp/a.jpg'] } },
      ]),
    );
    expect(messages[0]?.images).toEqual([{ mediaType: 'image/jpeg', data: JPG }]);
  });

  test('view_image is a card whose result is the image the script returned', () => {
    const messages = service.parseRollout(
      rollout('view-image.jsonl', [
        { type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'image(await tools.view_image({path:"/tmp/r.png"}))' } },
        { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'ImageView', id: 'exec-1', path: 'file:///tmp/r.png' } } },
        {
          type: 'response_item',
          payload: {
            type: 'custom_tool_call_output',
            call_id: 'c1',
            output: [{ type: 'input_text', text: 'Script completed' }, { type: 'input_image', image_url: `data:image/png;base64,${PNG}` }],
          },
        },
        { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a1', content: [{ type: 'Text', text: 'ok' }] } } },
      ]),
    );
    expect(messages[0]?.toolUse).toEqual([{ id: 'exec-1', name: 'view_image', input: { path: '/tmp/r.png' } }]);
    expect(messages[1]?.toolResult).toEqual([
      { toolUseId: 'exec-1', toolName: 'view_image', output: '', images: [{ mediaType: 'image/png', data: PNG }] },
    ]);
    expect(messages[2]).toMatchObject({ role: 'assistant', content: 'ok' });
  });

  test('a script image nothing asked to view is not pinned on an unrelated card', () => {
    const messages = service.parseRollout(
      rollout('stray-image.jsonl', [
        { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_image', image_url: `data:image/png;base64,${PNG}` }] } },
      ]),
    );
    expect(messages).toEqual([]);
  });

  test('a function call output made of parts keeps its text and its images', () => {
    const messages = service.parseRollout(
      rollout('fn-parts.jsonl', [
        { type: 'response_item', payload: { type: 'function_call', call_id: 'f1', name: 'view_image', arguments: '{"path":"/tmp/r.png"}' } },
        {
          type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'f1', output: [{ type: 'input_text', text: 'seen' }, { type: 'input_image', image_url: `data:image/png;base64,${PNG}` }] },
        },
      ]),
    );
    expect(messages[1]?.toolResult).toEqual([
      { toolUseId: 'f1', toolName: 'view_image', output: 'seen', images: [{ mediaType: 'image/png', data: PNG }] },
    ]);
  });

  test('reasoning summaries are the turn\'s thinking', () => {
    const messages = service.parseRollout(
      rollout('reasoning.jsonl', [
        { type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: '**Checking the tests**' }], encrypted_content: 'x' } },
        { type: 'response_item', payload: { type: 'reasoning', summary: [], encrypted_content: 'y' } },
        { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a1', content: [{ type: 'Text', text: 'done' }] } } },
      ]),
    );
    expect(messages).toEqual([{ role: 'assistant', content: 'done', timestamp: undefined, thinking: '**Checking the tests**' }]);
  });
});
