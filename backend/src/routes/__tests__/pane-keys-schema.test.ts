import { describe, expect, test } from 'bun:test';
import { PaneKeysSchema } from '../blocks';

describe('PaneKeysSchema', () => {
  test('accepts the keys the chat view presses', () => {
    expect(PaneKeysSchema.safeParse({ keys: ['esc'] }).success).toBe(true);
    expect(PaneKeysSchema.safeParse({ keys: ['up', 'down', 'left', 'right', 'enter'] }).success).toBe(true);
  });

  test('refuses any other key, so the route cannot type text', () => {
    expect(PaneKeysSchema.safeParse({ keys: ['y'] }).success).toBe(false);
    // Mode changes go through /mode, which reads the footer after each press.
    expect(PaneKeysSchema.safeParse({ keys: ['shift+tab'] }).success).toBe(false);
    expect(PaneKeysSchema.safeParse({ keys: [] }).success).toBe(false);
  });

  test('takes x only on its own, as the one press that stops a background task', () => {
    expect(PaneKeysSchema.safeParse({ keys: ['x'] }).success).toBe(true);
    expect(PaneKeysSchema.safeParse({ keys: ['x', 'x'] }).success).toBe(false);
    expect(PaneKeysSchema.safeParse({ keys: ['down', 'x'] }).success).toBe(false);
  });
});
