import { describe, expect, test } from 'bun:test';
import { taskNotificationText } from '../task-notification';

describe('taskNotificationText', () => {
  test('keeps what a Monitor saw and drops what is addressed to the agent', () => {
    const raw =
      '<task-notification>\n<task-id>biwq90zdc</task-id>\n<summary>Monitor event: "render progress"</summary>\n' +
      '<event>[INFO] Prompt executed in 00:18:35</event>\n' +
      "If this event is something the user would act on now, send a PushNotification. Routine or benign output doesn't need one.\n" +
      '</task-notification>';
    expect(taskNotificationText(raw)).toBe('Monitor event: "render progress"\n[INFO] Prompt executed in 00:18:35');
  });

  test('says how a background task ended', () => {
    const raw =
      '<task-notification>\n<task-id>b1</task-id>\n<output-file>/tmp/x</output-file>\n<status>completed</status>\n' +
      '<summary>Background command "bun test" completed (exit code 0)</summary>\n</task-notification>\nRead the output file.';
    expect(taskNotificationText(raw)).toBe('Background command "bun test" completed (exit code 0)');
    expect(taskNotificationText(raw.replace('completed (exit code 0)', 'ran'))).toBe('Background command "bun test" ran (completed)');
  });

  test('is not a notification without the tag', () => {
    expect(taskNotificationText('please fix the bug')).toBeNull();
  });
});
