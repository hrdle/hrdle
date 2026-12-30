---
paths:
  - "frontend/src/keyboard/**"
  - "frontend/src/components/{InputBar,TabletKeyboard,PreeditOverlay}.tsx"
  - "backend/src/services/keyboard/**"
  - "backend/src/routes/keyboard.ts"
  - "shared/{learned-words,english-words,kana-*,key-combos}.ts"
  - "scripts/build-kana-dictionary.ts"
---

# Hrdle's own keyboard

- One keyboard for the panes, the chat and every text field on a touch screen,
  the phone and the tablet alike. Password fields and inputs without a readable
  caret (`number`, `email`) keep the system's
- **Enter never commits a word that was not typed out**: the first candidate is
  the reading's own, unless a learned word for that reading was picked twice in
  a row. When the conversion arrives, no other place on the band changes
- **A term must not get in the way of an ordinary word**: it never takes the
  first place unless picked twice in a row
- A term is added with `hrdle stt-prompt "Hrdle=ハードル"`; there is no screen
  for it
- **No word or reading goes into a log or a URL**: they are pieces of what the
  person wrote. Key combinations are counted by name only
- Nothing on this side holds a pane's line, so what is remembered of it is only
  what was sent since the last key that was not text. The screen has the last
  word: move past the caret only while the pane shows the pair around its cursor
- Keys pressed while a conversion is awaited wait in `key-queue.ts`, the send
  button included. `committed` and `uncommitted` in `composer.ts` are the one
  place a commit and its undoing are known
- Chrome on Android closes the system keyboard only as a field's `inputmode`
  becomes `none`, so one that comes up later stays (`system-keyboard.ts`).
  `virtualkeyboardpolicy="manual"` must not be left on: Chrome then stops closing
  the keyboard by itself
- A press that lands just after the candidates went away is dropped, because Esc
  stops the agent
- Headless Chrome cannot measure what a soft keyboard does to the layout; check
  that on a phone
- Guessing the next key moves the edges between character keys only: a key that
  acts (Enter, backspace, the modes) neither gives nor takes area, and the middle
  half of every key is its own. The press after a deletion is taken as it lands,
  or a wrong guess could not be put right. `?hitAreas` in the URL draws the areas
- What is measured of the presses (`tap-stats.ts`, off until turned on) stays on
  the device as sums, with no time and no order, not even in the order of its
  keys. In a pane only kana is measured: it may be asking for a password
