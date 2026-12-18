---
"@hiermark/editor": minor
---

A document the server closes on an open socket is now reported and re-opened (#146).

Hocuspocus `closeConnections(documentName)` closes one document with a protocol
message and leaves the WebSocket open, so no `status` event follows. The editor
stayed on `"synced"` and nothing re-opened the document: later edits were
queued by the server and never applied.

- New status `"closed"`: the server closed this document while the transport
  stayed up. Reported as soon as the server says so; the editor stays mounted.
- By default the editor then re-opens the document (about 500 ms later, with a
  freshly resolved token): `"connecting"` → `"synced"`, or `"unauthorized"` +
  `onError` if the server now rejects it.
- New option `collaboration.reattachOnServerClose?: boolean` (default `true`).
  `false` leaves the session on `"closed"` for the host to handle.
- `maxRetries` also bounds consecutive re-opens with no sync in between; past
  it the session stays on `"closed"`.
- `HiermarkCollaborationProvider`: the editor now listens to `close` (acted on
  only while the transport is up), and calls the new optional `reattach()`.
  The built-in Hocuspocus transport implements it; a custom provider without
  it is re-opened through `runtime.connect()`.

Hosts that switch exhaustively over `HiermarkCollaborationStatus` need a
`"closed"` case.
