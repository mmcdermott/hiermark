---
"@hiermark/editor": minor
---

Fixes from the December 2026 review, plus the collaboration API they needed.

**New API (all backward compatible)**

- `collaboration.onStatusChange` now reports the whole session, with two new
  statuses: `"disconnected"` (the transport dropped after it was up) and
  `"unauthorized"` (the server rejected the token; `onError` fires too).
  `"connected"` is reported only once the socket is open, and an unreachable
  server now reaches the retry / error state.
- `collaboration.token` accepts `string | (() => string | Promise<string>)`; a
  resolver runs on every connect and reconnect.
- `collaboration.seed?: boolean` (default `true`). `false` turns client-side
  seeding off for hosts that seed the `Y.Doc` on the server. When on, the seed
  is idempotent: clients that open a new document at the same time no longer
  duplicate it, and an emptied document is not re-seeded.
- `onChange` events carry `origin: "local" | "remote"`. Mount mechanics (the
  initial render of a shared document, its seed, the block-id stamp) no longer
  fire `onChange`.
- `HiermarkCollaborationProvider.unsyncedChanges?`, and the provider events the
  editor follows are documented on the type.
- New exports: `seedSharedDoc`, `sharedDocNeedsSeed`, `HIERMARK_COLLAB_FIELD`,
  `HIERMARK_COLLAB_META`, `HIERMARK_COLLAB_SEEDED`, `ensureBlockIds`,
  `HiermarkMarkdown`, `HiermarkHtmlInline`, `HiermarkHtmlBlock`, `fitToSchema`.

**Collaboration fixes**

- Nothing is written to the shared document before the first sync. After
  `initialSyncTimeoutMs` the editor shows `value` read-only instead of mounting
  blank, editable and bound.
- Under React StrictMode a reconnect no longer destroys the editor's own `Y.Doc`.
- `@tiptap/y-tiptap` is now a declared dependency.

**Markdown fixes**

- Markdown that does not fit the schema (an image alone on a line, an inline
  HTML comment, `- # heading`) is repaired on load instead of crashing the
  block-id stamp.
- The serializer's output re-parses to the same document: table-cell pipes,
  code fences containing backticks, paragraphs that start with a block marker
  and bare URLs containing `_` all survive a reload.
- HTML the schema has no node for (`<sub>`, `<details>`, comments) is kept
  verbatim in new raw-HTML atom nodes (`hiermarkHtmlInline`,
  `hiermarkHtmlBlock`) instead of being stripped. These are new schema nodes:
  upgrade all collaborating clients together.
- Two dollar amounts in a sentence are no longer inline math (pandoc delimiter
  rule); literal `$` is escaped on serialize when a block holds more than one.
- Soft line breaks collapse to a space on load; hard breaks are unchanged.

**Editor fixes**

- Markdown shortcuts and list / quote toggles keep the block's id.
- `focusBlock` and block-id `autofocus` put the caret in the block's text.
- `onActiveBlockChange` reports ids that exist in the snapshot.
- Pasting text that comes with a picture of it (Word, Excel) pastes the text;
  an upload is inserted where it was pasted even if the document changed.
- A folded section opens when the caret enters it; `collapsedBlockIds` is live.
- `handle.setContent` keeps block ids and updates the source textarea.
- `onReady` fires once per editor, after block ids are stamped.
- The link popover stores `example.com` as `https://example.com`.
- Typing no longer rebuilds every decoration (about 2.5× faster per keystroke
  on large documents).
