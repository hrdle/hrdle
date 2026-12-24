---
paths:
  - "frontend/src/components/chat/**"
  - "frontend/src/components/{ConversationViewer,MathMarkdown}.tsx"
  - "frontend/src/hooks/{useFollowEnd,useConversationStream,useAgentConversation,useThreadConversation,useVoiceAutoSend}.ts"
  - "frontend/src/utils/{chat-follow,clarify,even-ai,html-card,sent-files,speech-end,auto-send,composer-height}.ts"
  - "frontend/src/utils/voice-*.ts"
---

# Chat

- `useFollowEnd` is **the only thing that makes up for what grows above the
  reader**. The browser's scroll anchoring and the list library's own adjustment
  are off, because two at once move the reader by the same height twice
- A tool call and its result are a message apart in the transcript and render as
  one card, paired by `toolUseId`
- A tool-specific card is chosen by the tool's name, never by the shape of its
  input
- Code is re-colored under `.cv-code` in `index.css`; do not use a highlight.js
  theme
- `SendUserFile` does not flag a failed upload as an error, only words it
  (`could NOT be delivered`)
- The composer's unsent text is kept per block outside React
  (`services/chat-drafts.ts`)

## Dictation

- **Only silence sends by itself.** The stop button, the two-minute limit, a
  microphone taken away and a retried transcription write the words down and no
  more. Any touch, key, hidden page or change of pane stops a send
- Right before sending, anything but a clear "this pane waits on nothing" is a
  no: an Enter on an approval approves it
- A sound is checked for a voice before it is transcribed, because an engine
  given silence, a chime or a door writes a word of its own
- The server the page came from transcribes, for a peer's session too
