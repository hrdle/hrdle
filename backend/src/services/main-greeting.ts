import { IDENTITY } from '../../../shared/identity';

const GREETING_HEAD = `[${IDENTITY.binaryName}] First start in this folder, sent automatically:`;

export function composeGreeting(text: string): string {
  return `${GREETING_HEAD}\n${text}`;
}

/**
 * The prompt that asked a new main to introduce itself. The chat leaves it
 * out: the person did not write it, and the reply is what they are meant to
 * see first.
 */
export function isGreeting(text: string): boolean {
  return text.trim().startsWith(GREETING_HEAD);
}
