import { expect, test } from '@playwright/test';
import {
  SESSION_ACTIONS,
  type LayoutVariant,
  actionTestId,
  actionsFor,
} from '../../../src/actions/sessionActions';
import { bootApp } from './fixtures';

/**
 * The guard the single definition exists for.
 *
 * Layout parity checked that each viewport rendered *a* tree; it could not see
 * that a control the tablet had never reached the phone, because nothing said
 * which controls a layout was supposed to have. `SESSION_ACTIONS` now does, and
 * this reads it: adding an action to the table and forgetting one of the
 * bars fails here rather than months later, when someone reaches for it on a
 * phone and finds nothing.
 *
 * It asserts the definition is honoured, not that every action is everywhere -
 * `surface` records real differences between a phone and a tablet, and
 * widening one is a product decision rather than a parity bug.
 *
 * Both surfaces are checked. A layout draws a control either in its session bar
 * or on the pane header, never in both, so "somewhere on this layout" is the
 * question worth asking - a control that moved between the two by accident is
 * as broken as one that vanished.
 */
const VARIANT: Record<string, LayoutVariant> = {
  'responsive-pc': 'tablet',
  'responsive-tablet': 'tablet',
  'responsive-mobile': 'mobile',
};

test.describe('session action parity', () => {
  test('every action this layout declares is on screen', async ({ page }) => {
    await bootApp(page);

    const variant = VARIANT[test.info().project.name];
    // These need something of the session before they appear at all: an agent to
    // chat with or open in the Claude app, a second pane to zoom or close, and a
    // block to split, move or act on.
    // The stub boots neither, so they are checked by their absence below.
    const CONDITIONAL = ['chat', 'claude-app', 'split', 'zoom', 'close-block', 'move', 'block-menu'];
    const expected = [
      ...actionsFor(variant, 'bar'),
      ...actionsFor(variant, 'pane'),
    ].filter((a) => !CONDITIONAL.includes(a.id));
    // A phone's header carries only the conditional two; the rest is in its menu, below.
    if (variant !== 'mobile') expect(expected.length).toBeGreaterThan(0);

    for (const action of expected) {
      await expect(
        page.getByTestId(actionTestId(action.id)),
        `${variant} is missing the "${action.id}" control`,
      ).toBeVisible();
    }
  });

  test('with an agent pane, its controls are where the layout puts them', async ({ page }) => {
    await bootApp(page, { withAgentPane: true });

    const variant = VARIANT[test.info().project.name];
    for (const id of ['chat', 'split', 'block-menu']) {
      const surface = SESSION_ACTIONS.find((a) => a.id === id)?.surface[variant];
      const control = page.getByTestId(actionTestId(id));
      if (surface) await expect(control, `${variant} is missing "${id}"`).toBeVisible();
      else await expect(control, `${variant} renders "${id}"`).toHaveCount(0);
    }
  });

  test("the phone's menu holds what its definition puts there", async ({ page }) => {
    const variant = VARIANT[test.info().project.name];
    test.skip(variant !== 'mobile', 'only a phone has the menu surface');
    await bootApp(page, { withAgentPane: true });
    await page.getByTestId(actionTestId('block-menu')).click();
    // The Claude app is there only for a session the app has.
    for (const action of actionsFor(variant, 'menu').filter((a) => a.id !== 'claude-app')) {
      await expect(
        page.getByTestId(actionTestId(action.id)),
        `the phone's menu is missing "${action.id}"`,
      ).toBeVisible();
    }
  });

  test('and nothing another layout owns', async ({ page }) => {
    await bootApp(page);

    const variant = VARIANT[test.info().project.name];
    const theirs = SESSION_ACTIONS.filter((a) => a.surface[variant] === null);

    for (const action of theirs) {
      await expect(
        page.getByTestId(actionTestId(action.id)),
        `${variant} renders "${action.id}", which its definition does not name`,
      ).toHaveCount(0);
    }
  });
});
