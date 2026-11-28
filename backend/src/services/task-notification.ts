/**
 * A `<task-notification>` Claude Code writes into the transcript as a user turn:
 * a background task finished, or a Monitor saw an event. Nobody typed it, and
 * most of it is addressed to the agent (`If this event is something the user
 * would act on now, send a PushNotification...`), so it is shown as what
 * happened and nothing else.
 *
 * A finished task carries `<status>`, a Monitor event carries `<event>`
 * instead; either may be absent.
 */
export function taskNotificationText(content: string): string | null {
  const body = /<task-notification>([\s\S]*?)(?:<\/task-notification>|$)/.exec(content)?.[1];
  if (body === undefined) return null;
  const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(body)?.[1]?.trim();
  const summary = tag('summary');
  const status = tag('status');
  const event = tag('event');
  const head = summary ?? (status ? `Task ${status}` : 'Task notification');
  const lines = [status && summary && !summary.includes(status) ? `${head} (${status})` : head];
  if (event) lines.push(event);
  return lines.join('\n');
}
