---
paths:
  - "frontend/src/components/files/**"
  - "frontend/src/utils/{stl-*,mat4,file-*}.ts"
  - "backend/src/services/file-*.ts"
---

# File viewer

- The editor is a plain textarea on purpose: it is the one surface every mobile
  IME composes into reliably. Insert with `execCommand`, or the native undo
  stack is lost
- The click a finger makes on lifting from a long press is swallowed, or it lands
  on the sheet's backdrop and closes it
- Leaving the editor with unsaved text asks first, the system's back included
- An STL's encoding is decided from its byte length, not from `solid`: binary
  files may start with it. A stored normal of zero is replaced by the one the
  winding implies. Fetch it over `/files/raw`: the text limit would return a
  plausible model with pieces missing
